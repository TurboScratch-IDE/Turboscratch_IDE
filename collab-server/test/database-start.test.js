// Starting a server while another one is busy (like during a new deploy).
//
// Only for PostgreSQL, so only when DATABASE_URL is set (CI): SQLite is used by
// one server at a time.

'use strict';

const {test} = require('node:test');
const {openDatabase} = require('../community/db');

const databaseUrl = process.env.DATABASE_URL;
const options = {skip: databaseUrl ? false : 'needs PostgreSQL (DATABASE_URL)'};

test('a server that starts never blocks someone who is deleting a jam', options, async () => {
    const db = await openDatabase({databaseUrl});
    let starting;
    try {
        // The same order as DELETE /api/jams/<id>: first the entries, then the jam.
        await db.tx(async t => {
            await t.run('DELETE FROM jam_entries WHERE jam_id = ?', [-1]);
            starting = openDatabase({databaseUrl});
            starting.catch(() => {}); // looked at below
            // Go on when the new server waits for the entries.
            for (let tries = 0; ; tries++) {
                const waiting = await db.get(`SELECT COUNT(*) AS count FROM pg_locks
                    WHERE NOT granted AND relation = 'jam_entries'::regclass`);
                if (Number(waiting.count) > 0) break;
                if (tries > 200) throw new Error('The new server never waited for the entries');
                await new Promise(resolve => setTimeout(resolve, 25));
            }
            // This was "deadlock detected" when the new server kept the jams locked.
            await t.run('DELETE FROM jams WHERE id = ?', [-1]);
        });
        const second = await starting;
        await second.close();
    } finally {
        await db.close();
    }
});

test('servers can start at the same moment', options, async () => {
    const all = await Promise.all([1, 2, 3, 4].map(() => openDatabase({databaseUrl})));
    await Promise.all(all.map(db => db.close()));
});
