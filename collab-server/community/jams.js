/**
 * Jams: someone sets a theme, people enter their games, the owner picks winners.
 *
 * The life of a jam:
 *   coming   → it starts later
 *   running  → people enter one posted project each; they can change it
 *   judging  → entries are closed; the owner plays them and gives stars
 *   finished → the results are published, for good (or nobody entered)
 * The state is never stored: it follows from the times and the server's clock,
 * so nothing has to happen at the exact moment a jam ends.
 *
 * Secret messages (a prize can have one) are read in one place only,
 * secretsFor(), so no other answer can ever contain one by accident.
 */

'use strict';

/** Tables (see db.js for {{ID}}, {{BIGINT}} and {{BLOB}}). */
const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS jams (
        id {{ID}},
        owner_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        theme TEXT NOT NULL,
        rules TEXT NOT NULL,
        starts_at {{BIGINT}} NOT NULL,
        ends_at {{BIGINT}} NOT NULL,
        created_at {{BIGINT}} NOT NULL,
        published_at {{BIGINT}}
    )`,
    'CREATE INDEX IF NOT EXISTS jams_ends ON jams (ends_at)',
    'CREATE INDEX IF NOT EXISTS jams_owner ON jams (owner_id)',
    `CREATE TABLE IF NOT EXISTS jam_prizes (
        jam_id INTEGER NOT NULL,
        place INTEGER NOT NULL,
        prize TEXT NOT NULL,
        secret TEXT NOT NULL,
        PRIMARY KEY (jam_id, place)
    )`,
    // - project_id is NULL when the project was deleted after the jam ended.
    // - tested_version is the project's updated_at when the owner tested it,
    //   so a project that changes afterwards isn't "tested" anymore.
    // - changed_late is filled in when the results are published. Before that
    //   it can be seen from the project itself.
    // - place stays empty until the results. The two UNIQUE rules hold even
    //   if two requests arrive at the same moment: one entry per person, and
    //   one winner per place.
    `CREATE TABLE IF NOT EXISTS jam_entries (
        id {{ID}},
        jam_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        project_id INTEGER,
        entered_at {{BIGINT}} NOT NULL,
        tested_version {{BIGINT}},
        stars INTEGER,
        comment TEXT NOT NULL,
        changed_late INTEGER NOT NULL,
        place INTEGER,
        win_seen_at {{BIGINT}},
        UNIQUE (jam_id, user_id),
        UNIQUE (jam_id, place)
    )`,
    'CREATE INDEX IF NOT EXISTS jam_entries_user ON jam_entries (user_id)',
    'CREATE INDEX IF NOT EXISTS jam_entries_project ON jam_entries (project_id)'
];

const MAX_JAM_TITLE = 60;
const MAX_THEME = 300;
const MAX_RULES = 1000;
const MAX_PRIZE = 100;
const MAX_SECRET = 300;
const MAX_COMMENT = 500;
const PLACES = ['1st place', '2nd place', '3rd place'];

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const MIN_LENGTH_MS = 10 * MINUTE;
const MAX_LENGTH_MS = 90 * DAY;
const MAX_AHEAD_MS = 60 * DAY;

// Jams without results yet. Keeps people from starting jams they never judge.
const MAX_OPEN_JAMS = 3;
const MAX_ENTRIES = 200;
const LIST_SIZE = 20;
const MAX_TROPHIES = 50;
// Biggest number an INTEGER column can hold in PostgreSQL.
const MAX_ID = 2147483647;

/** What a jam is doing at the time `now`. */
const stateOf = (jam, entryCount, now) => {
    if (jam.published_at !== null) return 'finished';
    if (now < jam.starts_at) return 'coming';
    if (now < jam.ends_at) return 'running';
    // Nobody entered, so there is nothing to judge.
    return entryCount > 0 ? 'judging' : 'finished';
};

/**
 * For reading a row that is about to be changed: PostgreSQL makes others wait
 * until this transaction is done. SQLite runs its transactions one at a time,
 * and doesn't know these words.
 */
const forUpdate = t => (t.dialect === 'postgres' ? ' FOR UPDATE' : '');

/**
 * Adds this feature's routes.
 * @param {object} tools what api.js shares: route(), db and its helpers
 */
const register = tools => {
    const {
        route, db, HttpError, auth, cleanText, isAdmin, isUniqueViolation, limitActions, projectSummary, PROJECT_COLUMNS
    } = tools;
    const createLimiter = new auth.RateLimiter(10, 60 * MINUTE);

    // ---- helpers ----------------------------------------------------------

    /**
     * Reads a jam inside a transaction and keeps others from changing it (or
     * its entries) until the transaction is done. Everything that changes a
     * jam starts with this. Who needs a project too locks that one first,
     * always in this order, so two requests can't wait for each other forever.
     */
    const lockJam = async (t, id) => {
        const jam = await t.get(`SELECT id, owner_id, starts_at, ends_at, published_at FROM jams
            WHERE id = ?${forUpdate(t)}`, [id]);
        if (!jam) throw new HttpError(404, 'That jam doesn\'t exist (anymore)');
        const entries = await t.get('SELECT COUNT(*) AS count FROM jam_entries WHERE jam_id = ?', [id]);
        jam.entryCount = Number(entries.count);
        // Read the clock now: we may have waited for someone else's change.
        jam.now = Date.now();
        jam.state = stateOf(jam, jam.entryCount, jam.now);
        return jam;
    };

    const requireOwner = (jam, me, what) => {
        if (jam.owner_id !== me.id) throw new HttpError(403, `Only the person who made this jam can ${what}`);
    };

    const requireRunning = jam => {
        if (jam.state === 'coming') throw new HttpError(409, 'This jam hasn\'t started yet');
        if (jam.state !== 'running') throw new HttpError(409, 'This jam is over, so entries can\'t change anymore');
    };

    const requireJudging = jam => {
        if (jam.published_at !== null) throw new HttpError(409, 'The results are out, so they can\'t change anymore');
        if (jam.state === 'finished') throw new HttpError(409, 'Nobody entered this jam, so there\'s nothing to judge');
        if (jam.state !== 'judging') throw new HttpError(409, 'You can judge the games when the jam is over');
    };

    const cleanTimes = (body, now) => {
        const isTime = value => Number.isSafeInteger(value) && value > 0;
        const hasStart = body.startsAt !== undefined && body.startsAt !== null;
        if (!isTime(body.endsAt)) throw new HttpError(400, 'Pick when the jam ends');
        if (hasStart && !isTime(body.startsAt)) {
            throw new HttpError(400, 'Pick when the jam starts, or leave it empty to start now');
        }
        // A start that just passed while filling in the form means "now".
        const startsAt = Math.max(now, hasStart ? body.startsAt : now);
        if (body.endsAt <= now) throw new HttpError(400, 'That end is already in the past. Pick a later time');
        if (startsAt - now > MAX_AHEAD_MS) {
            throw new HttpError(400, `A jam can start at most ${MAX_AHEAD_MS / DAY} days from now`);
        }
        if (body.endsAt - startsAt < MIN_LENGTH_MS) {
            throw new HttpError(400, `A jam needs at least ${MIN_LENGTH_MS / MINUTE} minutes. Pick a later end`);
        }
        if (body.endsAt - startsAt > MAX_LENGTH_MS) {
            throw new HttpError(400, `A jam can last at most ${MAX_LENGTH_MS / DAY} days`);
        }
        return {startsAt, endsAt: body.endsAt};
    };

    const cleanPrizes = given => {
        const list = Array.isArray(given) ? given : [];
        if (list.length > PLACES.length) throw new HttpError(400, 'A jam has at most 3 prizes');
        return PLACES.map((name, i) => {
            const item = list[i] && typeof list[i] === 'object' ? list[i] : {};
            const prize = cleanText(item.prize, MAX_PRIZE, `prize for ${name}`, i === 0);
            const secret = cleanText(item.secret, MAX_SECRET, `secret message for ${name}`, false);
            if (secret && !prize) {
                throw new HttpError(400, `Write a prize for ${name} too, or remove its secret message`);
            }
            return {place: i + 1, prize, secret};
        }).filter(({prize}) => prize);
    };

    const cleanId = value => {
        if (!Number.isSafeInteger(value) || value < 1 || value > MAX_ID) throw new HttpError(400, 'Invalid request');
        return value;
    };

    const JAM_COLUMNS = `j.id, j.owner_id, j.title, j.theme, j.rules, j.starts_at, j.ends_at, j.created_at,
        j.published_at, o.nickname AS owner,
        (SELECT COUNT(*) FROM jam_entries e WHERE e.jam_id = j.id) AS entry_count`;

    const jamSummary = (row, now) => ({
        id: row.id,
        title: row.title,
        theme: row.theme,
        owner: row.owner,
        state: stateOf(row, Number(row.entry_count), now),
        startsAt: row.starts_at,
        endsAt: row.ends_at,
        // When the results came out, or null (also when nobody entered).
        resultsAt: row.published_at,
        entryCount: Number(row.entry_count)
    });

    // ---- looking at jams --------------------------------------------------

    // Which jams are in each list, and in which order. `?` is always "now".
    const LISTS = {
        running: {
            where: 'j.published_at IS NULL AND j.starts_at <= ? AND j.ends_at > ?',
            order: 'j.ends_at, j.id'
        },
        coming: {
            where: 'j.published_at IS NULL AND j.starts_at > ?',
            order: 'j.starts_at, j.id'
        },
        judging: {
            where: `j.published_at IS NULL AND j.ends_at <= ?
                AND EXISTS (SELECT 1 FROM jam_entries x WHERE x.jam_id = j.id)`,
            order: 'j.ends_at DESC, j.id DESC'
        },
        finished: {
            where: `(j.published_at IS NOT NULL OR (j.ends_at <= ?
                AND NOT EXISTS (SELECT 1 FROM jam_entries x WHERE x.jam_id = j.id)))`,
            order: 'COALESCE(j.published_at, j.ends_at) DESC, j.id DESC'
        }
    };

    const listJams = async (name, offset, me, now) => {
        const {where, order} = LISTS[name];
        const times = where.split('?').slice(1)
            .map(() => now);
        // One more than shown, to know whether there are more.
        const rows = await db.all(`SELECT ${JAM_COLUMNS},
            (SELECT p.prize FROM jam_prizes p WHERE p.jam_id = j.id AND p.place = 1) AS first_prize,
            (SELECT w.nickname FROM jam_entries e JOIN users w ON w.id = e.user_id
                WHERE e.jam_id = j.id AND e.place = 1) AS winner,
            (SELECT COUNT(*) FROM jam_entries e WHERE e.jam_id = j.id AND e.user_id = ?) AS entered
            FROM jams j JOIN users o ON o.id = j.owner_id
            WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`,
        [me ? me.id : 0, ...times, LIST_SIZE + 1, offset]);
        return {
            jams: rows.slice(0, LIST_SIZE).map(row => Object.assign(jamSummary(row, now), {
                firstPrize: row.first_prize,
                winner: row.winner,
                entered: Number(row.entered) > 0
            })),
            more: rows.length > LIST_SIZE
        };
    };

    /** Places someone won and didn't look at yet. */
    const newWins = async me => {
        const rows = await db.all(`SELECT j.id, j.title, e.place, p.prize FROM jam_entries e
            JOIN jams j ON j.id = e.jam_id
            LEFT JOIN jam_prizes p ON p.jam_id = e.jam_id AND p.place = e.place
            WHERE e.user_id = ? AND e.place IS NOT NULL AND e.win_seen_at IS NULL
            ORDER BY j.published_at DESC LIMIT ?`, [me.id, LIST_SIZE]);
        return rows.map(row => ({jam: {id: row.id, title: row.title}, place: row.place, prize: row.prize}));
    };

    // GET /api/jams: the start of every list, and what you won lately.
    // GET /api/jams?list=finished&offset=20: more of one list.
    // Every answer has the server's time, because countdowns must be right
    // on computers with a wrong clock too.
    route('GET', /^\/api\/jams$/, async ({me, url}) => {
        const now = Date.now();
        const name = url.searchParams.get('list');
        if (name !== null) {
            if (!Object.prototype.hasOwnProperty.call(LISTS, name)) throw new HttpError(400, 'Invalid request');
            const offset = Math.max(0, Math.min(10000, parseInt(url.searchParams.get('offset'), 10) || 0));
            return [200, Object.assign({now}, await listJams(name, offset, me, now))];
        }
        const answer = {now, lists: {}, wins: me ? await newWins(me) : []};
        for (const list of Object.keys(LISTS)) answer.lists[list] = await listJams(list, 0, me, now);
        return [200, answer];
    });

    /**
     * The secret messages `me` may see: all of them for the person who wrote
     * them, and after the results the one of the place you won. Nobody else,
     * not even the server's owners. This is the only place that reads them.
     * @returns {Promise<Array<{place: number, secret: string}>>} without empty ones
     */
    const secretsFor = async (jam, me) => {
        if (!me) return [];
        if (jam.owner_id === me.id) {
            return db.all('SELECT place, secret FROM jam_prizes WHERE jam_id = ? AND secret <> \'\'', [jam.id]);
        }
        if (jam.published_at === null) return [];
        return db.all(`SELECT p.place, p.secret FROM jam_prizes p
            JOIN jam_entries e ON e.jam_id = p.jam_id AND e.place = p.place
            WHERE p.jam_id = ? AND e.user_id = ? AND p.secret <> ''`, [jam.id, me.id]);
    };

    const entrySummary = (row, jam, state, isOwner) => {
        const published = jam.published_at !== null;
        const deleted = row.id === null;
        const entry = {
            id: row.entry_id,
            author: row.author,
            enteredAt: row.entered_at,
            // Null when the project was deleted after the jam ended.
            project: deleted ? null : projectSummary(row),
            // Changed between the end of the jam and the results. (Making the
            // game better after the results is fine, so it doesn't count.)
            changedLate: published ?
                row.changed_late === 1 :
                state === 'judging' && !deleted && row.updated_at > jam.ends_at
        };
        // Stars and comments are private until the results are published.
        if (published || (isOwner && state === 'judging')) {
            entry.place = row.place;
            entry.stars = row.stars;
            entry.comment = row.comment;
        }
        if (isOwner && state === 'judging') {
            entry.tested = !deleted && row.tested_version === row.updated_at;
            // Tested, but the project changed after that.
            entry.changedAfterTest = !deleted && row.tested_version !== null && row.tested_version !== row.updated_at;
        }
        return entry;
    };

    const showJam = async (id, me) => {
        const now = Date.now();
        const jam = await db.get(`SELECT ${JAM_COLUMNS} FROM jams j JOIN users o ON o.id = j.owner_id
            WHERE j.id = ?`, [id]);
        if (!jam) throw new HttpError(404, 'That jam doesn\'t exist (anymore)');
        const isOwner = !!me && me.id === jam.owner_id;
        const summary = jamSummary(jam, now);
        const prizes = await db.all(`SELECT place, prize, CASE WHEN secret <> '' THEN 1 ELSE 0 END AS has_secret
            FROM jam_prizes WHERE jam_id = ? ORDER BY place`, [jam.id]);
        const secrets = new Map((await secretsFor(jam, me)).map(row => [row.place, row.secret]));
        const entries = await db.all(`SELECT ${PROJECT_COLUMNS}, e.id AS entry_id, e.entered_at, e.tested_version,
            e.stars, e.comment, e.changed_late, e.place
            FROM jam_entries e JOIN users u ON u.id = e.user_id LEFT JOIN projects p ON p.id = e.project_id
            WHERE e.jam_id = ? ORDER BY COALESCE(e.place, 9), e.id`, [jam.id]);
        return {
            now,
            jam: Object.assign(summary, {
                rules: jam.rules,
                createdAt: jam.created_at,
                prizes: prizes.map(row => {
                    const prize = {place: row.place, prize: row.prize, hasSecret: row.has_secret === 1};
                    if (secrets.has(row.place)) prize.secret = secrets.get(row.place);
                    return prize;
                })
            }),
            entries: entries.map(row => entrySummary(row, jam, summary.state, isOwner))
        };
    };

    route('GET', /^\/api\/jams\/(\d{1,9})$/, async ({me, params}) => [200, await showJam(Number(params[0]), me)]);

    // ---- making, ending and cancelling ------------------------------------

    route('POST', /^\/api\/jams$/, async ({me, body}) => {
        limitActions(me);
        const title = cleanText(body.title, MAX_JAM_TITLE, 'name for the jam', true);
        const theme = cleanText(body.theme, MAX_THEME, 'theme', true);
        const rules = cleanText(body.rules, MAX_RULES, 'rules', false);
        const prizes = cleanPrizes(body.prizes);
        const {startsAt, endsAt} = cleanTimes(body, Date.now());
        // After the checks, so a mistake in the form doesn't count.
        if (!createLimiter.hit(`u${me.id}`)) throw new HttpError(429, 'You made a lot of jams! Try again later');
        const id = await db.tx(async t => {
            // Two quick clicks wait for each other here, so both are counted.
            await t.get(`SELECT id FROM users WHERE id = ?${forUpdate(t)}`, [me.id]);
            const now = Date.now();
            const open = await t.get(`SELECT COUNT(*) AS count FROM jams j WHERE j.owner_id = ? AND j.published_at IS NULL
                AND (j.ends_at > ? OR EXISTS (SELECT 1 FROM jam_entries e WHERE e.jam_id = j.id))`, [me.id, now]);
            if (Number(open.count) >= MAX_OPEN_JAMS) {
                throw new HttpError(409, `You can have at most ${MAX_OPEN_JAMS} jams at a time. ` +
                    'Publish the results of one first, or cancel it');
            }
            const jam = await t.get(`INSERT INTO jams (owner_id, title, theme, rules, starts_at, ends_at, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`, [me.id, title, theme, rules, startsAt, endsAt, now]);
            for (const {place, prize, secret} of prizes) {
                await t.run('INSERT INTO jam_prizes (jam_id, place, prize, secret) VALUES (?, ?, ?, ?)',
                    [jam.id, place, prize, secret]);
            }
            return jam.id;
        });
        return [201, await showJam(id, me)];
    }, {signedIn: true, maxBody: 32 * 1024});

    route('POST', /^\/api\/jams\/(\d{1,9})\/end$/, async ({me, params}) => {
        limitActions(me);
        const id = Number(params[0]);
        await db.tx(async t => {
            const jam = await lockJam(t, id);
            requireOwner(jam, me, 'end it');
            if (jam.state === 'coming') throw new HttpError(409, 'This jam hasn\'t started yet. You can cancel it');
            if (jam.state !== 'running') throw new HttpError(409, 'This jam is over already');
            await t.run('UPDATE jams SET ends_at = ? WHERE id = ?', [jam.now, id]);
        });
        return [200, await showJam(id, me)];
    }, {signedIn: true});

    // The person who made it can cancel a jam until it has results. The
    // server's owners can delete any jam, for when something isn't OK.
    route('DELETE', /^\/api\/jams\/(\d{1,9})$/, async ({me, params}) => {
        limitActions(me);
        const id = Number(params[0]);
        await db.tx(async t => {
            const jam = await lockJam(t, id);
            if (!isAdmin(me)) {
                requireOwner(jam, me, 'cancel it');
                if (jam.published_at !== null) throw new HttpError(409, 'A jam with results can\'t be cancelled');
            }
            await t.run('DELETE FROM jam_entries WHERE jam_id = ?', [id]);
            await t.run('DELETE FROM jam_prizes WHERE jam_id = ?', [id]);
            await t.run('DELETE FROM reports WHERE kind = ? AND target = ?', ['jam', String(id)]);
            await t.run('DELETE FROM jams WHERE id = ?', [id]);
        });
        return [200, {ok: true}];
    }, {signedIn: true});

    // ---- entering ---------------------------------------------------------

    // Enters a project, or changes which project you entered.
    route('PUT', /^\/api\/jams\/(\d{1,9})\/entry$/, async ({me, body, params}) => {
        limitActions(me);
        const id = Number(params[0]);
        const projectId = cleanId(body.projectId);
        try {
            await db.tx(async t => {
                // Locked, so it can't be deleted while it's being entered.
                const project = await t.get(`SELECT id, owner_id FROM projects WHERE id = ?${forUpdate(t)}`,
                    [projectId]);
                const jam = await lockJam(t, id);
                if (jam.owner_id === me.id) {
                    throw new HttpError(403, 'You made this jam, so you can\'t enter it yourself');
                }
                requireRunning(jam);
                if (!project) throw new HttpError(404, 'That project doesn\'t exist (anymore)');
                if (project.owner_id !== me.id) throw new HttpError(403, 'You can only enter your own projects');
                const mine = await t.get('SELECT id FROM jam_entries WHERE jam_id = ? AND user_id = ?', [id, me.id]);
                if (mine) {
                    await t.run('UPDATE jam_entries SET project_id = ?, entered_at = ? WHERE id = ?',
                        [projectId, jam.now, mine.id]);
                    return;
                }
                if (jam.entryCount >= MAX_ENTRIES) {
                    throw new HttpError(409, `This jam is full: it already has ${MAX_ENTRIES} games`);
                }
                await t.run(`INSERT INTO jam_entries (jam_id, user_id, project_id, entered_at, comment, changed_late)
                    VALUES (?, ?, ?, ?, '', 0)`, [id, me.id, projectId, jam.now]);
            });
        } catch (e) {
            // Can't happen while the jam is locked, but the answer should be
            // clear if it ever does.
            if (isUniqueViolation(e)) throw new HttpError(409, 'You entered this jam already');
            throw e;
        }
        return [200, await showJam(id, me)];
    }, {signedIn: true});

    route('DELETE', /^\/api\/jams\/(\d{1,9})\/entry$/, async ({me, params}) => {
        limitActions(me);
        const id = Number(params[0]);
        await db.tx(async t => {
            requireRunning(await lockJam(t, id));
            await t.run('DELETE FROM jam_entries WHERE jam_id = ? AND user_id = ?', [id, me.id]);
        });
        return [200, await showJam(id, me)];
    }, {signedIn: true});

    // Deleting a project while the jam runs takes it out of the jam, and the
    // person can enter another one. After the end the entry stays, without
    // the project: the owner should know it was there, and someone who won
    // keeps their place.
    tools.onProjectDelete(async (t, projectId) => {
        await t.get(`SELECT id FROM projects WHERE id = ?${forUpdate(t)}`, [projectId]);
        const entries = await t.all('SELECT id, jam_id FROM jam_entries WHERE project_id = ? ORDER BY jam_id',
            [projectId]);
        for (const entry of entries) {
            const jam = await t.get(`SELECT ends_at, published_at FROM jams WHERE id = ?${forUpdate(t)}`,
                [entry.jam_id]);
            if (jam && jam.published_at === null && Date.now() < jam.ends_at) {
                await t.run('DELETE FROM jam_entries WHERE id = ?', [entry.id]);
            } else {
                await t.run('UPDATE jam_entries SET project_id = NULL WHERE id = ?', [entry.id]);
            }
        }
    });

    // ---- judging ----------------------------------------------------------

    // What the owner thinks of one game: {tested, stars, comment, version}.
    // `version` is the updatedAt of the project they played. If the project
    // changed meanwhile, "tested" would be about something else.
    route('PUT', /^\/api\/jams\/(\d{1,9})\/entries\/(\d{1,9})\/review$/, async ({me, body, params}) => {
        limitActions(me);
        const [id, entryId] = params.map(Number);
        if (typeof body.tested !== 'boolean') throw new HttpError(400, 'Invalid request');
        const stars = body.stars === undefined ? null : body.stars;
        if (stars !== null && !(Number.isInteger(stars) && stars >= 1 && stars <= 5)) {
            throw new HttpError(400, 'Give 1 to 5 stars');
        }
        const comment = cleanText(body.comment, MAX_COMMENT, 'comment', false);
        await db.tx(async t => {
            const jam = await lockJam(t, id);
            requireOwner(jam, me, 'judge the games');
            requireJudging(jam);
            const entry = await t.get(`SELECT e.project_id, p.updated_at FROM jam_entries e
                LEFT JOIN projects p ON p.id = e.project_id WHERE e.id = ? AND e.jam_id = ?`, [entryId, id]);
            if (!entry) throw new HttpError(404, 'That game isn\'t in this jam');
            if (entry.project_id === null) {
                throw new HttpError(409, 'This project was deleted, so it can\'t be judged anymore');
            }
            if (body.tested && body.version !== entry.updated_at) {
                throw new HttpError(409, 'This game was just changed. Play it again before you say it\'s tested');
            }
            await t.run('UPDATE jam_entries SET tested_version = ?, stars = ?, comment = ? WHERE id = ?',
                [body.tested ? entry.updated_at : null, stars, comment, entryId]);
        });
        return [200, {ok: true}];
    }, {signedIn: true});

    // Publishes the results: {winners: [1st, 2nd, 3rd]}, the numbers of the
    // entries. 2nd and 3rd place can be left out.
    route('POST', /^\/api\/jams\/(\d{1,9})\/results$/, async ({me, body, params}) => {
        limitActions(me);
        const id = Number(params[0]);
        if (!Array.isArray(body.winners) || body.winners.length > PLACES.length) {
            throw new HttpError(400, 'Invalid request');
        }
        if (body.winners.length === 0) throw new HttpError(400, 'Pick who gets 1st place');
        const winners = body.winners.map(cleanId);
        if (new Set(winners).size !== winners.length) {
            throw new HttpError(400, 'One game can\'t get two places');
        }
        await db.tx(async t => {
            const jam = await lockJam(t, id);
            requireOwner(jam, me, 'publish the results');
            requireJudging(jam);
            // Check everything before changing anything.
            for (const [i, entryId] of winners.entries()) {
                const entry = await t.get(`SELECT e.tested_version, p.id AS project_id, p.updated_at FROM jam_entries e
                    LEFT JOIN projects p ON p.id = e.project_id WHERE e.id = ? AND e.jam_id = ?`, [entryId, id]);
                if (!entry) throw new HttpError(404, 'That game isn\'t in this jam');
                if (entry.project_id === null) {
                    throw new HttpError(409, `The game you picked for ${PLACES[i]} was deleted. Pick another one`);
                }
                if (entry.tested_version !== entry.updated_at) {
                    throw new HttpError(409, `Test the game you picked for ${PLACES[i]} first. ` +
                        'If you did, it was changed after that');
                }
            }
            for (const [i, entryId] of winners.entries()) {
                await t.run('UPDATE jam_entries SET place = ? WHERE id = ?', [i + 1, entryId]);
            }
            // From now on people may change their games again, so remember
            // here which ones were changed too late.
            await t.run(`UPDATE jam_entries SET changed_late = 1 WHERE jam_id = ? AND project_id IN
                (SELECT p.id FROM projects p WHERE p.updated_at > ?)`, [id, jam.ends_at]);
            await t.run('UPDATE jams SET published_at = ? WHERE id = ?', [jam.now, id]);
        });
        return [200, await showJam(id, me)];
    }, {signedIn: true});

    // ---- winning ----------------------------------------------------------

    // "You won!" was seen, so it isn't shown again.
    route('POST', /^\/api\/jams\/(\d{1,9})\/win-seen$/, async ({me, params}) => {
        limitActions(me);
        await db.run(`UPDATE jam_entries SET win_seen_at = ?
            WHERE jam_id = ? AND user_id = ? AND place IS NOT NULL AND win_seen_at IS NULL`,
        [Date.now(), Number(params[0]), me.id]);
        return [200, {ok: true}];
    }, {signedIn: true});

    tools.addToProfile(async user => {
        const rows = await db.all(`SELECT j.id, j.title, j.published_at, e.place FROM jam_entries e
            JOIN jams j ON j.id = e.jam_id WHERE e.user_id = ? AND e.place IS NOT NULL
            ORDER BY j.published_at DESC, j.id DESC LIMIT ?`, [user.id, MAX_TROPHIES]);
        return {
            trophies: rows.map(row => ({
                jam: {id: row.id, title: row.title},
                place: row.place,
                wonAt: row.published_at
            }))
        };
    });
};

module.exports = {SCHEMA, register};
