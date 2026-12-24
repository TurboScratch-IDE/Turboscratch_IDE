/* eslint-disable valid-jsdoc */
/**
 * Version numbers, and which saved versions belong to the same project.
 *
 * Versions used to be grouped by the project's title. That mixes up different
 * projects (everyone's new project is called "Project") and loses the list
 * when someone renames theirs. So every project now has its own random key,
 * kept with its versions. A saved file doesn't contain that key: when a file
 * is opened, we look for a saved version with the same content instead.
 *
 * Copyright (C) 2026 TurboScratch IDE contributors. GPL-3.0.
 */

/** People see 1.1, 1.2 ... 1.12; we only store the last part. */
const versionName = number => `1.${number}`;

/** The old editor only knows titles, so its restore points are grouped by title. */
const oldProjectKey = title => `title:${title}`;

/**
 * "What changed" compares a version with the one it was made from. That's
 * usually the one right before it, but after going back to 1.12 the next
 * version (say 1.17) was made from 1.12. If the version it was made from is
 * gone, the closest older one that still exists is used.
 * @param {{number: number, after: ?number}} version the version to explain
 * @param {Array<{number: number}>} versions all versions of the project, in any order
 * @returns {object|null} one of versions, or null for the first one
 */
const comparedWith = (version, versions) => {
    const newest = typeof version.after === 'number' ? version.after : version.number - 1;
    let best = null;
    for (const other of versions) {
        if (other.number > newest || other.number >= version.number) continue;
        if (!best || other.number > best.number) best = other;
    }
    return best;
};

const newestFirst = (a, b) => (b.created - a.created) || (b.number - a.number);

/**
 * Two projects with the same title are only the same project if they also
 * look alike: at least half of the pictures and sounds must be the same.
 */
const sharesAssets = (assetIds, version) => {
    if (assetIds.length === 0) return false;
    const shared = assetIds.filter(id => Object.prototype.hasOwnProperty.call(version.assets, id));
    return shared.length * 2 >= assetIds.length;
};

/**
 * Finds the project that a just-opened file (or room) belongs to.
 * @param {object} opened
 * @param {string} opened.hash hash of everything in the project
 * @param {string} opened.shape hash without things that change while a project runs
 * @param {string[]} opened.assetIds file names of its costumes and sounds
 * @param {?string} opened.title the title, or null when it says nothing (like "Project")
 * @param {?string} opened.room collaboration room it came from
 * @param {Array<object>} versions saved versions of all projects
 * @param {Array<{key: string, room: ?string}>} projects
 * @returns {{version: object, exact: boolean}|null} the version it continues from;
 *     exact means the opened project is the same as that version
 */
const findMatchingProject = (opened, versions, projects) => {
    const sorted = versions.slice().sort(newestFirst);
    const same = list => {
        const exact = list.find(version => version.hash && version.hash === opened.hash);
        if (exact) return {version: exact, exact: true};
        const alike = list.find(version => version.shape && version.shape === opened.shape);
        return alike ? {version: alike, exact: false} : null;
    };

    // The same room is the same project, however much friends changed it since.
    if (opened.room) {
        const keys = new Set(projects.filter(i => i.room === opened.room).map(i => i.key));
        const inRoom = sorted.filter(version => keys.has(version.project));
        if (inRoom.length > 0) return same(inRoom) || {version: inRoom[0], exact: false};
    }

    const match = same(sorted);
    if (match) return match;

    // Changed somewhere else (at school, say) and brought back under the same name.
    if (opened.title) {
        const seen = new Set();
        for (const version of sorted) {
            // Only the newest version of each project counts.
            if (seen.has(version.project)) continue;
            seen.add(version.project);
            if (version.title === opened.title && sharesAssets(opened.assetIds, version)) {
                return {version, exact: false};
            }
        }
    }
    return null;
};

export {
    versionName,
    oldProjectKey,
    comparedWith,
    findMatchingProject
};
