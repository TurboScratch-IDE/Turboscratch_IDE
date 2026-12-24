'use strict';

// Game jams: the whole life of a jam, who may do what, secret prize messages.
// Uses a temporary SQLite file, or PostgreSQL when DATABASE_URL is set (CI),
// so every nickname here ends with this run's random letters.
//
// The API runs inside this test (not as a separate server.js), so the test
// can move the clock: `Date` is a pretend one, and days pass without waiting.

const {test, before, after, mock} = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const RUN = crypto.randomBytes(3).toString('hex');
const nick = name => `${name}_${RUN}`;
process.env.SIGNUPS_PER_HOUR_PER_IP = '1000';

const {openDatabase} = require('../community/db');
const {createCommunityApi} = require('../community/api');

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tsc-jams-'));
const FAKE_SB3 = Buffer.from('504b0506000000000000000000000000000000000000', 'hex').toString('base64');
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

let db;
let server;
let base;
const tokens = {};

/** Lets this much time pass. */
const pass = ms => mock.timers.tick(ms);

const api = async (method, url, as, body) => {
    const headers = {};
    if (as) headers.Authorization = `Bearer ${tokens[as]}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${base}${url}`, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await res.text();
    return {status: res.status, data: JSON.parse(text), text};
};

/** Like api(), but it has to work. */
const ok = async (...args) => {
    const res = await api(...args);
    assert.ok(res.status < 300, `${args[0]} ${args[1]} as ${args[2]}: ${res.status} ${res.text}`);
    return res.data;
};

/** It has to be refused, with this status and a message like this. */
const refused = async (status, message, ...args) => {
    const res = await api(...args);
    assert.strictEqual(res.status, status, `${args[0]} ${args[1]} as ${args[2]}: ${res.text}`);
    assert.match(res.data.error, message);
};

// Every person is used in one test only, so tests don't share limits.
const signup = async (...names) => {
    for (const name of names) {
        const {token} = await ok('POST', '/api/signup', null, {nickname: nick(name), password: `pw-${RUN}-jams-1`});
        tokens[name] = token;
    }
};

const post = async (as, title) => (await ok('POST', '/api/projects', as, {title, data: FAKE_SB3})).project;

const PRIZES = [
    {prize: 'A drawing of your character', secret: 'SECRET-ONE'},
    {prize: 'I play all your games', secret: 'SECRET-TWO'},
    {prize: 'A big thank-you', secret: 'SECRET-THREE'}
];

const makeJam = async (as, more = {}) => {
    const {jam} = await ok('POST', '/api/jams', as, Object.assign({
        title: 'Space Jam', theme: 'A game in space', rules: 'Be nice', prizes: PRIZES, endsAt: Date.now() + (2 * DAY)
    }, more));
    return jam;
};

const enter = async (as, jam, title = `Game by ${as}`) => {
    const project = await post(as, title);
    const {entries} = await ok('PUT', `/api/jams/${jam.id}/entry`, as, {projectId: project.id});
    return Object.assign({}, entries.find(e => e.author === nick(as)), {project});
};

const review = (as, jam, entry, more = {}) => api('PUT', `/api/jams/${jam.id}/entries/${entry.id}/review`, as,
    Object.assign({tested: true, stars: 4, comment: 'Fun!', version: entry.project.updatedAt}, more));

const listed = async (list, jam, as) => {
    const {lists} = await ok('GET', '/api/jams', as);
    return lists[list].jams.find(j => j.id === jam.id);
};

before(async () => {
    mock.timers.enable({apis: ['Date'], now: Date.now()});
    db = await openDatabase({databaseUrl: process.env.DATABASE_URL, dataDir: DATA_DIR});
    let community = createCommunityApi({db, log: (...args) => console.error(...args)});
    server = http.createServer((req, res) => community.handle(req, res));
    await new Promise(resolve => {
        server.listen(0, '127.0.0.1', resolve);
    });
    base = `http://127.0.0.1:${server.address().port}`;
    // Like a real owner: first the account, then the setting (and a restart).
    await signup('admin');
    process.env.ADMIN_NICKNAMES = nick('admin');
    community = createCommunityApi({db, log: (...args) => console.error(...args)});
});

after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => {
        server.close(resolve);
    });
    await db.close();
    fs.rmSync(DATA_DIR, {recursive: true, force: true});
    mock.timers.reset();
});

test('a whole jam, from the idea to the trophies', async () => {
    await signup('host', 'ann', 'ben', 'cas', 'dee');
    const jam = await makeJam('host', {startsAt: Date.now() + DAY, endsAt: Date.now() + (3 * DAY)});
    assert.strictEqual(jam.state, 'coming');
    assert.strictEqual(jam.owner, nick('host'));
    assert.strictEqual((await listed('coming', jam)).firstPrize, 'A drawing of your character');

    const annsGame = await post('ann', 'Rocket');
    await refused(409, /hasn't started/, 'PUT', `/api/jams/${jam.id}/entry`, 'ann', {projectId: annsGame.id});

    pass(DAY);
    assert.strictEqual((await listed('running', jam)).state, 'running');
    const ann = await enter('ann', jam, 'Moon');
    const ben = await enter('ben', jam);
    const cas = await enter('cas', jam);
    const dee = await enter('dee', jam);
    assert.strictEqual((await listed('running', jam, 'ann')).entered, true);
    assert.strictEqual((await listed('running', jam, 'host')).entered, false);

    // Changing the entry keeps it one entry.
    let view = await ok('PUT', `/api/jams/${jam.id}/entry`, 'ann', {projectId: annsGame.id});
    assert.strictEqual(view.entries.length, 4);
    assert.strictEqual(view.entries.find(e => e.author === nick('ann')).project.title, 'Rocket');
    ann.project = annsGame;
    // Withdrawing and entering again.
    view = await ok('DELETE', `/api/jams/${jam.id}/entry`, 'dee');
    assert.strictEqual(view.entries.length, 3);
    view = await ok('PUT', `/api/jams/${jam.id}/entry`, 'dee', {projectId: dee.project.id});
    dee.id = view.entries.find(e => e.author === nick('dee')).id;

    // Judging starts when the jam is over.
    assert.strictEqual((await review('host', jam, ann)).status, 409);
    pass(2 * DAY);
    assert.strictEqual((await listed('judging', jam)).entryCount, 4);
    await refused(409, /is over/, 'PUT', `/api/jams/${jam.id}/entry`, 'ann', {projectId: annsGame.id});
    await refused(409, /is over/, 'DELETE', `/api/jams/${jam.id}/entry`, 'ann');

    assert.strictEqual((await review('host', jam, ann, {stars: 5, comment: 'Wow'})).status, 200);
    assert.strictEqual((await review('host', jam, ben, {stars: 3, comment: ''})).status, 200);
    assert.strictEqual((await review('host', jam, cas)).status, 200);
    const judging = await ok('GET', `/api/jams/${jam.id}`, 'host');
    const annJudged = judging.entries.find(e => e.id === ann.id);
    assert.deepStrictEqual([annJudged.tested, annJudged.stars, annJudged.comment], [true, 5, 'Wow']);
    assert.strictEqual(judging.entries.find(e => e.id === dee.id).tested, false);

    await refused(409, /Test the game you picked for 1st place/,
        'POST', `/api/jams/${jam.id}/results`, 'host', {winners: [dee.id]});
    const results = await ok('POST', `/api/jams/${jam.id}/results`, 'host', {winners: [ann.id, cas.id, ben.id]});
    assert.strictEqual(results.jam.state, 'finished');

    // Everybody sees the places, stars and comments.
    const open = await ok('GET', `/api/jams/${jam.id}`);
    assert.deepStrictEqual(open.entries.map(e => [e.author, e.place, e.stars, e.comment]), [
        [nick('ann'), 1, 5, 'Wow'],
        [nick('cas'), 2, 4, 'Fun!'],
        [nick('ben'), 3, 3, ''],
        [nick('dee'), null, null, '']
    ]);
    assert.strictEqual((await listed('finished', jam)).winner, nick('ann'));

    // The results stay as they are.
    await refused(409, /results are out/, 'POST', `/api/jams/${jam.id}/results`, 'host', {winners: [ben.id]});
    assert.strictEqual((await review('host', jam, ann, {stars: 1})).status, 409);
    await refused(409, /can't be cancelled/, 'DELETE', `/api/jams/${jam.id}`, 'host');

    // "You won!", until it was seen.
    const {wins} = await ok('GET', '/api/jams', 'ann');
    assert.deepStrictEqual(wins, [
        {jam: {id: jam.id, title: 'Space Jam'}, place: 1, prize: 'A drawing of your character'}
    ]);
    assert.deepStrictEqual((await ok('GET', '/api/jams', 'dee')).wins, []);
    await ok('POST', `/api/jams/${jam.id}/win-seen`, 'dee');
    assert.strictEqual((await ok('GET', '/api/jams', 'ann')).wins.length, 1);
    await ok('POST', `/api/jams/${jam.id}/win-seen`, 'ann');
    assert.deepStrictEqual((await ok('GET', '/api/jams', 'ann')).wins, []);

    const {trophies} = await ok('GET', `/api/users/${nick('ann')}`);
    assert.strictEqual(trophies.length, 1);
    assert.deepStrictEqual([trophies[0].jam.title, trophies[0].place], ['Space Jam', 1]);
    assert.deepStrictEqual((await ok('GET', `/api/users/${nick('dee')}`)).trophies, []);
});

test('secret messages reach only the owner and the winner of that place', async () => {
    await signup('keeper', 'gold', 'silver', 'none');
    const jam = await makeJam('keeper');
    const people = [null, 'gold', 'silver', 'none', 'admin'];

    /** Which secrets are anywhere in the answers `as` can get. */
    const secretsSeen = async as => {
        const answers = [
            await api('GET', '/api/jams', as),
            await api('GET', `/api/jams/${jam.id}`, as),
            await api('GET', '/api/jams?list=running', as),
            await api('GET', '/api/jams?list=judging', as),
            await api('GET', '/api/jams?list=finished', as),
            await api('GET', `/api/users/${nick('gold')}`, as),
            await api('GET', `/api/users/${nick('silver')}`, as)
        ];
        if (as) answers.push(await api('POST', `/api/jams/${jam.id}/win-seen`, as));
        const text = answers.map(a => a.text).join('\n');
        return ['SECRET-ONE', 'SECRET-TWO', 'SECRET-THREE'].filter(secret => text.includes(secret));
    };
    const nobodySeesAny = async () => {
        for (const as of people) assert.deepStrictEqual(await secretsSeen(as), [], `seen by ${as}`);
    };

    await nobodySeesAny();
    const gold = await enter('gold', jam);
    const silver = await enter('silver', jam);
    await enter('none', jam);
    await nobodySeesAny();
    // Everybody may know that there is one.
    assert.deepStrictEqual((await ok('GET', `/api/jams/${jam.id}`)).jam.prizes.map(p => [p.hasSecret, p.secret]),
        [[true, undefined], [true, undefined], [true, undefined]]);
    pass(2 * DAY);
    await review('keeper', jam, gold);
    await review('keeper', jam, silver);
    await nobodySeesAny();
    await ok('POST', `/api/jams/${jam.id}/results`, 'keeper', {winners: [gold.id, silver.id]});

    assert.deepStrictEqual(await secretsSeen('keeper'), ['SECRET-ONE', 'SECRET-TWO', 'SECRET-THREE']);
    assert.deepStrictEqual(await secretsSeen('gold'), ['SECRET-ONE']);
    assert.deepStrictEqual(await secretsSeen('silver'), ['SECRET-TWO']);
    for (const as of [null, 'none', 'admin']) assert.deepStrictEqual(await secretsSeen(as), [], `seen by ${as}`);
    const {jam: mine} = await ok('GET', `/api/jams/${jam.id}`, 'silver');
    assert.deepStrictEqual(mine.prizes.map(p => p.secret), [undefined, 'SECRET-TWO', undefined]);
});

test('stars and comments are private until the results', async () => {
    await signup('judge', 'player', 'fan');
    const jam = await makeJam('judge');
    const entry = await enter('player', jam);
    pass(2 * DAY);
    await review('judge', jam, entry, {stars: 2, comment: 'HIDDEN-COMMENT'});
    for (const as of [null, 'player', 'fan', 'admin']) {
        const res = await api('GET', `/api/jams/${jam.id}`, as);
        assert.ok(!res.text.includes('HIDDEN-COMMENT'), `comment seen by ${as}`);
        const [seen] = res.data.entries;
        for (const key of ['stars', 'comment', 'tested', 'place', 'changedAfterTest']) {
            assert.ok(!(key in seen), `${key} seen by ${as}`);
        }
    }
});

test('only the right people can do things', async () => {
    await signup('boss', 'kid', 'other');
    const jam = await makeJam('boss');
    const at = `/api/jams/${jam.id}`;

    for (const [method, url] of [
        ['POST', '/api/jams'], ['PUT', `${at}/entry`], ['DELETE', `${at}/entry`], ['POST', `${at}/end`],
        ['PUT', `${at}/entries/1/review`], ['POST', `${at}/results`], ['POST', `${at}/win-seen`], ['DELETE', at]
    ]) {
        await refused(401, /sign in/, method, url, null, method === 'DELETE' ? undefined : {});
    }

    const bossGame = await post('boss', 'Mine');
    await refused(403, /You made this jam/, 'PUT', `${at}/entry`, 'boss', {projectId: bossGame.id});
    await refused(403, /your own projects/, 'PUT', `${at}/entry`, 'kid', {projectId: bossGame.id});
    const entry = await enter('kid', jam);
    await refused(403, /made this jam/, 'POST', `${at}/end`, 'kid');
    await refused(403, /made this jam/, 'DELETE', at, 'other');

    await ok('POST', `${at}/end`, 'boss');
    // Being an owner of the server doesn't make you the judge.
    for (const as of ['kid', 'other', 'admin']) {
        assert.strictEqual((await review(as, jam, entry)).status, 403);
        await refused(403, /made this jam/, 'POST', `${at}/results`, as, {winners: [entry.id]});
    }
});

test('ending early, cancelling, and what the server\'s owners may delete', async () => {
    await signup('maker', 'guest');
    const soon = await makeJam('maker', {startsAt: Date.now() + HOUR});
    await refused(409, /hasn't started/, 'POST', `/api/jams/${soon.id}/end`, 'maker');
    await ok('DELETE', `/api/jams/${soon.id}`, 'maker');
    await refused(404, /doesn't exist/, 'GET', `/api/jams/${soon.id}`);

    // Ending early closes the entries right away.
    const jam = await makeJam('maker');
    const entry = await enter('guest', jam);
    pass(HOUR);
    const ended = await ok('POST', `/api/jams/${jam.id}/end`, 'maker');
    assert.strictEqual(ended.jam.state, 'judging');
    assert.strictEqual(ended.jam.endsAt, Date.now());
    await refused(409, /over already/, 'POST', `/api/jams/${jam.id}/end`, 'maker');
    await refused(409, /is over/, 'DELETE', `/api/jams/${jam.id}/entry`, 'guest');

    // An owner of the server can delete a jam with results; its reports,
    // entries and prizes go with it, and the posted games stay.
    await review('maker', jam, entry);
    await ok('POST', `/api/jams/${jam.id}/results`, 'maker', {winners: [entry.id]});
    await ok('POST', '/api/reports', 'guest', {kind: 'jam', target: jam.id, reason: 'Not nice'});
    const reported = async () => (await ok('GET', '/api/reports', 'admin')).reports
        .some(r => r.kind === 'jam' && r.target === String(jam.id));
    assert.strictEqual(await reported(), true);
    await ok('DELETE', `/api/jams/${jam.id}`, 'admin');
    assert.strictEqual(await reported(), false);
    await refused(404, /doesn't exist/, 'GET', `/api/jams/${jam.id}`);
    for (const table of ['jam_entries', 'jam_prizes']) {
        const left = await db.get(`SELECT COUNT(*) AS count FROM ${table} WHERE jam_id = ?`, [jam.id]);
        assert.strictEqual(Number(left.count), 0, table);
    }
    assert.deepStrictEqual((await ok('GET', `/api/users/${nick('guest')}`)).trophies, []);
    assert.strictEqual((await api('GET', `/api/projects/${entry.project.id}`)).status, 200);
});

test('a game that changes after the end is marked, and has to be tested again', async () => {
    await signup('tester', 'late', 'fair');
    const jam = await makeJam('tester');
    const late = await enter('late', jam);
    const fair = await enter('fair', jam);
    const see = async (entry, as = 'tester') => (await ok('GET', `/api/jams/${jam.id}`, as)).entries
        .find(e => e.id === entry.id);
    const change = async (as, entry) => {
        pass(MINUTE);
        entry.project = (await ok('PUT', `/api/projects/${entry.project.id}`, as, {data: FAKE_SB3})).project;
    };

    // Making it better while the jam runs is what a jam is for.
    pass(DAY);
    await change('late', late);
    assert.strictEqual((await see(late)).changedLate, false);
    pass(DAY);
    assert.strictEqual((await see(late)).changedLate, false);

    assert.strictEqual((await review('tester', jam, late)).status, 200);
    assert.strictEqual((await review('tester', jam, fair)).status, 200);
    assert.strictEqual((await see(late)).tested, true);
    await change('late', late);
    const changed = await see(late);
    assert.deepStrictEqual([changed.changedLate, changed.tested, changed.changedAfterTest], [true, false, true]);
    assert.strictEqual((await see(late, null)).changedLate, true, 'everybody can see it');
    assert.strictEqual((await see(fair)).changedLate, false);

    // Saying "tested" about the old version doesn't count for the new one.
    const old = await review('tester', jam, late, {version: late.project.updatedAt - MINUTE});
    assert.strictEqual(old.status, 409);
    await refused(409, /Test the game/, 'POST', `/api/jams/${jam.id}/results`, 'tester', {winners: [late.id]});
    assert.strictEqual((await see(fair)).place, null, 'nothing was published');
    assert.strictEqual((await review('tester', jam, late)).status, 200);
    await ok('POST', `/api/jams/${jam.id}/results`, 'tester', {winners: [fair.id, late.id]});

    // Changes after the results are fine.
    await change('fair', fair);
    assert.strictEqual((await see(fair, null)).changedLate, false);
    assert.strictEqual((await see(late, null)).changedLate, true);
});

test('deleted projects', async () => {
    await signup('dora', 'quit', 'gone', 'champ');
    const jam = await makeJam('dora');
    const quit = await enter('quit', jam);
    const gone = await enter('gone', jam, 'PRIVATE-TITLE');
    const champ = await enter('champ', jam);

    // While the jam runs: the entry is taken out, and another one can come.
    await ok('DELETE', `/api/projects/${quit.project.id}`, 'quit');
    assert.strictEqual((await ok('GET', `/api/jams/${jam.id}`)).entries.length, 2);
    await enter('quit', jam, 'Another one');

    // While judging: the entry stays, without the project and its title.
    pass(2 * DAY);
    await ok('DELETE', `/api/projects/${gone.project.id}`, 'gone');
    const judging = await api('GET', `/api/jams/${jam.id}`, 'dora');
    const ghost = judging.data.entries.find(e => e.id === gone.id);
    assert.deepStrictEqual([ghost.author, ghost.project, ghost.tested], [nick('gone'), null, false]);
    assert.ok(!judging.text.includes('PRIVATE-TITLE'));
    assert.strictEqual((await review('dora', jam, gone)).status, 409);
    await refused(409, /was deleted/, 'POST', `/api/jams/${jam.id}/results`, 'dora', {winners: [gone.id]});

    // After the results: whoever won keeps the place and the trophy.
    await review('dora', jam, champ);
    await ok('POST', `/api/jams/${jam.id}/results`, 'dora', {winners: [champ.id]});
    await ok('DELETE', `/api/projects/${champ.project.id}`, 'champ');
    const {entries} = await ok('GET', `/api/jams/${jam.id}`, 'champ');
    assert.deepStrictEqual([entries[0].author, entries[0].place, entries[0].project], [nick('champ'), 1, null]);
    assert.strictEqual((await ok('GET', `/api/users/${nick('champ')}`)).trophies.length, 1);
});

test('odd input is refused with a clear message', async () => {
    await signup('odd', 'odd2');
    const now = Date.now();
    const good = {title: 'T', theme: 'Th', prizes: [{prize: 'P'}], endsAt: now + DAY};
    const bad = (more, message) => refused(400, message, 'POST', '/api/jams', 'odd', Object.assign({}, good, more));
    await bad({title: '  '}, /enter a name/);
    await bad({title: 'x'.repeat(61)}, /at most 60/);
    await bad({title: {a: 1}}, /enter a name/);
    await bad({theme: ''}, /enter a theme/);
    await bad({rules: 'x'.repeat(1001)}, /at most 1000/);
    await bad({prizes: []}, /prize for 1st place/);
    await bad({prizes: 'gold'}, /prize for 1st place/);
    await bad({prizes: [null, {prize: 'second'}]}, /prize for 1st place/);
    await bad({prizes: [{prize: 'x'.repeat(101)}]}, /at most 100/);
    await bad({prizes: [{prize: 'P', secret: 'x'.repeat(301)}]}, /at most 300/);
    await bad({prizes: [{prize: 'P'}, {secret: 'psst'}]}, /prize for 2nd place too/);
    await bad({prizes: [{prize: '1'}, {prize: '2'}, {prize: '3'}, {prize: '4'}]}, /at most 3/);
    for (const endsAt of [undefined, null, 'tomorrow', String(now + DAY), 1.5, -1, 1e300, [now + DAY]]) {
        await bad({endsAt}, /Pick when the jam ends/);
    }
    await bad({startsAt: 'now'}, /Pick when the jam starts/);
    await bad({endsAt: now - 1}, /in the past/);
    await bad({endsAt: now + (9 * MINUTE)}, /at least 10 minutes/);
    await bad({endsAt: now + (91 * DAY)}, /at most 90 days/);
    await bad({startsAt: now + (2 * DAY)}, /at least 10 minutes/);
    await bad({startsAt: now + (61 * DAY), endsAt: now + (62 * DAY)}, /at most 60 days/);

    // A start in the past means "now"; a missing 2nd prize is fine.
    const jam = await makeJam('odd', {startsAt: now - DAY, prizes: [{prize: 'P'}, null, {prize: 'P3'}]});
    assert.deepStrictEqual([jam.startsAt, jam.state], [now, 'running']);
    assert.deepStrictEqual(jam.prizes.map(p => [p.place, p.hasSecret]), [[1, false], [3, false]]);

    const at = `/api/jams/${jam.id}`;
    for (const projectId of [undefined, null, 'x', '1', 1.5, 0, -1, 1e12, {}]) {
        await refused(400, /Invalid/, 'PUT', `${at}/entry`, 'odd2', {projectId});
    }
    await refused(404, /project doesn't exist/, 'PUT', `${at}/entry`, 'odd2', {projectId: 2147483647});
    for (const id of ['999999999', '0']) await refused(404, /jam doesn't exist/, 'GET', `/api/jams/${id}`);
    await refused(404, /./, 'GET', '/api/jams/99999999999999');
    await refused(404, /./, 'GET', '/api/jams/abc');
    await refused(400, /Invalid/, 'GET', '/api/jams?list=toString');
    assert.deepStrictEqual((await ok('GET', '/api/jams?list=running&offset=-5x')).jams.some(j => j.id === jam.id), true);

    const entry = await enter('odd2', jam);
    pass(2 * DAY);
    for (const stars of [0, 6, 2.5, '3', true, [3]]) {
        assert.strictEqual((await review('odd', jam, entry, {stars})).status, 400, `stars ${JSON.stringify(stars)}`);
    }
    assert.strictEqual((await review('odd', jam, entry, {tested: 'yes'})).status, 400);
    assert.strictEqual((await review('odd', jam, entry, {comment: 'x'.repeat(501)})).status, 400);
    assert.strictEqual((await review('odd', jam, {id: entry.id + 1000, project: entry.project})).status, 404);
    await review('odd', jam, entry, {stars: null});
    for (const [winners, message] of [
        [undefined, /Invalid/], ['1', /Invalid/], [[], /1st place/], [[null], /Invalid/], [[String(entry.id)], /Invalid/],
        [[entry.id, entry.id], /two places/], [[1, 2, 3, 4], /Invalid/]
    ]) {
        await refused(400, message, 'POST', `${at}/results`, 'odd', {winners});
    }
    await refused(404, /isn't in this jam/, 'POST', `${at}/results`, 'odd', {winners: [entry.id + 1000]});
    await ok('POST', `${at}/results`, 'odd', {winners: [entry.id]});
});

test('entries and winners from another jam can\'t be used', async () => {
    await signup('two', 'visitor');
    const first = await makeJam('two');
    const second = await makeJam('two');
    const inFirst = await enter('visitor', first);
    await enter('visitor', second);
    pass(2 * DAY);
    assert.strictEqual((await review('two', second, inFirst)).status, 404);
    await review('two', first, inFirst);
    await refused(404, /isn't in this jam/, 'POST', `/api/jams/${second.id}/results`, 'two', {winners: [inFirst.id]});
});

test('at most 3 jams at a time, also with many requests at once', async () => {
    await signup('busy', 'helper');
    const body = {title: 'Many', theme: 'Th', prizes: [{prize: 'P'}], endsAt: Date.now() + DAY};
    const answers = await Promise.all(Array.from({length: 6}, () => api('POST', '/api/jams', 'busy', body)));
    assert.deepStrictEqual(answers.map(a => a.status).sort(), [201, 201, 201, 409, 409, 409]);
    const jams = answers.filter(a => a.status === 201).map(a => a.data.jam);
    await enter('helper', jams[0]);

    // Jams that ended without entries don't count: there's nothing to judge.
    pass(DAY);
    const empty = await listed('finished', jams[1]);
    assert.deepStrictEqual([empty.state, empty.resultsAt, empty.winner], ['finished', null, null]);
    await refused(409, /Nobody entered/, 'POST', `/api/jams/${jams[1].id}/results`, 'busy', {winners: [1]});
    await makeJam('busy');
    await makeJam('busy');
    await refused(409, /at most 3/, 'POST', '/api/jams', 'busy', Object.assign({}, body, {endsAt: Date.now() + DAY}));
    // An empty one can still be cleaned up.
    await ok('DELETE', `/api/jams/${jams[1].id}`, 'busy');
});

test('making jams over and over is stopped for a while', async () => {
    await signup('spammer');
    for (let i = 0; i < 10; i++) {
        const jam = await makeJam('spammer');
        await ok('DELETE', `/api/jams/${jam.id}`, 'spammer');
    }
    await refused(429, /a lot of jams/, 'POST', '/api/jams', 'spammer', {
        title: 'T', theme: 'Th', prizes: [{prize: 'P'}], endsAt: Date.now() + DAY
    });
    pass(HOUR + 1);
    await makeJam('spammer');
});

test('many things at the same moment don\'t break the rules', async () => {
    await signup('calm', 'fast', 'slow');
    const jam = await makeJam('calm');
    const games = [];
    for (let i = 0; i < 5; i++) games.push(await post('fast', `Game ${i}`));
    await Promise.all(games.map(game => ok('PUT', `/api/jams/${jam.id}/entry`, 'fast', {projectId: game.id})));
    const {entries: [fast, ...others]} = await ok('GET', `/api/jams/${jam.id}`);
    assert.strictEqual(others.length, 0, 'one entry per person');

    // Entering a project while it's being deleted: never an entry without a project.
    for (const game of games) {
        await Promise.all([
            api('PUT', `/api/jams/${jam.id}/entry`, 'fast', {projectId: game.id}),
            api('DELETE', `/api/projects/${game.id}`, 'fast')
        ]);
        const {entries} = await ok('GET', `/api/jams/${jam.id}`);
        assert.ok(entries.every(e => e.project), 'no entry without a project while the jam runs');
    }
    assert.ok(fast);

    // Two clicks on "Publish", with different winners: one of them counts.
    // Publishing and cancelling at once: one of them happens, completely.
    const other = await makeJam('calm');
    const picks = {};
    for (const each of [jam, other]) picks[each.id] = [await enter('fast', each), await enter('slow', each)];
    pass(2 * DAY);
    for (const each of [jam, other]) {
        for (const entry of picks[each.id]) assert.strictEqual((await review('calm', each, entry)).status, 200);
    }
    const publish = (each, reverse) => {
        const winners = picks[each.id].map(entry => entry.id);
        if (reverse) winners.reverse();
        return api('POST', `/api/jams/${each.id}/results`, 'calm', {winners});
    };
    const twice = await Promise.all([publish(jam), publish(jam, true)]);
    assert.deepStrictEqual(twice.map(a => a.status).sort(), [200, 409]);
    const published = await ok('GET', `/api/jams/${jam.id}`);
    assert.strictEqual(published.jam.state, 'finished');
    assert.deepStrictEqual(published.entries.map(e => e.place), [1, 2]);

    const [results, cancel] = await Promise.all([publish(other), api('DELETE', `/api/jams/${other.id}`, 'calm')]);
    const left = await api('GET', `/api/jams/${other.id}`);
    assert.strictEqual([results.status, cancel.status, left.status].join(' '),
        results.status === 200 ? '200 409 200' : '404 200 404');
});

test('lists are sorted, and long ones come in parts', async () => {
    // Straight into the database: nobody may have this many jams.
    await signup('many');
    const {id: ownerId} = await db.get('SELECT id FROM users WHERE nickname = ?', [nick('many')]);
    const ends = Array.from({length: 25}, (_, i) => Date.now() + ((i + 1) * HOUR));
    for (const endsAt of ends.slice().reverse()) {
        await db.run(`INSERT INTO jams (owner_id, title, theme, rules, starts_at, ends_at, created_at)
            VALUES (?, 'Many', 'Th', '', ?, ?, ?)`, [ownerId, Date.now(), endsAt, Date.now()]);
    }
    const found = [];
    let offset = 0;
    let more = true;
    while (more) {
        const part = await ok('GET', `/api/jams?list=running&offset=${offset}`);
        assert.ok(part.jams.length <= 20);
        found.push(...part.jams);
        offset += part.jams.length;
        more = part.more;
    }
    assert.deepStrictEqual(found.filter(j => j.owner === nick('many')).map(j => j.endsAt), ends, 'soonest end first');
    assert.strictEqual(new Set(found.map(j => j.id)).size, found.length);
    assert.strictEqual((await ok('GET', '/api/jams')).now, Date.now());
});
