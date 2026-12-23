import {test, beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {
    forgetProjectLink,
    isNickname,
    makeProfileLink,
    makeProjectLink,
    readShareLink,
    toProjectId
} from '../src/lib/tsc-community/share-links.js';
import {inviteLinkBase, makeInviteLink, readInviteFromUrl} from '../src/lib/tsc-collab/settings.js';
import {getAccountState, prepareShareLink, setAccountState} from '../src/lib/tsc-community/store.js';

// Opened at this exact address (with its ?query and #hash), like a real page.
const openedAt = address => {
    const url = new URL(address);
    globalThis.location = {
        protocol: url.protocol,
        hostname: url.hostname,
        href: url.href,
        pathname: url.pathname,
        search: url.search,
        hash: url.hash
    };
};

// What the page address says, read the way the editor reads it at startup.
const readHere = () => readShareLink(location.search, location.hash);

// The website page the desktop app was built with (TSC_WEBSITE_URL), or none.
const builtWithWebsite = address => {
    if (address) {
        process.env.TSC_WEBSITE_URL = address;
    } else {
        delete process.env.TSC_WEBSITE_URL;
    }
};

/** Stands in for the browser's history, remembering address changes. */
let addressChanges = [];
let historyBroken = false;
globalThis.history = {
    state: null,
    replaceState: (state, title, address) => {
        if (historyBroken) throw new Error('not allowed here');
        addressChanges.push(address);
    }
};

const WEBSITE = 'https://editor.example.test/Turboscratch_IDE/editor.html';
const WEBSITE_EDITOR = 'https://turboscratch-ide.github.io/Turboscratch_IDE/editor.html';
const DESKTOP_APP_PAGE = 'tsc-app://editor/editor.html?fps=60#123';

beforeEach(() => {
    builtWithWebsite(null);
    addressChanges = [];
    historyBroken = false;
    openedAt(`${WEBSITE}?fps=60`);
    setAccountState({view: 'explore', profile: null, sharedProjectId: null, linkProblem: null});
});

test('links open this page on the website, without its settings, invite or project', () => {
    openedAt(`${WEBSITE}?fps=60&turbo&room=happy-cats-123&collab_server=wss%3A%2F%2Fx.test#123`);
    assert.equal(makeProfileLink('Ann_1'), `${WEBSITE}?tsc_user=Ann_1`);
    assert.equal(makeProjectLink(42), `${WEBSITE}?tsc_project=42`);
    assert.equal(makeProjectLink('42'), `${WEBSITE}?tsc_project=42`);
    // Already on a share link: the new link has only its own.
    openedAt(`${WEBSITE}?tsc_project=7&tsc_user=Bob`);
    assert.equal(makeProfileLink('Ann_1'), `${WEBSITE}?tsc_user=Ann_1`);
});

test('an editor on your own computer links to itself', () => {
    openedAt('http://192.168.1.20:8601/editor.html?tsc_project=3');
    assert.equal(makeProjectLink(7), 'http://192.168.1.20:8601/editor.html?tsc_project=7');
    openedAt('http://localhost:8601/');
    assert.equal(makeProfileLink('Ann_1'), 'http://localhost:8601/?tsc_user=Ann_1');
});

test('links made in the desktop app open the website, like invite links', () => {
    openedAt(DESKTOP_APP_PAGE);
    assert.equal(makeProjectLink(42), `${WEBSITE_EDITOR}?tsc_project=42`);
    assert.equal(makeProfileLink('Ann_1'), `${WEBSITE_EDITOR}?tsc_user=Ann_1`);
    // Built with another website: that one, without anything after its page.
    builtWithWebsite('https://my-site.example.test/tsc/editor.html?lang=fr#5');
    assert.equal(makeProjectLink(42), 'https://my-site.example.test/tsc/editor.html?tsc_project=42');
    // Never the app's own address, even when the build has a broken one.
    for (const broken of ['not a web address', 'tsc-app://editor/editor.html', 'javascript:alert(1)']) {
        builtWithWebsite(broken);
        assert.equal(makeProjectLink(42), `${WEBSITE_EDITOR}?tsc_project=42`, broken);
    }
});

test('a page opened from a file links to the website, because friends can\'t open files on your computer', () => {
    openedAt('file:///Users/someone/editor/editor.html?fps=60');
    assert.equal(makeProfileLink('Ann_1'), `${WEBSITE_EDITOR}?tsc_user=Ann_1`);
});

test('invite links still work as before', () => {
    // On the website: this exact page, settings kept.
    openedAt(`${WEBSITE}?fps=60#123`);
    assert.equal(inviteLinkBase().href, `${WEBSITE}?fps=60#123`);
    assert.equal(makeInviteLink('happy-cats-123', ''), `${WEBSITE}?fps=60&room=happy-cats-123`);
    // In the desktop app: the website.
    openedAt(DESKTOP_APP_PAGE);
    assert.equal(inviteLinkBase().href, WEBSITE_EDITOR);
});

test('no link for things that aren\'t nicknames or project numbers', () => {
    for (const bad of ['ab', 'a b c', '<script>', '../api/me', 'x'.repeat(21), '', null, undefined, 42]) {
        assert.equal(makeProfileLink(bad), null, String(bad));
        assert.equal(isNickname(bad), false, String(bad));
    }
    for (const bad of [0, -1, 1.5, '12abc', '', null, undefined, '1e3', '0x10', ' 5', '1'.repeat(16), NaN, Infinity]) {
        assert.equal(makeProjectLink(bad), null, String(bad));
        assert.equal(toProjectId(bad), null, String(bad));
    }
    assert.equal(toProjectId('007'), 7);
    // The biggest number the server's database can store.
    assert.equal(toProjectId(2147483647), 2147483647);
    assert.equal(toProjectId(2147483648), null);
});

test('reading links: a profile or a project', () => {
    assert.deepEqual(readShareLink('?tsc_user=Ann_1', ''), {kind: 'user', nickname: 'Ann_1'});
    assert.deepEqual(readShareLink('?tsc_user=Ann%5F1', ''), {kind: 'user', nickname: 'Ann_1'});
    assert.deepEqual(readShareLink('?fps=60&tsc_project=42&turbo', ''), {kind: 'project', id: 42});
    // Spaces around it (a link copied with a space) don't matter.
    assert.deepEqual(readShareLink('?tsc_project=%2042%20', ''), {kind: 'project', id: 42});
    assert.deepEqual(readShareLink('?tsc_user=+Ann_1+', ''), {kind: 'user', nickname: 'Ann_1'});
    // A hash without a project number doesn't stop it.
    assert.deepEqual(readShareLink('?tsc_project=42', '#editor'), {kind: 'project', id: 42});
    // Both: the project wins.
    assert.deepEqual(readShareLink('?tsc_user=Ann_1&tsc_project=42', ''), {kind: 'project', id: 42});
});

test('broken links are noticed, never used', () => {
    for (const value of ['abc', '', '0', '-5', '1.5', '1e3', '0x10', '2147483648', '99999999999999999', '5;DROP', '5/../6']) {
        assert.deepEqual(readShareLink(`?tsc_project=${encodeURIComponent(value)}`, ''), {
            kind: 'project', broken: true
        }, value);
    }
    for (const value of ['', 'ab', '<img src=x>', '../../api/me', 'a b', 'x'.repeat(21), 'Ann_1?x=1']) {
        assert.deepEqual(readShareLink(`?tsc_user=${encodeURIComponent(value)}`, ''), {
            kind: 'user', broken: true
        }, value);
    }
    assert.deepEqual(readShareLink('?tsc_user', ''), {kind: 'user', broken: true});
});

test('nothing to do without a share link', () => {
    for (const search of ['', '?', '?fps=60', '?project_url=https://x.test/a.sb3', '?TSC_USER=Ann_1', '?user=Ann_1']) {
        assert.equal(readShareLink(search, ''), null, search);
    }
    assert.equal(readShareLink(undefined, undefined), null);
});

test('collaboration invites win over share links', () => {
    for (const search of ['?room=happy-cats-123&tsc_project=5', '?tsc_user=Ann_1&room=happy-cats-123']) {
        openedAt(`${WEBSITE}${search}`);
        assert.ok(readInviteFromUrl(), search);
        assert.equal(readHere(), null, search);
    }
    // An empty ?room= is no invite (the Collaborate dialog doesn't open), so the link works.
    openedAt(`${WEBSITE}?room=&tsc_user=Ann_1`);
    assert.equal(readInviteFromUrl(), null);
    assert.deepEqual(readHere(), {kind: 'user', nickname: 'Ann_1'});
});

test('a project TurboWarp loads from the address wins over ?tsc_project=', () => {
    assert.equal(readShareLink('?tsc_project=5', '#123'), null);
    assert.equal(readShareLink('?tsc_project=5', '#123?token=abc'), null);
    assert.equal(readShareLink('?project_url=https://x.test/a.sb3&tsc_project=5', ''), null);
    // A profile doesn't touch the project, so it still opens.
    assert.deepEqual(readShareLink('?tsc_project=5&tsc_user=Ann_1', '#123'), {kind: 'user', nickname: 'Ann_1'});
});

test('a link made anywhere reads back the same on the page it opens', () => {
    for (const page of [`${WEBSITE}?fps=60#99`, 'http://localhost:8601/editor.html', DESKTOP_APP_PAGE]) {
        openedAt(page);
        const profileLink = makeProfileLink('Ann_1');
        const projectLink = makeProjectLink(42);
        openedAt(profileLink);
        assert.deepEqual(readHere(), {kind: 'user', nickname: 'Ann_1'}, page);
        openedAt(projectLink);
        assert.deepEqual(readHere(), {kind: 'project', id: 42}, page);
    }
});

test('once the project is open, only ?tsc_project= leaves the address', () => {
    openedAt(`${WEBSITE}?turbo&tsc_project=5&fps=60#x`);
    forgetProjectLink();
    assert.deepEqual(addressChanges, ['/Turboscratch_IDE/editor.html?turbo&fps=60#x']);

    addressChanges = [];
    openedAt(`${WEBSITE}?tsc_project=5`);
    forgetProjectLink();
    assert.deepEqual(addressChanges, ['/Turboscratch_IDE/editor.html']);

    // Nothing to take out: the address isn't touched.
    addressChanges = [];
    openedAt(`${WEBSITE}?tsc_user=Ann_1`);
    forgetProjectLink();
    assert.deepEqual(addressChanges, []);

    // Not allowed to change the address: nothing breaks.
    historyBroken = true;
    openedAt(`${WEBSITE}?tsc_project=5`);
    forgetProjectLink();
});

test('at startup, a share link gets the Community dialog ready', () => {
    openedAt(`${WEBSITE}?fps=60`);
    assert.equal(prepareShareLink(), false);

    openedAt(`${WEBSITE}?tsc_user=Ann_1`);
    setAccountState({view: 'post'});
    assert.equal(prepareShareLink(), true);
    assert.equal(getAccountState().view, 'explore');
    assert.equal(getAccountState().profile, 'Ann_1');
    assert.equal(getAccountState().sharedProjectId, null);

    setAccountState({profile: null});
    openedAt(`${WEBSITE}?tsc_project=42`);
    assert.equal(prepareShareLink(), true);
    assert.equal(getAccountState().sharedProjectId, 42);
    assert.equal(getAccountState().profile, null);

    // A broken link opens the dialog with a friendly message, and nothing else.
    setAccountState({sharedProjectId: null});
    openedAt(`${WEBSITE}?tsc_project=oops`);
    assert.equal(prepareShareLink(), true);
    assert.match(getAccountState().linkProblem, /project link doesn't work/);
    assert.equal(getAccountState().sharedProjectId, null);

    setAccountState({linkProblem: null});
    openedAt(`${WEBSITE}?tsc_user=%3Cb%3E`);
    assert.equal(prepareShareLink(), true);
    assert.match(getAccountState().linkProblem, /profile link doesn't work/);
    assert.equal(getAccountState().profile, null);

    // An invite: the Collaborate dialog opens instead.
    setAccountState({linkProblem: null});
    openedAt(`${WEBSITE}?room=happy-cats-123&tsc_project=42`);
    assert.equal(prepareShareLink(), false);
    assert.equal(getAccountState().sharedProjectId, null);
});
