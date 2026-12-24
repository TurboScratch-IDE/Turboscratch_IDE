/* eslint-disable valid-jsdoc */
/**
 * Reads the restore points of the editor from before the version saver.
 *
 * That editor can still be in use on the same website (the beta and the normal
 * editor share their storage), so its database is never changed here:
 *  - it's opened without a version number. With a higher one the browser would
 *    upgrade it, and then the old editor can't open it anymore.
 *  - if it doesn't exist, it isn't made.
 *  - everything is read in "readonly" transactions.
 *  - it's closed after reading, and right away when someone else needs it.
 *
 * Copyright (C) 2026 TurboScratch IDE contributors. GPL-3.0.
 */

const OLD_DATABASE_NAME = 'TW_RestorePoints';
const METADATA_STORE = 'meta';
const PROJECT_STORE = 'projects';
const ASSET_STORE = 'assets';
const THUMBNAIL_STORE = 'thumbnails';
const STORES = [METADATA_STORE, PROJECT_STORE, ASSET_STORE, THUMBNAIL_STORE];

const done = request => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
});

/** @returns {Promise<boolean>} false when it's certain that there is no old database */
const mayExist = async () => {
    // Not in every browser. Then openOldDatabase() finds out.
    if (typeof indexedDB.databases !== 'function') return true;
    try {
        const databases = await indexedDB.databases();
        return databases.some(({name}) => name === OLD_DATABASE_NAME);
    } catch (e) {
        return true;
    }
};

/** @returns {Promise<IDBDatabase|null>} null when it doesn't exist */
const openOldDatabase = async () => {
    if (typeof indexedDB === 'undefined' || !(await mayExist())) return null;
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(OLD_DATABASE_NAME);
        let isMissing = false;
        let gaveUp = false;
        request.onupgradeneeded = () => {
            // Only happens when it doesn't exist. Stopping here means it's not made.
            isMissing = true;
            request.transaction.abort();
        };
        request.onblocked = () => {
            gaveUp = true;
            reject(new Error('The old restore points are in use'));
        };
        request.onerror = event => {
            event.preventDefault();
            if (isMissing) resolve(null);
            else reject(request.error);
        };
        request.onsuccess = () => {
            const db = request.result;
            db.onversionchange = () => db.close();
            if (gaveUp || !STORES.every(name => db.objectStoreNames.contains(name))) {
                db.close();
                resolve(null);
                return;
            }
            resolve(db);
        };
    });
};

/**
 * Makes sure a restore point is never copied twice. The time is in there too,
 * because the ids start at 1 again if the old database is ever made anew.
 */
const oldVersionKey = (id, metadata) => `${id}:${metadata && metadata.created}`;

/** @returns {Promise<Array<{id: number, key: string, metadata: object}>>} oldest first */
const listOldVersions = async db => {
    const store = db.transaction([METADATA_STORE], 'readonly').objectStore(METADATA_STORE);
    const [ids, values] = await Promise.all([done(store.getAllKeys()), done(store.getAll())]);
    return ids.map((id, index) => ({id, key: oldVersionKey(id, values[index]), metadata: values[index]}));
};

/**
 * @param {IDBDatabase} db the old database
 * @param {number} id a restore point
 * @param {string[]} assetIds which of its costumes and sounds to read
 * @returns {Promise<{projectJSON: Uint8Array, thumbnail: object|null, assets: Record<string, Uint8Array>}|null>}
 *     null when it's gone: the old editor cleans up its restore points too
 */
const readOldVersion = async (db, id, assetIds) => {
    // One transaction, so it can't be deleted halfway.
    const transaction = db.transaction([PROJECT_STORE, ASSET_STORE, THUMBNAIL_STORE], 'readonly');
    const [projectJSON, thumbnail, ...data] = await Promise.all([
        done(transaction.objectStore(PROJECT_STORE).get(id)),
        done(transaction.objectStore(THUMBNAIL_STORE).get(id)),
        ...assetIds.map(assetId => done(transaction.objectStore(ASSET_STORE).get(assetId)))
    ]);
    if (!projectJSON) return null;
    const assets = {};
    assetIds.forEach((assetId, index) => {
        if (data[index]) assets[assetId] = data[index];
    });
    return {projectJSON, thumbnail: thumbnail || null, assets};
};

/**
 * Not everything fits when the disk is nearly full. The newest ones are the
 * most useful, but they're copied oldest first, so their numbers go up with time.
 * @param {Array<{metadata: object}>} versions restore points to copy, oldest first
 * @param {Set<string>} savedAssets costumes and sounds that don't need to be copied
 * @param {number} room how many bytes may be used
 * @returns {Array<{metadata: object}>} the ones that fit, oldest first
 */
const chooseOldVersionsToCopy = (versions, savedAssets, room) => {
    const counted = new Set(savedAssets);
    let left = room;
    let first = versions.length;
    while (first > 0) {
        const {projectSize, thumbnailSize, assets} = versions[first - 1].metadata;
        const newAssets = Object.keys(assets).filter(id => !counted.has(id));
        left -= newAssets.reduce((total, id) => total + assets[id], projectSize + thumbnailSize);
        if (left < 0) break;
        newAssets.forEach(id => counted.add(id));
        first--;
    }
    return versions.slice(first);
};

export {
    openOldDatabase,
    listOldVersions,
    readOldVersion,
    chooseOldVersionsToCopy
};
