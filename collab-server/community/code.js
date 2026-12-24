/**
 * The code library: scripts and sprites people share so everyone can use them.
 *
 * Shared code is a small JSON format of our own (made by the editor, see
 * editor/src/lib/tsc-community/code-share.js), not a .sprite3 file: a .sprite3
 * is a zip, and unpacking a stranger's zip can fill up the server's memory.
 * code-check.js checks it here, and once more in the editor before it's used.
 */

'use strict';

const {pipeline} = require('node:stream');
const zlib = require('node:zlib');
const {promisify} = require('node:util');
const {CodeError, checkCode, cleanString, topBlocks} = require('./code-check');

const gzip = promisify(zlib.gzip);

/** Tables (see db.js for {{ID}}, {{BIGINT}} and {{BLOB}}). */
const SCHEMA = [
    // data: what GET /api/code/:id/data answers, ready to send: {"code": ...}
    // as gzipped JSON. size: how many bytes that is.
    // title_lower: made here, because SQLite's LOWER() only knows A-Z.
    `CREATE TABLE IF NOT EXISTS code_items (
        id {{ID}},
        owner_id INTEGER NOT NULL,
        kind TEXT NOT NULL,
        category TEXT NOT NULL,
        title TEXT NOT NULL,
        title_lower TEXT NOT NULL,
        description TEXT NOT NULL,
        data {{BLOB}} NOT NULL,
        size INTEGER NOT NULL,
        block_count INTEGER NOT NULL,
        script_count INTEGER NOT NULL,
        uses INTEGER NOT NULL DEFAULT 0,
        created_at {{BIGINT}} NOT NULL,
        updated_at {{BIGINT}} NOT NULL
    )`,
    'CREATE INDEX IF NOT EXISTS code_items_owner ON code_items (owner_id)',
    'CREATE INDEX IF NOT EXISTS code_items_created ON code_items (created_at)',
    'CREATE INDEX IF NOT EXISTS code_items_uses ON code_items (uses)',
    // Who used what, so using something ten times counts once.
    `CREATE TABLE IF NOT EXISTS code_uses (
        item_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        PRIMARY KEY (item_id, user_id)
    )`
];

const CATEGORIES = ['movement', 'game', 'effects', 'drawing', 'sound', 'text', 'useful', 'other'];
const KINDS = ['script', 'sprite'];

const MB = 1024 * 1024;
const CODE_BODY_BYTES = 11 * MB;
// Storage limits, so shared code can't fill up a free database.
const USER_QUOTA_BYTES = (Number(process.env.USER_CODE_QUOTA_MB) || 10) * MB;
const TOTAL_QUOTA_BYTES = (Number(process.env.TOTAL_CODE_STORAGE_MB) || 60) * MB;
const MAX_ITEMS_PER_PERSON = Number(process.env.CODE_ITEMS_PER_PERSON) || 100;
const MAX_SEARCH_WORDS = 5;

/** Whether a browser can unpack gzip by itself, from its Accept-Encoding header. */
const acceptsGzip = header => String(header || '').toLowerCase()
    .split(',')
    .some(part => {
        const [name, ...settings] = part.split(';').map(text => text.trim());
        return (name === 'gzip' || name === '*') && !settings.some(text => /^q=0(\.0*)?$/.test(text));
    });

// ---- routes ----------------------------------------------------------------

/**
 * Adds this feature's routes.
 * @param {object} tools what api.js shares: route(), db and its helpers
 */
const register = tools => {
    const {
        route, db, log, HttpError, auth, clientIp, cleanText, findUser, isAdmin, withStorageLock,
        PAGE_SIZE, MAX_TITLE, MAX_DESCRIPTION
    } = tools;

    const shareLimiter = new auth.RateLimiter(30, 60 * 60 * 1000);
    const useLimiter = new auth.RateLimiter(300, 10 * 60 * 1000);
    // People who aren't signed in: one address counts once a day per item.
    const anonymousUseLimiter = new auth.RateLimiter(1, 24 * 60 * 60 * 1000);
    // Generous, because a whole class can share one address.
    const lookLimiter = new auth.RateLimiter(Number(process.env.CODE_LOOKS_PER_10_MIN_PER_IP) || 900, 10 * 60 * 1000);
    const downloadLimiter = new auth.RateLimiter(300, 10 * 60 * 1000);

    const COLUMNS = `c.id, c.kind, c.category, c.title, c.description, c.size, c.block_count, c.script_count,
        c.uses, c.created_at, c.updated_at, c.owner_id, u.nickname AS author`;

    const summary = row => ({
        id: row.id,
        kind: row.kind,
        category: row.category,
        title: row.title,
        description: row.description,
        author: row.author,
        size: row.size,
        blockCount: row.block_count,
        scriptCount: row.script_count,
        uses: row.uses,
        createdAt: row.created_at,
        updatedAt: row.updated_at
    });

    const getItem = async id => {
        const row = await db.get(`SELECT ${COLUMNS} FROM code_items c JOIN users u ON u.id = c.owner_id
            WHERE c.id = ?`, [Number(id)]);
        if (!row) throw new HttpError(404, 'That code isn\'t there anymore');
        return row;
    };

    const cleanCategory = value => {
        if (!CATEGORIES.includes(value)) throw new HttpError(400, 'Please pick a category');
        return value;
    };

    const prepareCode = async raw => {
        let code;
        try {
            code = checkCode(raw);
        } catch (e) {
            if (e instanceof CodeError) throw new HttpError(400, e.message);
            throw e;
        }
        return {
            data: await gzip(JSON.stringify({code})),
            kind: code.kind,
            blockCount: code.blocks.filter(block => !block.shadow).length,
            scriptCount: topBlocks(code).length
        };
    };

    /**
     * Refuse code that would go over the per-person or total storage limit.
     * `t` is the transaction (see withStorageLock) that also does the saving.
     */
    const checkQuota = async (t, me, newBytes, replacingId) => {
        const mine = await t.get(`SELECT COUNT(*) AS count, COALESCE(SUM(size), 0) AS total FROM code_items
            WHERE owner_id = ? AND id <> ?`, [me.id, replacingId || 0]);
        if (Number(mine.count) >= MAX_ITEMS_PER_PERSON) {
            throw new HttpError(413, `You can share at most ${MAX_ITEMS_PER_PERSON} things. Delete an old one to make room`);
        }
        if (Number(mine.total) + newBytes > USER_QUOTA_BYTES) {
            throw new HttpError(413, `Your shared code can use at most ${USER_QUOTA_BYTES / MB} MB in total. ` +
                'Delete an old one to make room');
        }
        const all = await t.get('SELECT COALESCE(SUM(size), 0) AS total FROM code_items WHERE id <> ?', [replacingId || 0]);
        if (Number(all.total) + newBytes > TOTAL_QUOTA_BYTES) {
            throw new HttpError(507, 'The code library is full right now, so new code can\'t be shared');
        }
    };

    // GET /api/code?search=&category=&kind=&author=&sort=new|top&offset=
    route('GET', /^\/api\/code$/, async ({req, url}) => {
        if (!lookLimiter.hit(clientIp(req))) {
            throw new HttpError(429, 'Too many searches. Wait a minute and try again');
        }
        const query = url.searchParams;
        const where = [];
        const params = [];
        const words = cleanString((query.get('search') || '').slice(0, 100))
            .toLowerCase()
            .split(/\s+/)
            .filter(Boolean)
            .slice(0, MAX_SEARCH_WORDS);
        for (const word of words) {
            // "%" and "_" are wildcards in LIKE, so they're escaped to mean
            // just themselves (with "!", see the user search in api.js).
            const pattern = `%${word.replace(/[!%_]/g, '!$&')}%`;
            where.push('(c.title_lower LIKE ? ESCAPE \'!\' OR u.nickname_lower LIKE ? ESCAPE \'!\')');
            params.push(pattern, pattern);
        }
        if (query.get('category')) {
            where.push('c.category = ?');
            params.push(cleanCategory(query.get('category')));
        }
        if (query.get('kind')) {
            if (!KINDS.includes(query.get('kind'))) throw new HttpError(400, 'Invalid request');
            where.push('c.kind = ?');
            params.push(query.get('kind'));
        }
        if (query.get('author')) {
            const author = await findUser(query.get('author'));
            if (!author) return [200, {items: [], more: false}];
            where.push('c.owner_id = ?');
            params.push(author.id);
        }
        const offset = Math.max(0, Math.min(10000, parseInt(query.get('offset'), 10) || 0));
        const order = query.get('sort') === 'top' ? 'c.uses DESC, c.id DESC' : 'c.created_at DESC, c.id DESC';
        const rows = await db.all(`SELECT ${COLUMNS} FROM code_items c JOIN users u ON u.id = c.owner_id
            ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
            ORDER BY ${order} LIMIT ? OFFSET ?`, [...params, PAGE_SIZE + 1, offset]);
        return [200, {items: rows.slice(0, PAGE_SIZE).map(summary), more: rows.length > PAGE_SIZE}];
    });

    route('POST', /^\/api\/code$/, async ({me, body}) => {
        if (!shareLimiter.hit(`u${me.id}`)) throw new HttpError(429, 'You shared a lot! Try again later');
        const title = cleanText(body.title, MAX_TITLE, 'title', true);
        const description = cleanText(body.description, MAX_DESCRIPTION, 'description', false);
        const category = cleanCategory(body.category);
        const {data, kind, blockCount, scriptCount} = await prepareCode(body.code);
        const now = Date.now();
        const row = await withStorageLock(async t => {
            await checkQuota(t, me, data.length, 0);
            return t.get(`INSERT INTO code_items (owner_id, kind, category, title, title_lower, description,
                data, size, block_count, script_count, uses, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?) RETURNING id`,
            [me.id, kind, category, title, title.toLowerCase(), description,
                data, data.length, blockCount, scriptCount, now, now]);
        });
        return [201, {item: summary(await getItem(row.id))}];
    }, {signedIn: true, maxBody: CODE_BODY_BYTES});

    route('GET', /^\/api\/code\/(\d{1,9})$/, async ({req, params}) => {
        if (!lookLimiter.hit(clientIp(req))) throw new HttpError(429, 'Slow down a little and try again soon');
        return [200, {item: summary(await getItem(params[0]))}];
    });

    // The code itself. Separate from the list, because it can be big. It's
    // stored the way it's sent, so the server doesn't have to unpack it: many
    // downloads at once would fill up the memory of a small server.
    route('GET', /^\/api\/code\/(\d{1,9})\/data$/, async ({req, res, params}) => {
        if (!downloadLimiter.hit(clientIp(req))) throw new HttpError(429, 'Too many downloads. Try again soon');
        const id = Number(params[0]);
        const meta = await db.get('SELECT updated_at FROM code_items WHERE id = ?', [id]);
        if (!meta) throw new HttpError(404, 'That code isn\'t there anymore');
        const zipped = acceptsGzip(req.headers['accept-encoding']);
        const etag = `"c${id}-${meta.updated_at}${zipped ? '-gzip' : ''}"`;
        const headers = {
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'public, max-age=60',
            'Content-Type': 'application/json; charset=utf-8',
            'ETag': etag,
            'Vary': 'Accept-Encoding',
            'X-Content-Type-Options': 'nosniff'
        };
        if (req.headers['if-none-match'] === etag) {
            res.writeHead(304, headers);
            res.end();
            return null;
        }
        const row = await db.get('SELECT data FROM code_items WHERE id = ?', [id]);
        if (!row) throw new HttpError(404, 'That code isn\'t there anymore');
        if (zipped) {
            res.writeHead(200, Object.assign({
                'Content-Encoding': 'gzip',
                'Content-Length': row.data.length
            }, headers));
            res.end(row.data);
            return null;
        }
        // Unpacks a small piece at a time, as fast as the other side reads.
        res.writeHead(200, headers);
        const unpacking = zlib.createGunzip();
        pipeline(unpacking, res, e => {
            // Someone closing the page halfway is normal.
            if (e && e.code !== 'ERR_STREAM_PREMATURE_CLOSE') log('[code] could not send', id, e.message);
        });
        unpacking.end(row.data);
        return null;
    });

    route('PUT', /^\/api\/code\/(\d{1,9})$/, async ({me, body, params}) => {
        const item = await getItem(params[0]);
        if (item.owner_id !== me.id) throw new HttpError(403, 'Only the person who shared this can change it');
        if (!shareLimiter.hit(`u${me.id}`)) throw new HttpError(429, 'You saved a lot! Try again later');
        const title = typeof body.title === 'undefined' ? item.title : cleanText(body.title, MAX_TITLE, 'title', true);
        const description = typeof body.description === 'undefined' ?
            item.description :
            cleanText(body.description, MAX_DESCRIPTION, 'description', false);
        const category = typeof body.category === 'undefined' ? item.category : cleanCategory(body.category);
        const now = Date.now();
        if (typeof body.code === 'undefined') {
            await db.run(`UPDATE code_items SET title = ?, title_lower = ?, description = ?, category = ?, updated_at = ?
                WHERE id = ?`, [title, title.toLowerCase(), description, category, now, item.id]);
        } else {
            const {data, kind, blockCount, scriptCount} = await prepareCode(body.code);
            await withStorageLock(async t => {
                await checkQuota(t, me, data.length, item.id);
                await t.run(`UPDATE code_items SET title = ?, title_lower = ?, description = ?, category = ?,
                    updated_at = ?, kind = ?, data = ?, size = ?, block_count = ?, script_count = ? WHERE id = ?`,
                [title, title.toLowerCase(), description, category, now,
                    kind, data, data.length, blockCount, scriptCount, item.id]);
            });
        }
        return [200, {item: summary(await getItem(item.id))}];
    }, {signedIn: true, maxBody: CODE_BODY_BYTES});

    route('DELETE', /^\/api\/code\/(\d{1,9})$/, async ({me, params}) => {
        const item = await getItem(params[0]);
        if (item.owner_id !== me.id && !isAdmin(me)) {
            throw new HttpError(403, 'Only the person who shared this can delete it');
        }
        await db.tx(async t => {
            await t.run('DELETE FROM code_uses WHERE item_id = ?', [item.id]);
            await t.run('DELETE FROM reports WHERE kind = ? AND target = ?', ['code', String(item.id)]);
            await t.run('DELETE FROM code_items WHERE id = ?', [item.id]);
        });
        return [200, {ok: true}];
    }, {signedIn: true});

    // Someone added this code to their project. Counts once per person, and
    // not for the person who shared it, so "most used" means something.
    route('POST', /^\/api\/code\/(\d{1,9})\/use$/, async ({req, me, params}) => {
        const ip = clientIp(req);
        if (!useLimiter.hit(ip)) throw new HttpError(429, 'Slow down a little and try again soon');
        const item = await getItem(params[0]);
        if (me && me.id !== item.owner_id) {
            await db.tx(async t => {
                const added = await t.run('INSERT INTO code_uses (item_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING',
                    [item.id, me.id]);
                if (added.changes) await t.run('UPDATE code_items SET uses = uses + 1 WHERE id = ?', [item.id]);
            });
        } else if (!me && anonymousUseLimiter.hit(`${ip}|${item.id}`)) {
            await db.run('UPDATE code_items SET uses = uses + 1 WHERE id = ?', [item.id]);
        }
        return [200, {uses: (await getItem(item.id)).uses}];
    });

    tools.addToProfile(async user => {
        const row = await db.get('SELECT COUNT(*) AS count FROM code_items WHERE owner_id = ?', [user.id]);
        return {codeCount: Number(row.count)};
    });
};

module.exports = {SCHEMA, register};
