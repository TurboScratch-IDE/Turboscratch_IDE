'use strict';

// Loves on projects, reports, and what the server's owners may do.
// Uses a temporary SQLite file, or PostgreSQL when DATABASE_URL is set (CI),
// so every nickname here ends with this run's random letters.

const {test, before, after} = require('node:test');
const assert = require('node:assert');
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tsc-social-'));
const RUN = crypto.randomBytes(3).toString('hex');
const OWNER = `Owner${RUN}`;
const FAKE_SB3 = Buffer.from('504b0506000000000000000000000000000000000000', 'hex').toString('base64');

let serverProcess;
let base;
const tokens = {};

const api = async (method, url, {as, body} = {}) => {
    const headers = {};
    if (as) headers.Authorization = `Bearer ${tokens[as]}`;
    if (body) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${base}${url}`, {method, headers, body: body ? JSON.stringify(body) : undefined});
    return {status: res.status, data: await res.json()};
};

const signup = async (name, nickname) => {
    const res = await api('POST', '/api/signup', {body: {nickname, password: `pw-${RUN}-social-123`}});
    assert.strictEqual(res.status, 201, JSON.stringify(res.data));
    tokens[name] = res.data.token;
    return res.data.user;
};

const post = async (as, title) => {
    const res = await api('POST', '/api/projects', {as, body: {title, data: FAKE_SB3}});
    assert.strictEqual(res.status, 201, JSON.stringify(res.data));
    return res.data.project.id;
};

const start = env => new Promise((resolve, reject) => {
    base = null;
    serverProcess = spawn(process.execPath,
        ['--disable-warning=ExperimentalWarning', path.join(__dirname, '..', 'server.js')], {
            env: Object.assign({}, process.env, {
                PORT: '0',
                HOST: '127.0.0.1',
                DATA_DIR,
                SIGNUPS_PER_HOUR_PER_IP: '1000',
                USER_QUOTA_MB: '1'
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
    // Like a real owner: first the account, then the setting and a restart.
    await start({});
    assert.strictEqual((await signup('owner', OWNER)).isAdmin, false);
    await stop();
    await start({ADMIN_NICKNAMES: ` ${OWNER.toUpperCase()} , Late${RUN}`});
    assert.strictEqual((await api('GET', '/api/me', {as: 'owner'})).data.user.isAdmin, true);
    assert.strictEqual((await signup('ann', `Ann${RUN}`)).isAdmin, false);
    await signup('ben', `Ben${RUN}`);
});

after(async () => {
    await stop();
    fs.rmSync(DATA_DIR, {recursive: true, force: true});
});

test('a stranger can\'t make the account of a server owner', async () => {
    const res = await api('POST', '/api/signup', {body: {nickname: `late${RUN}`, password: `pw-${RUN}-social-123`}});
    assert.strictEqual(res.status, 409);
    assert.match(res.data.error, /kept for the owner/);
});

test('a project counts each person\'s love once, and everybody sees the number', async () => {
    const id = await post('ann', 'Loved');
    const other = await post('ann', 'Not loved');
    assert.strictEqual((await api('POST', `/api/projects/${id}/love`)).status, 401, 'needs an account');
    assert.deepStrictEqual((await api('POST', `/api/projects/${id}/love`, {as: 'ben'})).data, {loves: 1});
    const again = await Promise.all([1, 2, 3].map(() => api('POST', `/api/projects/${id}/love`, {as: 'ben'})));
    assert.ok(again.every(res => res.status === 200 && res.data.loves === 1), 'loving twice counts once');
    assert.deepStrictEqual((await api('POST', `/api/projects/${id}/love`, {as: 'owner'})).data, {loves: 2});

    assert.strictEqual((await api('GET', `/api/projects/${id}`)).data.project.loves, 2);
    assert.strictEqual((await api('GET', `/api/projects/${other}`)).data.project.loves, 0);
    assert.deepStrictEqual((await api('GET', '/api/loves', {as: 'ben'})).data, {projects: [id]});
    const popular = (await api('GET', '/api/projects?sort=loves')).data.projects.map(p => p.id);
    assert.ok(popular.indexOf(id) >= 0 && popular.indexOf(id) < popular.indexOf(other), 'most loved first');
    const newest = (await api('GET', '/api/projects?sort=x;DROP')).data.projects.map(p => p.id);
    assert.ok(newest.indexOf(other) < newest.indexOf(id), 'anything else means newest first');

    assert.deepStrictEqual((await api('DELETE', `/api/projects/${id}/love`, {as: 'ben'})).data, {loves: 1});
    assert.deepStrictEqual((await api('GET', '/api/loves', {as: 'ben'})).data, {projects: []});
    assert.strictEqual((await api('POST', '/api/projects/999999999/love', {as: 'ben'})).status, 404);
});

test('reports only reach the owner of the server', async () => {
    const id = await post('ann', 'Bad <b>project</b>');
    const report = body => api('POST', '/api/reports', {as: 'ben', body});
    assert.strictEqual((await api('POST', '/api/reports', {body: {kind: 'project', target: id, reason: 'x'}})).status, 401);
    assert.strictEqual((await report({kind: 'project', target: id, reason: '  '})).status, 400, 'a reason is needed');
    assert.strictEqual((await report({kind: 'planet', target: id, reason: 'x'})).status, 400);
    assert.strictEqual((await report({kind: 'project', target: 999999999, reason: 'x'})).status, 404);
    assert.strictEqual((await report({kind: 'jam', target: '1 OR 1=1', reason: 'x'})).status, 400);
    assert.strictEqual((await report({kind: 'project', target: id, reason: 'first'})).status, 201);
    assert.strictEqual((await report({kind: 'project', target: id, reason: 'It is mean'})).status, 201);
    assert.strictEqual((await report({kind: 'user', target: `ANN${RUN}`, reason: 'Rude'})).status, 201);

    assert.strictEqual((await api('GET', '/api/reports')).status, 401);
    assert.strictEqual((await api('GET', '/api/reports', {as: 'ann'})).status, 403);
    const mine = (await api('GET', '/api/reports', {as: 'owner'})).data.reports.filter(r => r.reporter === `Ben${RUN}`);
    assert.deepStrictEqual(mine.map(r => [r.kind, r.target, r.reason]).sort(), [
        ['project', String(id), 'It is mean'],
        ['user', `Ann${RUN}`, 'Rude']
    ], 'reporting again replaces the first text');

    const userReport = mine.find(r => r.kind === 'user').id;
    assert.strictEqual((await api('DELETE', `/api/reports/${userReport}`, {as: 'ben'})).status, 403);
    assert.strictEqual((await api('DELETE', `/api/reports/${userReport}`, {as: 'owner'})).status, 200);

    // Someone else can't delete it, the server's owner can: loves and reports go too.
    assert.strictEqual((await api('DELETE', `/api/projects/${id}`, {as: 'ben'})).status, 403);
    assert.strictEqual((await api('DELETE', `/api/projects/${id}`, {as: 'owner'})).status, 200);
    const left = (await api('GET', '/api/reports', {as: 'owner'})).data.reports.filter(r => r.reporter === `Ben${RUN}`);
    assert.deepStrictEqual(left, []);
});

test('one person can\'t send reports without end', async () => {
    await signup('spammer', `Spam${RUN}`);
    const id = await post('ann', 'Fine');
    let last;
    for (let i = 0; i < 21; i++) {
        last = await api('POST', '/api/reports', {as: 'spammer', body: {kind: 'project', target: id, reason: `${i}`}});
    }
    assert.strictEqual(last.status, 429);
});

test('uploads at the same moment can\'t pass the storage limit together', async () => {
    await signup('hoarder', `Hoard${RUN}`);
    // 0.4 MB each, with 1 MB allowed.
    const data = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.alloc(400 * 1024)]).toString('base64');
    const results = await Promise.all(Array.from({length: 8}, (_, i) => (
        api('POST', '/api/projects', {as: 'hoarder', body: {title: `Big ${i}`, data}})
    )));
    assert.deepStrictEqual(results.map(res => res.status).sort(), [201, 201, 413, 413, 413, 413, 413, 413]);
    const {projects} = (await api('GET', `/api/users/Hoard${RUN}`)).data;
    assert.strictEqual(projects.length, 2);
});
