'use strict';

// Finding people: GET /api/users?search=<start of a nickname>.
// Uses a temporary SQLite file, or PostgreSQL when DATABASE_URL is set (CI),
// so every nickname here starts with this run's random letters.

const {test, before, after} = require('node:test');
const assert = require('node:assert');
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tsc-user-search-'));
const RUN = crypto.randomBytes(3).toString('hex');
// Low, so the test can reach it quickly.
const SEARCH_LIMIT = 25;
// A tiny valid zip ("PK..."), standing in for an .sb3 file
const FAKE_SB3 = Buffer.from('504b0506000000000000000000000000000000000000', 'hex').toString('base64');

let serverProcess;
let base;

const api = async (method, url, {token, body, ip} = {}) => {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    // The test server trusts one proxy hop, so this simulates visitors' addresses.
    headers['X-Forwarded-For'] = ip || '192.0.2.10';
    if (body) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${base}${url}`, {method, headers, body: body ? JSON.stringify(body) : undefined});
    return {status: res.status, data: await res.json()};
};

const search = (text, ip) => api('GET', `/api/users?search=${encodeURIComponent(text)}`, {ip});

const signup = async nickname => {
    const res = await api('POST', '/api/signup', {body: {nickname, password: `pw-${RUN}-search-123`}});
    assert.strictEqual(res.status, 201, JSON.stringify(res.data));
    return res.data.token;
};

const postProject = async (token, title) => {
    const res = await api('POST', '/api/projects', {token, body: {title, data: FAKE_SB3}});
    assert.strictEqual(res.status, 201, JSON.stringify(res.data));
};

before(() => new Promise((resolve, reject) => {
    serverProcess = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(__dirname, '..', 'server.js')], {
        env: Object.assign({}, process.env, {
            PORT: '0',
            HOST: '127.0.0.1',
            DATA_DIR,
            SIGNUPS_PER_HOUR_PER_IP: '1000',
            TRUSTED_PROXY_HOPS: '1',
            USER_SEARCHES_PER_10_MIN_PER_IP: String(SEARCH_LIMIT)
        }),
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
}));

after(async () => {
    await new Promise(resolve => {
        serverProcess.once('exit', resolve);
        serverProcess.kill('SIGINT');
    });
    fs.rmSync(DATA_DIR, {recursive: true, force: true});
});

test('finds people whose nickname starts with the text, ignoring capitals, without signing in', async () => {
    const ann = await signup(`f${RUN}Ann`);
    await signup(`f${RUN}anna`);
    await signup(`g${RUN}ann`);
    await postProject(ann, 'One');
    await postProject(ann, 'Two');

    const found = await search(`F${RUN}AN`, '198.51.100.1');
    assert.strictEqual(found.status, 200, JSON.stringify(found.data));
    assert.deepStrictEqual(found.data.users, [
        {nickname: `f${RUN}Ann`, projectCount: 2}
    ], 'nicknames keep their capitals; only nickname and project count are shared; ' +
        'someone who posted nothing is not suggested');

    // Someone who posted nothing is found by their exact nickname only.
    const exact = await search(`f${RUN}ANNA`, '198.51.100.1');
    assert.deepStrictEqual(exact.data.users, [{nickname: `f${RUN}anna`, projectCount: 0}]);

    // The exact nickname comes first.
    await postProject(await signup(`f${RUN}Ann2`), 'Three');
    const first = await search(`f${RUN}ann`, '198.51.100.1');
    assert.deepStrictEqual(first.data.users.map(u => u.nickname), [`f${RUN}Ann`, `f${RUN}Ann2`]);

    // Only the start counts: "ann" in the middle isn't found.
    const middle = await search(`${RUN}ann`, '198.51.100.1');
    assert.deepStrictEqual(middle.data.users, []);

    const nobody = await search(`f${RUN}zzz`, '198.51.100.1');
    assert.deepStrictEqual(nobody.data.users, []);
});

test('"_" and "%" are just characters, not wildcards', async () => {
    for (const nickname of [`u${RUN}_bob`, `u${RUN}xbob`, `u${RUN}xxbob`]) {
        await postProject(await signup(nickname), 'Project');
    }

    const underscore = await search(`u${RUN}_`, '198.51.100.2');
    assert.deepStrictEqual(underscore.data.users.map(u => u.nickname), [`u${RUN}_bob`]);

    // "%" can't be in a nickname, so nobody matches (it doesn't mean "anything").
    const percent = await search(`u${RUN}%`, '198.51.100.2');
    assert.strictEqual(percent.status, 200);
    assert.deepStrictEqual(percent.data.users, []);
    const everything = await search('%%', '198.51.100.2');
    assert.deepStrictEqual(everything.data.users, []);

    // Other characters that can't be in nicknames find nobody either.
    for (const text of [`u${RUN}'`, `u${RUN} x`, `u${RUN}!`, `u${RUN}\\`, `u${RUN}?`]) {
        const res = await search(text, '198.51.100.2');
        assert.strictEqual(res.status, 200, text);
        assert.deepStrictEqual(res.data.users, [], text);
    }
});

test('searches need at least 2 characters, and too long finds nobody', async () => {
    const one = await search('a', '198.51.100.3');
    assert.strictEqual(one.status, 400);
    assert.match(one.data.error, /at least 2/);
    const missing = await api('GET', '/api/users', {ip: '198.51.100.3'});
    assert.strictEqual(missing.status, 400);
    const spaces = await search('   ', '198.51.100.3');
    assert.strictEqual(spaces.status, 400);
    const long = await search('a'.repeat(21), '198.51.100.3');
    assert.strictEqual(long.status, 200);
    assert.deepStrictEqual(long.data.users, []);
});

test('at most 20 people come back', async () => {
    for (let i = 0; i < 22; i++) {
        await postProject(await signup(`m${RUN}u${String(i).padStart(2, '0')}`), 'Project');
    }
    const res = await search(`m${RUN}`, '198.51.100.4');
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.users.length, 20);
    const names = res.data.users.map(u => u.nickname);
    assert.strictEqual(new Set(names).size, 20, 'no one twice');
    assert.ok(names.every(name => name.startsWith(`m${RUN}u`)));
});

test('searches are limited per address, and other addresses are not affected', async () => {
    const ip = '203.0.113.50';
    for (let i = 0; i < SEARCH_LIMIT; i++) {
        const res = await search(`f${RUN}`, ip);
        assert.strictEqual(res.status, 200, `search ${i + 1}`);
    }
    const blocked = await search(`f${RUN}`, ip);
    assert.strictEqual(blocked.status, 429);
    assert.match(blocked.data.error, /Too many searches/);
    // Bad searches count too, so they can't be used to get around it.
    const bad = await search('a', ip);
    assert.strictEqual(bad.status, 429);
    // Faking an address in front doesn't help: only the proxy's entry (last) counts.
    const spoofed = await search(`f${RUN}`, `10.1.2.3, ${ip}`);
    assert.strictEqual(spoofed.status, 429);

    const elsewhere = await search(`f${RUN}`, '203.0.113.51');
    assert.strictEqual(elsewhere.status, 200);
    // Profiles (also used by older editors to look someone up) still work.
    const profile = await api('GET', `/api/users/f${RUN}Ann`, {ip});
    assert.strictEqual(profile.status, 200);
});

test('a profile is still found by its exact nickname, with any capitals', async () => {
    const res = await api('GET', `/api/users/F${RUN}ANN`, {ip: '198.51.100.5'});
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.user.nickname, `f${RUN}Ann`);
    assert.strictEqual(res.data.projects.length, 2);
});
