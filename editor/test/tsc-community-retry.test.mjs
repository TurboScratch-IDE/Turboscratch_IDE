/**
 * @fileoverview
 * Tests that Explore, Code, Jams and the rest survive tunnels that drop new
 * connections, without ever sending something that changes things twice.
 */

import {test, beforeEach} from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = {protocol: 'https:', hostname: 'example.com'};
process.env.TSC_COLLAB_SERVER = 'wss://rooms.example.com';
const {api} = await import('../src/lib/tsc-community/api.js');

let sent;
let failures;
let now = Date.now();

beforeEach(t => {
    sent = [];
    failures = 0;
    // Every test starts without a connection.
    now += 60 * 60 * 1000;
    t.mock.method(Date, 'now', () => now);
    // Don't really wait between the tries.
    t.mock.method(globalThis, 'setTimeout', callback => setImmediate(callback));
    t.mock.method(globalThis, 'fetch', (url, {method = 'GET'} = {}) => {
        sent.push(`${method} ${new URL(url).pathname}`);
        if (failures > 0) {
            failures--;
            return Promise.reject(new TypeError('Failed to fetch'));
        }
        return Promise.resolve(new Response('{"ok":true}', {headers: {'Content-Type': 'application/json'}}));
    });
});

test('looking at something tries again when the connection is dropped', async () => {
    failures = 3;
    assert.deepEqual(await api.jams(), {ok: true});
    assert.deepEqual(sent, Array(4).fill('GET /api/jams'));
});

test('it gives up with a clear message when the server is really away', async () => {
    failures = Infinity;
    await assert.rejects(api.jams(), /Couldn't reach the TurboScratch server/);
    assert.equal(sent.length, 4);
});

test('changes first find a connection that works, and are sent once', async () => {
    failures = 2;
    await api.love(5);
    assert.deepEqual(sent, ['GET /health', 'GET /health', 'GET /health', 'POST /api/projects/5/love']);
    // The connection is still there now.
    await api.unlove(5);
    assert.deepEqual(sent.slice(4), ['DELETE /api/projects/5/love']);
});

test('a change that fails halfway is not sent again', async () => {
    await api.jams();
    failures = 1;
    await assert.rejects(api.love(5), /Couldn't reach/);
    assert.deepEqual(sent, ['GET /api/jams', 'POST /api/projects/5/love']);
});
