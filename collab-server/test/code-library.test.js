'use strict';

// The code library: sharing, finding, using, changing and deleting code.
// Which broken and nasty code is refused is tested in the editor's
// test/tsc-code-check.test.mjs, which checks the server's code-check.js too.
// Uses a temporary SQLite file, or PostgreSQL when DATABASE_URL is set (CI),
// so every nickname and title here has this run's random letters.

const {test, before, after} = require('node:test');
const assert = require('node:assert');
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tsc-code-'));
const RUN = crypto.randomBytes(3).toString('hex');
const OWNER = `Owner${RUN}`;
const MAX_ITEMS = 6;

let serverProcess;
let base;
const tokens = {};
let addresses = 0;

const api = async (method, url, {as, body, ip} = {}) => {
    const headers = {};
    if (as) headers.Authorization = `Bearer ${tokens[as]}`;
    // The test server trusts one proxy hop, so this simulates visitors' addresses.
    headers['X-Forwarded-For'] = ip || '192.0.2.1';
    if (body) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${base}${url}`, {method, headers, body: body ? JSON.stringify(body) : undefined});
    return {status: res.status, data: await res.json()};
};

const signup = async name => {
    const nickname = name === 'owner' ? OWNER : `${name}_${RUN}`;
    const res = await api('POST', '/api/signup', {body: {nickname, password: `pw-${RUN}-library-123`}});
    assert.strictEqual(res.status, 201, JSON.stringify(res.data));
    tokens[name] = res.data.token;
};

/** "when flag clicked, say [text]" */
const script = (text = 'Hello!') => ({
    version: 1,
    kind: 'script',
    blocks: [
        {id: 'b1', opcode: 'event_whenflagclicked', fields: {}, inputs: {}, next: 'b2', x: 0, y: 0},
        {id: 'b2', opcode: 'looks_say', fields: {}, inputs: {MESSAGE: ['b3', 'b3']}},
        {id: 'b3', opcode: 'text', shadow: true, fields: {TEXT: [text]}, inputs: {}}
    ],
    variables: [],
    comments: []
});

/** The start of a PNG of 48 x 48. Then random bytes, so it can't be made smaller by zipping it. */
const png = bytes => Buffer.concat([
    Buffer.from('89504e470d0a1a0a0000000d49484452000000300000003008060000005702f987', 'hex'),
    crypto.randomBytes(bytes)
]);

const sprite = bytes => Object.assign(script(), {
    kind: 'sprite',
    sprite: {name: 'Cat', costumes: [{name: 'one', asset: 0}], sounds: []},
    assets: [{format: 'png', data: png(bytes).toString('base64')}]
});

const share = (as, title, more = {}) => api('POST', '/api/code', {
    as, body: Object.assign({title: `${title} ${RUN}`, description: '', category: 'game', code: script()}, more)
});

const shared = async (...args) => {
    const res = await share(...args);
    assert.strictEqual(res.status, 201, JSON.stringify(res.data));
    return res.data.item;
};

const list = async (query, options) => {
    const res = await api('GET', `/api/code?${new URLSearchParams(query)}`, options);
    assert.strictEqual(res.status, 200, JSON.stringify(res.data));
    return res.data.items;
};

/** The titles a search finds, without this run's letters. */
const titles = async query => (await list(Object.assign({}, query, {search: `${query.search || ''} ${RUN}`})))
    .map(item => item.title.replace(` ${RUN}`, ''));

const start = env => new Promise((resolve, reject) => {
    base = null;
    serverProcess = spawn(process.execPath,
        ['--disable-warning=ExperimentalWarning', path.join(__dirname, '..', 'server.js')], {
            env: Object.assign({}, process.env, {
                PORT: '0',
                HOST: '127.0.0.1',
                DATA_DIR,
                SIGNUPS_PER_HOUR_PER_IP: '1000',
                TRUSTED_PROXY_HOPS: '1',
                USER_CODE_QUOTA_MB: '1',
                CODE_ITEMS_PER_PERSON: String(MAX_ITEMS)
            }, env),
            stdio: ['ignore', 'pipe', 'inherit']
        });
    let output = '';
    serverProcess.stdout.on('data', chunk => {
        output += chunk;
        const listening = /listening on ws:\/\/[^:]+:(\d+)/.exec(output);
        if (listening && !base) {
            base = `http://127.0.0.1:${listening[1]}`;
            resolve();
        }
    });
    serverProcess.on('error', reject);
});

const stop = () => new Promise(resolve => {
    serverProcess.once('exit', resolve);
    serverProcess.kill('SIGINT');
});

before(async () => {
    // Nobody can sign up with an owner's name, so the account comes first and then the setting.
    await start({});
    await signup('owner');
    await stop();
    await start({ADMIN_NICKNAMES: OWNER});
    for (const name of ['ann', 'ben', 'cleo', 'dan', 'eve', 'fay', 'gus']) await signup(name);
});

after(async () => {
    await stop();
    fs.rmSync(DATA_DIR, {recursive: true, force: true});
});

test('sharing needs an account; looking and using don\'t', async () => {
    assert.strictEqual((await share(null, 'No account')).status, 401);

    const item = await shared('ann', 'Say hello', {description: 'It talks', category: 'text'});
    assert.strictEqual(item.author, `ann_${RUN}`);
    assert.strictEqual(item.kind, 'script');
    assert.strictEqual(item.category, 'text');
    assert.strictEqual(item.description, 'It talks');
    assert.strictEqual(item.blockCount, 2, 'values in slots aren\'t counted as blocks');
    assert.strictEqual(item.scriptCount, 1);
    assert.strictEqual(item.uses, 0);

    const one = await api('GET', `/api/code/${item.id}`);
    assert.deepStrictEqual(one.data.item, item);
    const data = await api('GET', `/api/code/${item.id}/data`);
    assert.strictEqual(data.status, 200);
    assert.strictEqual(data.data.code.blocks[2].fields.TEXT[0], 'Hello!');
    assert.strictEqual((await api('GET', '/api/code/999999999')).status, 404);
    assert.strictEqual((await api('GET', '/api/code/999999999/data')).status, 404);
    // Bigger than a database number: not found, not a crash.
    assert.strictEqual((await api('GET', '/api/code/99999999999999')).status, 404);

    const profile = await api('GET', `/api/users/ann_${RUN}`);
    assert.strictEqual(profile.data.codeCount, 1);
});

test('the title, category and code are checked', async () => {
    const tries = {
        'no title': {title: '  '},
        'a title that\'s too long': {title: 'x'.repeat(101)},
        'a description that\'s too long': {description: 'x'.repeat(2001)},
        'no category': {category: null},
        'a made-up category': {category: 'constructor'},
        'no code': {code: null},
        'text as code': {code: 'when flag clicked'},
        'no blocks': {code: Object.assign(script(), {blocks: []})}
    };
    for (const [name, more] of Object.entries(tries)) {
        const res = await share('ann', 'Bad', more);
        assert.strictEqual(res.status, 400, name);
        assert.ok(res.data.error, name);
    }
    const evil = script();
    evil.blocks[1].opcode = 'evil_run';
    const res = await share('ann', 'Evil', {code: evil});
    assert.strictEqual(res.status, 400);
    assert.match(res.data.error, /extension from another website/);
    assert.deepStrictEqual(await titles({author: `ann_${RUN}`}), ['Say hello']);
});

test('crafted code that would crash a project is refused', async () => {
    const flag = {id: 'b1', opcode: 'event_whenflagclicked', fields: {}, inputs: {}, next: 'b2'};
    const after = (...blocks) => Object.assign(script(), {blocks: [flag, ...blocks]});
    const tries = {
        'a variable block without a variable': after({id: 'b2', opcode: 'data_setvariableto', fields: {}, inputs: {}}),
        'a custom block called constructor': after({
            id: 'b2', opcode: 'procedures_call', fields: {}, inputs: {}, mutation: {proccode: 'constructor', ids: []}
        }),
        'text where the message menu belongs': after(
            {id: 'b2', opcode: 'event_broadcast', fields: {}, inputs: {BROADCAST_INPUT: ['b3', 'b3']}},
            {id: 'b3', opcode: 'text', shadow: true, fields: {TEXT: ['go']}, inputs: {}}
        ),
        'a key hat without a key': Object.assign(script(), {
            blocks: [{id: 'b1', opcode: 'event_whenkeypressed', fields: {}, inputs: {}}]
        }),
        '501 blocks in a row': Object.assign(script(), {
            blocks: Array.from({length: 501}, (_, i) => ({
                id: `b${i + 1}`, opcode: 'looks_show', fields: {}, inputs: {}, next: i < 500 ? `b${i + 2}` : null
            }))
        })
    };
    const giant = sprite(10);
    const picture = png(10);
    picture.writeUInt32BE(30000, 16);
    picture.writeUInt32BE(30000, 20);
    giant.assets[0].data = picture.toString('base64');
    tries['a tiny file with a giant picture'] = giant;
    for (const [name, code] of Object.entries(tries)) {
        const res = await share('gus', 'Crafted', {code});
        assert.strictEqual(res.status, 400, name);
        assert.ok(res.data.error, name);
    }
    assert.deepStrictEqual(await list({author: `gus_${RUN}`}), []);

    const settings = Object.assign(script(), {
        comments: [{block: 'b1', text: 'tw nocompile'}, {block: 'b2', text: 'Says hello'}]
    });
    const item = await shared('gus', 'Comments', {code: settings});
    const {data} = await api('GET', `/api/code/${item.id}/data`);
    assert.deepStrictEqual(data.code.comments.map(comment => comment.text), ['Says hello']);
});

test('what isn\'t known is not stored', async () => {
    const code = Object.assign(script('a\u0000b'), {extensionURLs: {pen: 'https://evil.example'}});
    code.blocks[0].surprise = 'x';
    const item = await shared('ann', 'Extra', {code});
    const {data} = await api('GET', `/api/code/${item.id}/data`);
    assert.doesNotMatch(JSON.stringify(data), /evil|surprise/);
    assert.strictEqual(data.code.blocks[2].fields.TEXT[0], 'ab');
    await api('DELETE', `/api/code/${item.id}`, {as: 'ann'});
});

test('only the person who shared it can change it', async () => {
    const item = await shared('ann', 'Mine');
    const url = `/api/code/${item.id}`;
    assert.strictEqual((await api('PUT', url, {body: {title: 'x'}})).status, 401);
    assert.strictEqual((await api('PUT', url, {as: 'ben', body: {title: 'x'}})).status, 403);
    // Not even the server's owner: they can only take it away.
    assert.strictEqual((await api('PUT', url, {as: 'owner', body: {title: 'x'}})).status, 403);
    assert.strictEqual((await api('PUT', url, {as: 'ann', body: {title: ''}})).status, 400);
    assert.strictEqual((await api('PUT', url, {as: 'ann', body: {category: 'nope'}})).status, 400);
    assert.strictEqual((await api('PUT', url, {as: 'ann', body: {code: {}}})).status, 400);

    const renamed = await api('PUT', url, {as: 'ann', body: {title: `Better ${RUN}`, category: 'useful'}});
    assert.strictEqual(renamed.status, 200);
    assert.strictEqual(renamed.data.item.title, `Better ${RUN}`);
    assert.strictEqual(renamed.data.item.category, 'useful');
    assert.strictEqual(renamed.data.item.createdAt, item.createdAt);
    assert.deepStrictEqual(await titles({search: 'better'}), ['Better'], 'found by its new title');
    const before = await api('GET', `${url}/data`);
    assert.strictEqual(before.data.code.blocks[2].fields.TEXT[0], 'Hello!', 'the code stayed');

    await api('PUT', url, {as: 'ann', body: {code: script('New!')}});
    const changed = await api('GET', `${url}/data`);
    assert.strictEqual(changed.data.code.blocks[2].fields.TEXT[0], 'New!');
    assert.strictEqual((await api('GET', url)).data.item.title, `Better ${RUN}`, 'the title stayed');
});

test('it can be deleted by the person who shared it and by the server\'s owner', async () => {
    const [mine, reported] = [await shared('ben', 'Delete me'), await shared('ben', 'Not nice')];
    const url = `/api/code/${mine.id}`;
    assert.strictEqual((await api('DELETE', url)).status, 401);
    assert.strictEqual((await api('DELETE', url, {as: 'ann'})).status, 403);
    assert.strictEqual((await api('DELETE', url, {as: 'ben'})).status, 200);
    assert.strictEqual((await api('GET', url)).status, 404);
    assert.strictEqual((await api('DELETE', url, {as: 'ben'})).status, 404);

    // Its reports go with it; others stay.
    for (const target of [reported.id, mine.id + 1000000]) {
        const report = await api('POST', '/api/reports', {as: 'ann', body: {kind: 'code', target, reason: 'Rude words'}});
        assert.strictEqual(report.status, 201, JSON.stringify(report.data));
    }
    await api('POST', `/api/code/${reported.id}/use`, {as: 'ann'});
    assert.strictEqual((await api('DELETE', `/api/code/${reported.id}`, {as: 'owner'})).status, 200);
    const {data} = await api('GET', '/api/reports', {as: 'owner'});
    const targets = data.reports.filter(report => report.kind === 'code').map(report => report.target);
    assert.ok(!targets.includes(String(reported.id)));
    assert.ok(targets.includes(String(mine.id + 1000000)));
});

test('search looks at titles and authors, and % and _ are just characters', async () => {
    await shared('cleo', '100% fun', {category: 'effects'});
    await shared('cleo', '100 percent', {category: 'effects'});
    await shared('cleo', 'snake_game');
    await shared('cleo', 'snakeXgame');
    await shared('cleo', 'ÉCOLE!');

    assert.deepStrictEqual(await titles({search: '100%'}), ['100% fun']);
    assert.deepStrictEqual(await titles({search: 'e_g'}), ['snake_game']);
    assert.deepStrictEqual(await titles({search: '%'}), ['100% fun']);
    assert.deepStrictEqual(await titles({search: 'SNAKE'}), ['snakeXgame', 'snake_game'], 'newest first');
    assert.deepStrictEqual(await titles({search: 'école!'}), ['ÉCOLE!'], 'other letters than a-z have capitals too');
    assert.deepStrictEqual(await titles({search: 'fun 100'}), ['100% fun'], 'words in any order');
    assert.deepStrictEqual(await titles({search: '\' OR 1=1 --'}), []);
    assert.deepStrictEqual(await titles({search: '\u0000snake_'}), ['snake_game']);
    assert.strictEqual((await titles({search: 'CLEO'})).length, 5, 'by author');

    assert.deepStrictEqual(await titles({search: 'cleo', category: 'effects'}), ['100 percent', '100% fun']);
    assert.strictEqual((await titles({search: 'cleo', kind: 'sprite'})).length, 0);
    assert.strictEqual((await titles({author: `CLEO_${RUN}`})).length, 5);
    assert.deepStrictEqual(await list({author: `nobody_${RUN}`}), []);
    assert.strictEqual((await api('GET', '/api/code?category=nope')).status, 400);
    assert.strictEqual((await api('GET', '/api/code?kind=nope')).status, 400);
    assert.deepStrictEqual(await titles({search: 'cleo', offset: 4}), ['100% fun']);
});

test('uses count once per person, and not for your own code', async () => {
    const [first, second] = [await shared('dan', 'Popular'), await shared('dan', 'Newer')];
    const use = (as, ip) => api('POST', `/api/code/${first.id}/use`, {as, ip});
    assert.strictEqual((await use('dan')).data.uses, 0);
    assert.strictEqual((await use('ann')).data.uses, 1);
    assert.strictEqual((await use('ann')).data.uses, 1);
    assert.strictEqual((await use('ben')).data.uses, 2);
    assert.strictEqual((await use(null, '192.0.2.50')).data.uses, 3);
    assert.strictEqual((await use(null, '192.0.2.50')).data.uses, 3);
    assert.strictEqual((await use(null, '192.0.2.51')).data.uses, 4);
    assert.strictEqual((await api('POST', '/api/code/999999999/use')).status, 404);

    const author = `dan_${RUN}`;
    assert.deepStrictEqual((await list({author})).map(item => item.id), [second.id, first.id]);
    assert.deepStrictEqual((await list({author, sort: 'top'})).map(item => item.id), [first.id, second.id]);
});

test('sprites, and how much one person can share', async () => {
    const big = 600 * 1024;
    const first = await shared('eve', 'Sprite', {code: sprite(big)});
    assert.strictEqual(first.kind, 'sprite');
    assert.ok(first.size > big && first.size < big * 1.1, 'stored zipped, so base64 costs nothing');
    const {data} = await api('GET', `/api/code/${first.id}/data`);
    assert.strictEqual(data.code.sprite.name, 'Cat');
    assert.ok(data.code.assets[0].data.length > big);

    // 1 MB per person on this test server
    const second = await share('eve', 'Too much', {code: sprite(big)});
    assert.strictEqual(second.status, 413);
    assert.match(second.data.error, /at most 1 MB/);
    const replaced = await api('PUT', `/api/code/${first.id}`, {as: 'eve', body: {code: sprite(big)}});
    assert.strictEqual(replaced.status, 200, 'replacing doesn\'t count the old one');

    const broken = sprite(10);
    broken.assets[0].data = Buffer.from('<script>').toString('base64');
    const notPicture = await share('eve', 'Not a picture', {code: broken});
    assert.strictEqual(notPicture.status, 400);
    assert.match(notPicture.data.error, /broken/);
    const huge = await share('eve', 'Huge', {code: sprite(5 * 1024 * 1024)});
    assert.strictEqual(huge.status, 400);
    assert.match(huge.data.error, /at most 4 MB/);

    for (let i = 1; i < MAX_ITEMS; i++) await shared('eve', `Small ${i}`);
    const more = await share('eve', 'One more');
    assert.strictEqual(more.status, 413);
    assert.match(more.data.error, /at most 6 things/);
});

test('many uploads at the same moment can\'t pass the limits together', async () => {
    const answers = await Promise.all(Array.from({length: 5}, (_, i) => (
        share('fay', `Together ${i}`, {code: sprite(400 * 1024)})
    )));
    assert.deepStrictEqual(answers.map(res => res.status).sort(), [201, 201, 413, 413, 413]);
    const items = await list({author: `fay_${RUN}`});
    assert.strictEqual(items.length, 2);

    // Also when they replace something.
    const code = sprite(600 * 1024);
    const changes = await Promise.all(items.map(item => (
        api('PUT', `/api/code/${item.id}`, {as: 'fay', body: {code}})
    )));
    assert.deepStrictEqual(changes.map(res => res.status).sort(), [200, 413]);
    const sizes = (await list({author: `fay_${RUN}`})).map(item => item.size);
    assert.ok(sizes[0] + sizes[1] <= 1024 * 1024, sizes.join(' + '));

    // And the number of things.
    const small = await Promise.all(Array.from({length: 6}, (_, i) => share('fay', `Small ${i}`)));
    assert.strictEqual(small.filter(res => res.status === 201).length, MAX_ITEMS - 2);
});

/** The bytes and headers as they're sent. fetch() always asks for gzip and unpacks it. */
const download = (url, headers = {}) => new Promise((resolve, reject) => {
    http.get(`${base}${url}`, {headers}, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => resolve({status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks)}));
        res.on('error', reject);
    }).on('error', reject);
});

test('downloads are zipped for browsers and unpacked for everyone else', async () => {
    const [item] = await list({author: `eve_${RUN}`, kind: 'sprite'});
    const url = `/api/code/${item.id}/data`;

    const zipped = await download(url, {'Accept-Encoding': 'gzip, deflate, br'});
    assert.strictEqual(zipped.status, 200);
    assert.strictEqual(zipped.headers['content-encoding'], 'gzip');
    assert.strictEqual(zipped.body.length, item.size, 'sent the way it\'s stored');
    assert.strictEqual(Number(zipped.headers['content-length']), item.size);
    const code = zlib.gunzipSync(zipped.body).toString();
    assert.strictEqual(JSON.parse(code).code.sprite.name, 'Cat');

    for (const accept of [null, 'identity', 'br', 'gzip;q=0', 'deflate, gzip; q=0.0']) {
        const plain = await download(url, accept ? {'Accept-Encoding': accept} : {});
        assert.strictEqual(plain.status, 200);
        assert.strictEqual(plain.headers['content-encoding'], undefined, String(accept));
        assert.ok(plain.body.toString() === code, 'the same code');
        assert.notStrictEqual(plain.headers.etag, zipped.headers.etag, 'other bytes, other name');
    }

    for (const headers of [{'Accept-Encoding': 'gzip'}, {}]) {
        const first = await download(url, headers);
        assert.strictEqual(first.headers['access-control-allow-origin'], '*');
        assert.strictEqual(first.headers['cache-control'], 'public, max-age=60');
        assert.strictEqual(first.headers.vary, 'Accept-Encoding');
        assert.strictEqual(first.headers['content-type'], 'application/json; charset=utf-8');
        const again = await download(url, Object.assign({'If-None-Match': first.headers.etag}, headers));
        assert.strictEqual(again.status, 304);
        assert.strictEqual(again.body.length, 0);
        assert.strictEqual(again.headers['access-control-allow-origin'], '*');
        assert.strictEqual(again.headers.vary, 'Accept-Encoding');
        assert.strictEqual(again.headers['content-encoding'], undefined);
    }

    // Changed code gets another ETag, so nobody keeps the old one.
    const before = zipped.headers.etag;
    await api('PUT', `/api/code/${item.id}`, {as: 'eve', body: {code: script('Now a script')}});
    const changed = await download(url, {'Accept-Encoding': 'gzip', 'If-None-Match': before});
    assert.strictEqual(changed.status, 200);
    assert.match(zlib.gunzipSync(changed.body).toString(), /Now a script/);
});

test('sharing very often is slowed down', async () => {
    await signup('fast');
    let last;
    // Refused ones count too, or guessing what gets through would be free.
    for (let i = 0; i < 31; i++) last = await share('fast', 'Spam', {title: ''});
    assert.strictEqual(last.status, 429);
});

test('using things very often from one address is slowed down', async () => {
    const item = (await list({author: `dan_${RUN}`}))[0];
    const ip = `192.0.2.${100 + addresses++}`;
    const answers = await Promise.all(Array.from({length: 301}, () => api('POST', `/api/code/${item.id}/use`, {ip})));
    assert.strictEqual(answers.filter(res => res.status === 429).length, 1);
});
