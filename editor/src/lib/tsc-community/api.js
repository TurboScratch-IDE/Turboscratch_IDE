/* eslint-disable valid-jsdoc */
/**
 * Talks to the TurboScratch server's community API (accounts, posted
 * projects, friends, studios). It's the same server used for collaboration:
 * ws://host:8090 for rooms means http://host:8090 for the API.
 */

import {arrayBufferToBase64} from '../tw-base64-utils';
import {isDesktopApp} from '../tsc-collab/settings';

const TOKEN_KEY = 'tsc:account-token';

const safeGet = key => {
    try {
        return localStorage.getItem(key);
    } catch (e) {
        return null;
    }
};

const safeSet = (key, value) => {
    try {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
    } catch (e) {
        // ignore
    }
};

const getToken = () => safeGet(TOKEN_KEY);
const setToken = token => safeSet(TOKEN_KEY, token);

/**
 * The account server's web address, or null if this editor has none.
 *
 * For safety this never comes from an invite link or a server someone typed
 * for collaboration (that would let a crafted link collect passwords and
 * sign-ins). It's either the server built into this website (or desktop
 * app), or, for the editor started on your own computer, the server running
 * next to it.
 */
const getApiBase = () => {
    let base = null;
    if (process.env.TSC_COLLAB_SERVER) {
        base = process.env.TSC_COLLAB_SERVER.replace(/^ws(s?):\/\//i, 'http$1://').replace(/\/+$/, '');
    } else if (location.protocol === 'http:' && location.hostname) {
        base = `http://${location.hostname}:8090`;
    }
    // Never send passwords or sign-ins unencrypted from a secure page: the
    // https website, or the desktop app, which is a secure page too.
    const securePage = location.protocol === 'https:' || isDesktopApp();
    if (base && securePage && !/^https:\/\//i.test(base)) return null;
    return base;
};

class ApiError extends Error {
    constructor (status, message) {
        super(message);
        this.status = status;
    }
}

// Some tunnels (like playit.gg's HTTPS tunnels) drop a share of the new connections
// browsers make. Trying again nearly always works. Rooms do the same, see
// FIRST_CONNECT_RETRY_DELAYS_MS in tsc-collab/session.js.
const RETRY_DELAYS_MS = [300, 800, 1500];
// The browser keeps using a connection that works, at least this long.
const CONNECTION_STAYS_MS = 30 * 1000;
let lastAnswer = -Infinity;
const noteAnswer = () => {
    lastAnswer = Date.now();
};

/** Only for GET: something that changes things could then happen twice. */
const getWithRetries = async (url, options) => {
    for (const delay of RETRY_DELAYS_MS) {
        try {
            return await fetch(url, options);
        } catch (e) {
            await new Promise(resolve => setTimeout(resolve, delay));
        }
    }
    return fetch(url, options);
};

const request = async (method, path, body) => {
    const base = getApiBase();
    if (!base) {
        throw new ApiError(0, 'This editor isn\'t connected to a TurboScratch server yet.');
    }
    const headers = {};
    const token = getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body) headers['Content-Type'] = 'application/json';
    const options = {method, headers};
    if (body) options.body = JSON.stringify(body);
    let res;
    try {
        if (method === 'GET') {
            res = await getWithRetries(`${base}${path}`, options);
        } else {
            // This is sent only once, so first make sure there's a connection that works.
            if (Date.now() - lastAnswer > CONNECTION_STAYS_MS) await getWithRetries(`${base}/health`);
            res = await fetch(`${base}${path}`, options);
        }
        noteAnswer();
    } catch (e) {
        throw new ApiError(0, `Couldn't reach the TurboScratch server (${base}). ` +
            'If it\'s a free server that was asleep, wait a minute and try again.');
    }
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : await res.arrayBuffer();
    if (!res.ok) {
        throw new ApiError(res.status, (data && data.error) || `The server said no (${res.status})`);
    }
    return data;
};

const enc = encodeURIComponent;

const api = {
    signup: (nickname, password) => request('POST', '/api/signup', {nickname, password}),
    login: (nickname, password) => request('POST', '/api/login', {nickname, password}),
    logout: () => request('POST', '/api/logout'),
    me: () => request('GET', '/api/me'),
    user: nickname => request('GET', `/api/users/${enc(nickname)}`),
    // Up to 20 {nickname, projectCount} whose nickname starts with `text`.
    // Servers from before this existed answer 404.
    searchUsers: text => request('GET', `/api/users?search=${enc(text)}`),

    projects: (offset = 0, sort = 'new') => request('GET', `/api/projects?offset=${offset}&sort=${sort}`),
    project: id => request('GET', `/api/projects/${id}`),
    projectFile: id => request('GET', `/api/projects/${id}/file`),
    postProject: (title, description, sb3) => request('POST', '/api/projects', {
        title,
        description,
        data: arrayBufferToBase64(sb3)
    }),
    updateProject: (id, title, description, sb3) => {
        const body = {title, description};
        if (sb3) body.data = arrayBufferToBase64(sb3);
        return request('PUT', `/api/projects/${id}`, body);
    },
    deleteProject: id => request('DELETE', `/api/projects/${id}`),

    loves: () => request('GET', '/api/loves'),
    love: id => request('POST', `/api/projects/${id}/love`),
    unlove: id => request('DELETE', `/api/projects/${id}/love`),
    report: (kind, target, reason) => request('POST', '/api/reports', {kind, target, reason}),
    reports: () => request('GET', '/api/reports'),
    finishReport: id => request('DELETE', `/api/reports/${id}`),

    friends: () => request('GET', '/api/friends'),
    addFriend: nickname => request('POST', '/api/friends/requests', {nickname}),
    acceptFriend: requestId => request('POST', `/api/friends/requests/${requestId}/accept`),
    declineFriend: requestId => request('POST', `/api/friends/requests/${requestId}/decline`),
    removeFriend: nickname => request('DELETE', `/api/friends/${enc(nickname)}`),

    studios: () => request('GET', '/api/studios'),
    studio: id => request('GET', `/api/studios/${id}`),
    createStudio: (title, description) => request('POST', '/api/studios', {title, description}),
    deleteStudio: id => request('DELETE', `/api/studios/${id}`),
    inviteToStudio: (id, nickname) => request('POST', `/api/studios/${id}/invites`, {nickname}),
    acceptStudioInvite: inviteId => request('POST', `/api/studios/invites/${inviteId}/accept`),
    declineStudioInvite: inviteId => request('POST', `/api/studios/invites/${inviteId}/decline`),
    addToStudio: (id, projectId) => request('POST', `/api/studios/${id}/projects`, {projectId}),
    removeFromStudio: (id, projectId) => request('DELETE', `/api/studios/${id}/projects/${projectId}`),
    removeStudioMember: (id, nickname) => request('DELETE', `/api/studios/${id}/members/${enc(nickname)}`),

    // Game jams. Servers from before jams existed answer 404 to jams().
    jams: () => request('GET', '/api/jams'),
    moreJams: (list, offset) => request('GET', `/api/jams?list=${enc(list)}&offset=${offset}`),
    jam: id => request('GET', `/api/jams/${id}`),
    // {title, theme, rules, prizes: [{prize, secret}], startsAt (or null: now), endsAt}
    createJam: jam => request('POST', '/api/jams', jam),
    endJam: id => request('POST', `/api/jams/${id}/end`),
    deleteJam: id => request('DELETE', `/api/jams/${id}`),
    enterJam: (id, projectId) => request('PUT', `/api/jams/${id}/entry`, {projectId}),
    leaveJam: id => request('DELETE', `/api/jams/${id}/entry`),
    // {tested, stars, comment, version: the updatedAt of the project that was played}
    reviewJamEntry: (id, entryId, review) => request('PUT', `/api/jams/${id}/entries/${entryId}/review`, review),
    publishJam: (id, winners) => request('POST', `/api/jams/${id}/results`, {winners}),
    sawJamWin: id => request('POST', `/api/jams/${id}/win-seen`),

    // The code library (see code-share.js for what `code` looks like).
    // Servers from before this existed answer 404.
    // filters: search, category, kind, author, sort ('new' or 'top'), offset
    codeItems: filters => request('GET', `/api/code?${Object.keys(filters)
        .filter(name => filters[name])
        .map(name => `${name}=${enc(filters[name])}`)
        .join('&')}`),
    codeItem: id => request('GET', `/api/code/${id}`),
    codeData: id => request('GET', `/api/code/${id}/data`),
    shareCode: item => request('POST', '/api/code', item),
    updateCode: (id, changes) => request('PUT', `/api/code/${id}`, changes),
    deleteCode: id => request('DELETE', `/api/code/${id}`),
    codeUsed: id => request('POST', `/api/code/${id}/use`)
};

export {
    api,
    ApiError,
    getApiBase,
    getToken,
    setToken
};
