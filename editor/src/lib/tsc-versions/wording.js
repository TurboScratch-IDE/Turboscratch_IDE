/* eslint-disable valid-jsdoc */
/**
 * Short, simple sentences about versions: why they were saved, and when.
 *
 * Copyright (C) 2026 TurboScratch IDE contributors. GPL-3.0.
 */

import {versionName} from './numbering';

/**
 * Why a version exists. A higher number wins when the same version gets a
 * second reason (it was saved automatically, and then the person saved too).
 */
const REASON_RANK = {
    automatic: 0,
    before: 0,
    saved: 1,
    posted: 2,
    made: 3
};

const REASONS = {
    automatic: 'Saved automatically',
    before: 'Saved automatically',
    saved: 'You saved the project',
    posted: 'You posted the project',
    made: 'You saved this version'
};

/** What was about to happen when the version was saved. */
const describeBefore = before => {
    if (!before) return null;
    const costume = before.stage ? 'backdrop' : 'costume';
    switch (before.action) {
    case 'delete-sprite':
        return `Right before sprite ${before.name} was deleted`;
    case 'delete-costume':
        return `Right before ${costume} ${before.name}${before.stage ? '' : ` of ${before.sprite}`} was deleted`;
    case 'delete-sound':
        return `Right before sound ${before.name} of ${before.sprite} was deleted`;
    case 'delete-blocks':
        return `Right before blocks in ${before.sprite} were deleted`;
    case 'delete-variable':
        return `Right before ${before.list ? 'list' : 'variable'} ${before.name} was deleted`;
    case 'open-version':
        return before.otherProject ?
            `Right before a version of ${before.otherProject} was opened` :
            `Right before going back to ${versionName(before.number)}`;
    case 'open-project':
        return 'Right before another project was opened';
    case 'load-room':
        return 'Right before the room\'s project was loaded';
    default:
        return null;
    }
};

/** @returns {string[]} one or two short lines */
const describeReason = version => {
    const before = describeBefore(version.before);
    // Versions from before the version saver only know automatic or not.
    const reason = REASONS[version.reason] || (version.type === 0 ? REASONS.automatic : REASONS.made);
    if (!before) return [reason];
    return REASON_RANK[version.reason] > 0 ? [reason, before] : [before];
};

/**
 * What to change on an existing version when it's saved again for another
 * reason but the project is still exactly the same.
 * @returns {object|null} changed fields, or null if there's nothing to change
 */
const mergeReason = (version, {reason, before, note}) => {
    const changes = {};
    if (REASON_RANK[reason] > (REASON_RANK[version.reason] || 0)) changes.reason = reason;
    // "Right before sprite Cat was deleted" helps to find a version back, so just
    // going from this version to another one doesn't replace that.
    if (before && (!version.before || before.action.startsWith('delete'))) changes.before = before;
    if (note && note !== version.note) {
        changes.note = version.note ? `${version.note} · ${note}` : note;
    }
    return Object.keys(changes).length > 0 ? changes : null;
};

const isSameDay = (a, b) => a.toDateString() === b.toDateString();

/**
 * @param {number} created when, in seconds
 * @param {number} now current time in seconds
 * @returns {{ago: string, exact: string}} like "5 minutes ago" and "today at 14:32"
 */
const describeTime = (created, now) => {
    const date = new Date(created * 1000);
    const today = new Date(now * 1000);
    const yesterday = new Date(now * 1000);
    yesterday.setDate(yesterday.getDate() - 1);

    const clock = `${date.getHours()}:${`0${date.getMinutes()}`.slice(-2)}`;
    let exact;
    if (isSameDay(date, today)) {
        exact = `today at ${clock}`;
    } else if (isSameDay(date, yesterday)) {
        exact = `yesterday at ${clock}`;
    } else {
        const month = [
            'January', 'February', 'March', 'April', 'May', 'June', 'July',
            'August', 'September', 'October', 'November', 'December'
        ][date.getMonth()];
        const year = date.getFullYear() === today.getFullYear() ? '' : ` ${date.getFullYear()}`;
        exact = `${date.getDate()} ${month}${year} at ${clock}`;
    }

    const minutes = Math.floor((now - created) / 60);
    const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'} ago`;
    let ago;
    if (minutes < 1) ago = 'just now';
    else if (minutes < 60) ago = count(minutes, 'minute');
    else if (minutes < 60 * 24) ago = count(Math.floor(minutes / 60), 'hour');
    else ago = count(Math.floor(minutes / 60 / 24), 'day');
    return {ago, exact};
};

export {
    describeReason,
    describeTime,
    mergeReason
};
