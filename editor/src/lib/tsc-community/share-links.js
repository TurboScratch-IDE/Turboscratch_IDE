/* eslint-disable valid-jsdoc */
/**
 * Share links for the community: someone's profile (?tsc_user=nickname) and
 * a posted project (?tsc_project=123).
 *
 * The names start with "tsc_" so they never clash with TurboWarp's own
 * settings in the address (project_url, project_title, fps, turbo,
 * username, token, ...) or with collaboration invites (room, collab_server).
 */

import {websiteEditorUrl} from '../tsc-collab/settings';
import {searchParamsToString} from '../tw-navigation-utils';

const USER_PARAM = 'tsc_user';
const PROJECT_PARAM = 'tsc_project';

// The same rule the server uses for nicknames.
const NICKNAME_RE = /^[A-Za-z0-9_-]{3,20}$/;
// Posted projects are numbered from 1, up to the biggest number the server's
// database can store (a bigger one would be an error there, not "not found").
const PROJECT_ID_RE = /^[0-9]{1,10}$/;
const MAX_PROJECT_ID = 2147483647;

const isNickname = text => typeof text === 'string' && NICKNAME_RE.test(text);

/** The project number in `value` (text or a number), or null if it isn't one. */
const toProjectId = value => {
    const text = typeof value === 'number' ? String(value) : value;
    if (typeof text !== 'string' || !PROJECT_ID_RE.test(text)) return null;
    const id = Number(text);
    return id >= 1 && id <= MAX_PROJECT_ID ? id : null;
};

/**
 * The page share links open, without its ?settings and #project.
 * Like invite links (inviteLinkBase in tsc-collab/settings.js): this page on
 * the website (or an editor on your own computer), but the website's editor
 * from the desktop app, because friends can't open its tsc-app:// address.
 * A page that isn't on the web at all (opened from a file) can't be opened
 * by friends either, so it uses the website too.
 */
const shareLinkBase = () => {
    const onTheWeb = location.protocol === 'http:' || location.protocol === 'https:';
    const url = onTheWeb ? new URL(location.href) : websiteEditorUrl();
    url.search = '';
    url.hash = '';
    return url;
};

/** A link to someone's profile, or null if `nickname` isn't one. */
const makeProfileLink = nickname => {
    if (!isNickname(nickname)) return null;
    const url = shareLinkBase();
    url.searchParams.set(USER_PARAM, nickname);
    return url.toString();
};

/** A link that opens a posted project, or null if `id` isn't a project number. */
const makeProjectLink = id => {
    const projectId = toProjectId(id);
    if (!projectId) return null;
    const url = shareLinkBase();
    url.searchParams.set(PROJECT_PARAM, String(projectId));
    return url.toString();
};

/**
 * What a page address (its ?search and #hash) asks for:
 *  - null: nothing for the community;
 *  - {kind: 'project', id} or {kind: 'user', nickname};
 *  - {kind: 'project' | 'user', broken: true}: the link was cut off or
 *    changed, so it can't be used.
 *
 * It never fights other things in the address:
 *  - a collaboration invite (?room=) wins: joining a room replaces the
 *    project anyway, so the share link is ignored;
 *  - when TurboWarp itself loads a project from the address (#123 or
 *    ?project_url=), that one wins over ?tsc_project=.
 * When both ?tsc_project= and ?tsc_user= are there, the project wins.
 */
const readShareLink = (search, hash) => {
    let params;
    try {
        params = new URLSearchParams(search || '');
    } catch (e) {
        return null;
    }
    // Same check as readInviteFromUrl in tsc-collab/settings.js.
    if (params.get('room')) return null;
    // Same check TurboWarp uses to find a project number in the hash.
    const turboWarpLoadsAProject = params.has('project_url') || /#(\d+)/.test(hash || '');
    if (params.has(PROJECT_PARAM) && !turboWarpLoadsAProject) {
        const id = toProjectId(params.get(PROJECT_PARAM).trim());
        return id ? {kind: 'project', id} : {kind: 'project', broken: true};
    }
    if (params.has(USER_PARAM)) {
        const nickname = params.get(USER_PARAM).trim();
        return isNickname(nickname) ? {kind: 'user', nickname} : {kind: 'user', broken: true};
    }
    return null;
};

/**
 * Takes ?tsc_project= out of the address once the project is open, so
 * reloading the page doesn't replace someone's changes with the posted
 * project again. Everything else in the address stays as it was.
 */
const forgetProjectLink = () => {
    try {
        const params = new URLSearchParams(location.search);
        if (!params.has(PROJECT_PARAM)) return;
        params.delete(PROJECT_PARAM);
        history.replaceState(history.state, '', `${location.pathname}${searchParamsToString(params)}${location.hash}`);
    } catch (e) {
        // Not allowed to change the address here: nothing else depends on it.
    }
};

export {
    USER_PARAM,
    PROJECT_PARAM,
    isNickname,
    toProjectId,
    shareLinkBase,
    makeProfileLink,
    makeProjectLink,
    readShareLink,
    forgetProjectLink
};
