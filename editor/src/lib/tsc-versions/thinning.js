/* eslint-disable valid-jsdoc */
/**
 * Decides which old versions to throw away, so they don't fill up the disk.
 *
 *  - Versions the person made, posted, or put a note on: always kept.
 *  - Versions from saving the project to a file: all kept for 30 days, then the
 *    last one of each day. (Someone who presses Ctrl+S all day makes hundreds.)
 *  - Automatic versions get thinner with age, see TIERS. One saved right before
 *    something was deleted is preferred over a normal automatic one.
 *  - The newest automatic version of every project is always kept.
 *  - Restore points copied from the old editor follow its rule: just the newest ones.
 *    That editor already thinned them out, and people expect to see them all.
 *
 * Copyright (C) 2026 TurboScratch IDE contributors. GPL-3.0.
 */

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Automatic versions older than olderThan seconds: keep one per `every` seconds. */
const TIERS = [
    {olderThan: 365 * DAY, every: 30 * DAY},
    {olderThan: 30 * DAY, every: 7 * DAY},
    {olderThan: 7 * DAY, every: DAY},
    {olderThan: DAY, every: HOUR},
    {olderThan: HOUR, every: 10 * MINUTE}
];
const KEEP_ALL_SAVES_FOR = 30 * DAY;

/** Most automatic versions of one project. */
const MAX_AUTOMATIC = 100;
/** Most copied automatic restore points of one project. The old editor itself keeps 12. */
const MAX_COPIED = 24;
/** Most space for all versions of all projects together, unless the disk is small. */
const MAX_BYTES = 500 * 1000 * 1000;

/** Below this, something else fills the disk and deleting versions doesn't help. */
const WORTH_CLEANING_BYTES = 50 * 1000 * 1000;
/** Free at least this much at once, or the next version has the same problem. */
const MIN_ROOM_BYTES = 10 * 1000 * 1000;

/**
 * The disk is full. How small should the versions become to make room for a new one?
 * @param {number} total bytes used by all versions
 * @param {number} needed bytes the new version needs
 * @returns {number|null} new maxBytes, or null when no old versions should be deleted
 */
const getRoomLimit = (total, needed) => {
    if (total < WORTH_CLEANING_BYTES) return null;
    return Math.max(0, total - Math.max(MIN_ROOM_BYTES, needed * 2));
};

/** See TYPE_AUTOMATIC and TYPE_MANUAL in tw-restore-point-api.js. */
const isAutomatic = version => version.type === 0 && !version.note;
const isSave = version => version.reason === 'saved' && !version.note;

/** How much space versions take together; pictures and sounds are only stored once. */
const measureVersions = versions => {
    const assets = new Map();
    let total = 0;
    for (const version of versions) {
        total += version.projectSize + version.thumbnailSize;
        for (const id of Object.keys(version.assets)) {
            if (!assets.has(id)) {
                assets.set(id, {size: version.assets[id], users: 0});
                total += version.assets[id];
            }
            assets.get(id).users++;
        }
    }
    return {
        get total () {
            return total;
        },
        remove (version) {
            total -= version.projectSize + version.thumbnailSize;
            for (const id of Object.keys(version.assets)) {
                const asset = assets.get(id);
                asset.users--;
                if (asset.users === 0) total -= asset.size;
            }
        }
    };
};

/**
 * @param {Array<object>} versions all versions of all projects
 * @param {number} now current time in seconds
 * @param {object} [options]
 * @param {number} [options.maxBytes]
 * @param {number} [options.maxAutomatic]
 * @param {Array<number>} [options.keep] IDs that must stay (like the version that's open)
 * @returns {Array<number>} IDs to delete
 */
const chooseVersionsToDelete = (versions, now, {
    maxBytes = MAX_BYTES,
    maxAutomatic = MAX_AUTOMATIC,
    keep = []
} = {}) => {
    const toDelete = new Set();
    const mustStay = new Set(keep);
    const projects = new Map();
    for (const version of versions) {
        if (!projects.has(version.project)) projects.set(version.project, []);
        projects.get(version.project).push(version);
    }

    for (const list of projects.values()) {
        list.sort((a, b) => b.number - a.number);
        const newestAutomatic = list.find(isAutomatic);
        if (newestAutomatic) mustStay.add(newestAutomatic.id);

        // Best version for each stretch of time. The list is newest first, so
        // the first one wins unless a later one was made before a deletion.
        const best = new Map();
        const choose = (key, version) => {
            const other = best.get(key);
            if (!other) {
                best.set(key, version);
            } else if (version.before && !other.before && isAutomatic(version)) {
                toDelete.add(other.id);
                best.set(key, version);
            } else {
                toDelete.add(version.id);
            }
        };
        for (const version of list) {
            const age = now - version.created;
            if (isAutomatic(version) && !version.copied) {
                const tier = TIERS.find(i => age > i.olderThan);
                if (tier) choose(`${tier.every}:${Math.floor(version.created / tier.every)}`, version);
            } else if (isSave(version) && age > KEEP_ALL_SAVES_FOR) {
                choose(`save:${Math.floor(version.created / DAY)}`, version);
            }
        }

        const automatic = list.filter(version => isAutomatic(version) && !toDelete.has(version.id));
        automatic.filter(version => !version.copied).slice(maxAutomatic)
            .concat(automatic.filter(version => version.copied).slice(MAX_COPIED))
            .forEach(version => toDelete.add(version.id));
    }
    for (const id of mustStay) toDelete.delete(id);

    // Still too much? Then the oldest automatic ones go, whatever project they're from.
    const left = versions.filter(version => !toDelete.has(version.id));
    const size = measureVersions(left);
    const oldestFirst = left
        .filter(version => isAutomatic(version) && !mustStay.has(version.id))
        .sort((a, b) => (a.created - b.created) || (a.id - b.id));
    for (const version of oldestFirst) {
        if (size.total <= maxBytes) break;
        size.remove(version);
        toDelete.add(version.id);
    }
    return Array.from(toDelete);
};

export {
    chooseVersionsToDelete,
    getRoomLimit,
    measureVersions,
    MAX_BYTES,
    MAX_COPIED
};
