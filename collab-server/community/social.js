/**
 * Loves on projects, and reports about things that aren't OK.
 *
 * Reports go to the server's owners: the accounts named in ADMIN_NICKNAMES
 * (separated by commas). They see the list in the community dialog, and can
 * delete any project, shared code or jam.
 */

'use strict';

/** Tables (see db.js for {{ID}}, {{BIGINT}} and {{BLOB}}). */
const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS project_loves (
        project_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        created_at {{BIGINT}} NOT NULL,
        PRIMARY KEY (project_id, user_id)
    )`,
    'CREATE INDEX IF NOT EXISTS project_loves_user ON project_loves (user_id)',
    `CREATE TABLE IF NOT EXISTS reports (
        id {{ID}},
        kind TEXT NOT NULL,
        target TEXT NOT NULL,
        reporter_id INTEGER NOT NULL,
        reason TEXT NOT NULL,
        created_at {{BIGINT}} NOT NULL,
        UNIQUE (kind, target, reporter_id)
    )`
];

// What can be reported. People are named by nickname, the rest by number.
const REPORT_KINDS = ['project', 'user', 'code', 'jam'];
const MAX_REASON = 500;
// The newest loves a person gave: enough to fill in the hearts they see.
const MAX_MY_LOVES = 2000;
const MAX_REPORTS = 200;

/**
 * Adds this feature's routes.
 * @param {object} tools what api.js shares: route(), db and its helpers
 */
const register = tools => {
    const {
        route, db, HttpError, auth, cleanText, isAdmin, isUniqueViolation, limitActions, requireUser, getProjectRow
    } = tools;
    // Per person, so nobody can bury the owners in reports.
    const reportLimiter = new auth.RateLimiter(20, 60 * 60 * 1000);

    const countLoves = async projectId => {
        const row = await db.get('SELECT COUNT(*) AS count FROM project_loves WHERE project_id = ?', [projectId]);
        return Number(row.count);
    };

    // The projects you love (their numbers), to fill in the hearts.
    route('GET', /^\/api\/loves$/, async ({me}) => {
        const rows = await db.all('SELECT project_id FROM project_loves WHERE user_id = ? ORDER BY created_at DESC LIMIT ?',
            [me.id, MAX_MY_LOVES]);
        return [200, {projects: rows.map(row => row.project_id)}];
    }, {signedIn: true});

    route('POST', /^\/api\/projects\/(\d{1,9})\/love$/, async ({me, params}) => {
        limitActions(me);
        const project = await getProjectRow(Number(params[0]));
        try {
            await db.run('INSERT INTO project_loves (project_id, user_id, created_at) VALUES (?, ?, ?)',
                [project.id, me.id, Date.now()]);
        } catch (e) {
            // Loved already (two quick clicks, or on another computer).
            if (!isUniqueViolation(e)) throw e;
        }
        return [200, {loves: await countLoves(project.id)}];
    }, {signedIn: true});

    route('DELETE', /^\/api\/projects\/(\d{1,9})\/love$/, async ({me, params}) => {
        limitActions(me);
        const project = await getProjectRow(Number(params[0]));
        await db.run('DELETE FROM project_loves WHERE project_id = ? AND user_id = ?', [project.id, me.id]);
        return [200, {loves: await countLoves(project.id)}];
    }, {signedIn: true});

    tools.onProjectDelete(async (t, projectId) => {
        await t.run('DELETE FROM project_loves WHERE project_id = ?', [projectId]);
        await t.run('DELETE FROM reports WHERE kind = ? AND target = ?', ['project', String(projectId)]);
    });

    // ---- reports ----------------------------------------------------------

    /** What is reported, as text, after checking that it could exist. */
    const cleanTarget = async (kind, target) => {
        if (kind === 'user') return (await requireUser(target)).nickname;
        const id = Number(target);
        if (!Number.isSafeInteger(id) || id < 1 || id > 2147483647) throw new HttpError(400, 'Invalid request');
        if (kind === 'project') await getProjectRow(id);
        return String(id);
    };

    route('POST', /^\/api\/reports$/, async ({me, body}) => {
        if (!REPORT_KINDS.includes(body.kind)) throw new HttpError(400, 'Invalid request');
        const reason = cleanText(body.reason, MAX_REASON, 'reason', true);
        const target = await cleanTarget(body.kind, body.target);
        if (!reportLimiter.hit(`u${me.id}`)) {
            throw new HttpError(429, 'You sent a lot of reports. Try again in an hour');
        }
        // Reporting the same thing again replaces what you wrote before.
        await db.tx(async t => {
            await t.run('DELETE FROM reports WHERE kind = ? AND target = ? AND reporter_id = ?',
                [body.kind, target, me.id]);
            await t.run('INSERT INTO reports (kind, target, reporter_id, reason, created_at) VALUES (?, ?, ?, ?, ?)',
                [body.kind, target, me.id, reason, Date.now()]);
        });
        return [201, {ok: true}];
    }, {signedIn: true});

    const requireAdmin = me => {
        if (!isAdmin(me)) throw new HttpError(403, 'Only the owner of this server can see reports');
    };

    route('GET', /^\/api\/reports$/, async ({me}) => {
        requireAdmin(me);
        const rows = await db.all(`SELECT r.id, r.kind, r.target, r.reason, r.created_at, u.nickname AS reporter
            FROM reports r JOIN users u ON u.id = r.reporter_id ORDER BY r.created_at DESC LIMIT ?`, [MAX_REPORTS]);
        return [200, {
            reports: rows.map(row => ({
                id: row.id,
                kind: row.kind,
                target: row.target,
                reason: row.reason,
                reporter: row.reporter,
                createdAt: row.created_at
            }))
        }];
    }, {signedIn: true});

    // Looked at: takes it off the list.
    route('DELETE', /^\/api\/reports\/(\d{1,9})$/, async ({me, params}) => {
        requireAdmin(me);
        await db.run('DELETE FROM reports WHERE id = ?', [Number(params[0])]);
        return [200, {ok: true}];
    }, {signedIn: true});
};

module.exports = {SCHEMA, register};
