/* eslint-disable valid-jsdoc */
import JSZip from '@turbowarp/jszip';
import {base64ToArrayBuffer} from './tw-base64-utils';
import {applySettings} from './tsc-collab/full-sb3';
import log from './log';
import {findMatchingProject, oldProjectKey} from './tsc-versions/numbering';
import {digestProject} from './tsc-versions/digest';
import {
    openOldDatabase, listOldVersions, readOldVersion, chooseOldVersionsToCopy
} from './tsc-versions/old-restore-points';
import {mergeReason} from './tsc-versions/wording';
import {chooseVersionsToDelete, getRoomLimit, measureVersions, MAX_BYTES} from './tsc-versions/thinning';

/**
 * Storage for the version saver ("restore points" in TurboWarp).
 *
 * TurboScratch: versions belong to a project (not just a title), have a number
 * that's never used twice in that project, and remember why they were saved.
 * When to save a version is decided in tsc-versions/recorder.js; everything
 * about keeping them in IndexedDB is here.
 *
 * They're not in TurboWarp's own database (TW_RestorePoints), because an older
 * editor on the same website can still use that one. Its restore points are
 * copied to ours, see copyOldRestorePoints().
 */

const TYPE_AUTOMATIC = 0;
const TYPE_MANUAL = 1;

/**
 * @typedef {0|1} MetadataType
 */

/**
 * @typedef Metadata
 * @property {string} title
 * @property {number} created Unix seconds
 * @property {Type} type automatic versions are deleted when they get old, manual ones aren't
 * @property {number} projectSize JSON size in bytes
 * @property {number} thumbnailSize Thumbnail size in bytes
 * @property {number} thumbnailWidth
 * @property {number} thumbnailHeight
 * @property {Record<string, number>} assets maps md5exts to size in bytes
 * @property {string} project key of the project this is a version of
 * @property {number} number 12 for version 1.12
 * @property {number|null} after number of the version this one was made from
 * @property {'automatic'|'before'|'saved'|'posted'|'made'} [reason] missing in old restore points
 * @property {boolean} [copied] true for a restore point of the old editor
 * @property {object|null} before what was about to happen, see describeReason()
 * @property {string} note written by the person
 * @property {string|null} hash see digest.js
 * @property {string|null} shape see digest.js
 * @property {object|null} settings TurboWarp settings that aren't in the project itself
 */

const DATABASE_NAME = 'TSC_Versions';
const DATABASE_VERSION = 1;
const METADATA_STORE = 'meta';
const PROJECT_STORE = 'projects';
const ASSET_STORE = 'assets';
const THUMBNAIL_STORE = 'thumbnails';
/** Per project: title and the last number used, which stays when its versions are deleted. */
const COUNTER_STORE = 'counters';
/** Per version: a small summary, to say what changed without reading whole projects. */
const OUTLINE_STORE = 'outlines';
/** Which restore points of the old editor were copied, also the ones that were deleted here since. */
const COPIED_STORE = 'copied';
/** Stores with one item per version, using the same key as the metadata. */
const VERSION_STORES = [PROJECT_STORE, THUMBNAIL_STORE, OUTLINE_STORE];
const ALL_STORES = [
    METADATA_STORE, PROJECT_STORE, ASSET_STORE, THUMBNAIL_STORE, COUNTER_STORE, OUTLINE_STORE, COPIED_STORE
];

/** Errors with a message that can be shown to the person as it is. */
class VersionError extends Error {
    constructor (code, message) {
        super(message);
        this.name = 'VersionError';
        this.code = code;
    }
}

const isFullError = error => !!error && (
    error.name === 'QuotaExceededError' ||
    // Firefox
    error.name === 'NS_ERROR_DOM_QUOTA_REACHED'
);

const friendlyError = error => (isFullError(error) ? new VersionError(
    'full',
    'There is no space left on this computer for more versions. ' +
    'Delete some old versions, and save your project to a file to be safe.'
) : error);

/**
 * @param {IDBRequest} request IDB request
 * @returns {Promise<any>} Resolves with the result of the request
 */
const done = request => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
});

/**
 * Converts a possibly unknown or corrupted object to a known-good metadata object.
 * @param {Partial<Metadata>} obj Unknown object
 * @returns {Metadata} Metadata object with ID
 */
const parseMetadata = obj => {
    // Must not throw -- always return the most salvageable object possible.
    if (!obj || typeof obj !== 'object') {
        obj = {};
    }

    obj.title = typeof obj.title === 'string' ? obj.title : '?';
    obj.created = typeof obj.created === 'number' ? obj.created : 0;
    obj.type = [TYPE_AUTOMATIC, TYPE_MANUAL].includes(obj.type) ? obj.type : TYPE_MANUAL;

    obj.thumbnailSize = typeof obj.thumbnailSize === 'number' ? obj.thumbnailSize : 0;
    obj.projectSize = typeof obj.projectSize === 'number' ? obj.projectSize : 0;

    obj.thumbnailWidth = typeof obj.thumbnailWidth === 'number' ? obj.thumbnailWidth : 480;
    obj.thumbnailHeight = typeof obj.thumbnailHeight === 'number' ? obj.thumbnailHeight : 360;

    obj.assets = (obj.assets && typeof obj.assets === 'object') ? obj.assets : {};
    for (const [asestId, size] of Object.entries(obj.assets)) {
        if (typeof size !== 'number') {
            delete obj.assets[asestId];
        }
    }

    obj.project = typeof obj.project === 'string' ? obj.project : '?';
    obj.number = typeof obj.number === 'number' ? obj.number : 0;
    obj.after = typeof obj.after === 'number' ? obj.after : null;
    obj.note = typeof obj.note === 'string' ? obj.note : '';
    obj.before = (obj.before && typeof obj.before === 'object') ? obj.before : null;
    obj.hash = typeof obj.hash === 'string' ? obj.hash : null;
    obj.shape = typeof obj.shape === 'string' ? obj.shape : null;
    obj.settings = (obj.settings && typeof obj.settings === 'object') ? obj.settings : null;

    return obj;
};

/** @returns {Metadata} what we keep of a restore point of the old editor */
const parseOldMetadata = value => {
    const {title, created, type, projectSize, thumbnailSize, thumbnailWidth, thumbnailHeight, assets} =
        parseMetadata(value);
    return {
        title, created, type, projectSize, thumbnailSize, thumbnailWidth, thumbnailHeight, assets, copied: true
    };
};

/** @type {IDBDatabase|null} */
let _cachedDB = null;

/**
 * @returns {Promise<IDBDatabase>} IDB database with all stores created.
 */
const openDB = () => {
    if (_cachedDB) {
        return Promise.resolve(_cachedDB);
    }

    if (typeof indexedDB === 'undefined') {
        return Promise.reject(new VersionError('unsupported', 'This browser can\'t save versions.'));
    }

    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);

        request.onupgradeneeded = () => {
            const db = request.result;
            for (const name of ALL_STORES) {
                if (!db.objectStoreNames.contains(name)) {
                    db.createObjectStore(name, name === METADATA_STORE ? {autoIncrement: true} : {});
                }
            }
        };

        // Another tab still has the editor from before an update open. The request
        // finishes by itself when that tab closes, and then _cachedDB gets set.
        request.onblocked = () => {
            reject(new VersionError(
                'blocked',
                'The editor is also open in another tab, and that one is older. Close or reload that tab first.'
            ));
        };

        request.onsuccess = () => {
            const db = request.result;
            _cachedDB = db;
            const forget = () => {
                if (_cachedDB === db) _cachedDB = null;
            };
            // Don't be that older tab after the next update.
            db.onversionchange = () => {
                db.close();
                forget();
            };
            // For example when the person clears their browsing data.
            db.onclose = forget;
            resolve(db);
        };

        request.onerror = () => {
            reject(new Error(`Could not open database: ${request.error}`));
        };
    });
};

/**
 * Runs work in one transaction: either all of it is stored, or nothing.
 * @param {string[]} stores names of the stores that are used
 * @param {'readonly'|'readwrite'} mode transaction mode
 * @param {function(function(string): IDBObjectStore): Promise<any>} work gets a function that
 *     returns a store by name. It may only wait for requests, not for other things.
 * @returns {Promise<any>} Resolves with the result of work, after it was really stored
 */
const transact = (stores, mode, work) => openDB().then(db => new Promise((resolve, reject) => {
    const transaction = db.transaction(stores, mode);
    let result;
    let workError = null;
    transaction.oncomplete = () => resolve(result);
    // A full disk is sometimes only noticed at the very end, and then only aborts.
    transaction.onabort = () => reject(workError || transaction.error || new Error('The transaction was aborted'));
    work(name => transaction.objectStore(name)).then(value => {
        result = value;
    })
        .catch(error => {
            workError = error;
            try {
                transaction.abort();
            } catch (e) {
                // Already aborted or finished.
                reject(error);
            }
        });
}));

/**
 * @param {IDBObjectStore} metadataStore metadata store
 * @returns {Promise<Array<Metadata & {id: number}>>} all versions of all projects, newest first
 */
const readAllMetadata = async metadataStore => {
    const [keys, values] = await Promise.all([
        done(metadataStore.getAllKeys()),
        done(metadataStore.getAll())
    ]);
    return values
        .map((value, index) => Object.assign(parseMetadata(value), {id: keys[index]}))
        .reverse();
};

/** @param {Metadata & {id: number}} version as given by readAllMetadata */
const writeMetadata = (metadataStore, version) => {
    const metadata = Object.assign({}, version);
    delete metadata.id;
    return done(metadataStore.put(metadata, version.id));
};

/**
 * Deletes everything that doesn't belong to a version anymore.
 * @param {function(string): IDBObjectStore} store store by name, from a readwrite transaction
 * @returns {Promise<void>} Resolves when unused items have been deleted
 */
const removeExtraneousData = async store => {
    const versions = await readAllMetadata(store(METADATA_STORE));
    const ids = new Set(versions.map(version => version.id));
    const assets = new Set();
    for (const version of versions) {
        for (const assetId of Object.keys(version.assets)) {
            assets.add(assetId);
        }
    }

    const deleteUnknownKeys = async (name, keysToKeep) => {
        for (const key of await done(store(name).getAllKeys())) {
            if (!keysToKeep.has(key)) {
                await done(store(name).delete(key));
            }
        }
    };
    for (const name of VERSION_STORES) {
        await deleteUnknownKeys(name, ids);
    }
    await deleteUnknownKeys(ASSET_STORE, assets);
};

/**
 * @param {number[]} ids versions to delete
 * @returns {Promise<void>} Resolves when they have been deleted
 */
const deleteRestorePoints = ids => transact(ALL_STORES, 'readwrite', async store => {
    for (const id of ids) {
        await done(store(METADATA_STORE).delete(id));
    }
    await removeExtraneousData(store);
});

/** @returns {Promise<number>} how many bytes all versions together may use */
const getSpace = async () => {
    try {
        const {quota} = await navigator.storage.estimate();
        // The browser throws away everything of this website when it goes over
        // its limit, so stay far away from it.
        return Math.min(MAX_BYTES, quota / 5);
    } catch (e) {
        return MAX_BYTES;
    }
};

/**
 * Deletes automatic versions that are too old or take too much space.
 * @param {object} [options]
 * @param {number[]} [options.keep] versions that must stay
 * @param {number} [options.needed] the disk is full: delete more than usual, to make room
 *     for a new version of this many bytes
 * @returns {Promise<number>} how many were deleted
 */
const removeExtraneousRestorePoints = async ({keep = [], needed = 0} = {}) => {
    let maxBytes = await getSpace();
    const versions = await transact([METADATA_STORE], 'readonly', store => readAllMetadata(store(METADATA_STORE)));
    if (needed) {
        const limit = getRoomLimit(measureVersions(versions).total, needed);
        if (limit === null) return 0;
        maxBytes = Math.min(maxBytes, limit);
    }
    const toDelete = chooseVersionsToDelete(versions, Date.now() / 1000, {keep, maxBytes});
    if (toDelete.length > 0) {
        await deleteRestorePoints(toDelete);
    }
    return toDelete.length;
};

/** @returns {string} a random key for a new project */
const createProjectKey = () => {
    const random = () => Math.random().toString(36)
        .slice(2, 10);
    return `project:${Date.now().toString(36)}${random()}${random()}`;
};

/**
 * Adds a version with the next number of its project.
 * @param {function(string): IDBObjectStore} store store by name, from a readwrite transaction
 * @param {string} project project key
 * @param {string|null} room collaboration room the project is in
 * @param {Metadata} metadata everything except the project and number
 * @param {object} data the rest of what storeRestorePoint gets
 * @returns {Promise<Metadata & {id: number}>} the version, with its number
 */
const addVersion = async (store, project, room, metadata, {projectJSON, assets, thumbnail, outline}) => {
    // The number is chosen in the same transaction, so two tabs with the
    // same project can never use the same one.
    const counter = (await done(store(COUNTER_STORE).get(project))) || {title: '', lastNumber: 0, room: null};
    counter.lastNumber++;
    counter.title = metadata.title;
    counter.room = room || counter.room;
    await done(store(COUNTER_STORE).put(counter, project));

    const version = parseMetadata(Object.assign({}, metadata, {project, number: counter.lastNumber}));
    const id = await done(store(METADATA_STORE).add(version));
    await done(store(PROJECT_STORE).add(projectJSON, id));
    if (outline) {
        await done(store(OUTLINE_STORE).add(outline, id));
    }
    if (thumbnail) {
        await done(store(THUMBNAIL_STORE).add({type: thumbnail.type, data: thumbnail.data}, id));
    }
    const savedAssets = new Set(await done(store(ASSET_STORE).getAllKeys()));
    for (const assetId of Object.keys(assets)) {
        if (!savedAssets.has(assetId)) {
            await done(store(ASSET_STORE).add(assets[assetId], assetId));
        }
    }
    return Object.assign(version, {id});
};

/**
 * @param {object} version what to save, see the recorder
 * @param {string|null} version.project key of the project, or null for its first version
 * @param {string|null} version.room collaboration room the project is in
 * @param {object} version.metadata title, created, reason, before, note, after, hash, shape, settings
 * @param {Uint8Array} version.projectJSON project.json
 * @param {Record<string, Uint8Array>} version.assets costumes, sounds and fonts by md5ext
 * @param {{type: string, data: ArrayBuffer, width: number, height: number}|null} version.thumbnail picture
 * @param {object} version.outline see digest.js
 * @returns {Promise<Metadata & {id: number}>} the version, with its number
 */
const storeRestorePoint = version => {
    const {projectJSON, assets, thumbnail} = version;
    const assetSizes = {};
    for (const assetId of Object.keys(assets)) {
        assetSizes[assetId] = assets[assetId].byteLength;
    }
    const metadata = Object.assign({}, version.metadata, {
        projectSize: projectJSON.byteLength,
        thumbnailSize: thumbnail ? thumbnail.data.byteLength : 0,
        thumbnailWidth: thumbnail ? thumbnail.width : 480,
        thumbnailHeight: thumbnail ? thumbnail.height : 360,
        assets: assetSizes
    });
    return transact(ALL_STORES, 'readwrite', store => addVersion(
        store, version.project || createProjectKey(), version.room, metadata, version
    ));
};

/**
 * Saves a version. When the disk is full, old automatic versions make room for it.
 * @param {object} version see storeRestorePoint
 * @returns {Promise<Metadata & {id: number}>} the version, with its number
 */
const createRestorePoint = async version => {
    try {
        return await storeRestorePoint(version);
    } catch (error) {
        if (!isFullError(error)) throw error;
        try {
            const needed = Object.values(version.assets).reduce(
                (total, asset) => total + asset.byteLength,
                version.projectJSON.byteLength
            );
            if (await removeExtraneousRestorePoints({needed})) {
                return await storeRestorePoint(version);
            }
        } catch (secondError) {
            throw friendlyError(secondError);
        }
        throw friendlyError(error);
    }
};

/**
 * Changes an existing version.
 * @param {number} id the version's ID
 * @param {function(Metadata): object|null} getChanges returns the fields to change, or null
 * @returns {Promise<(Metadata & {id: number})|null>} the version, or null if it doesn't exist anymore
 */
const updateRestorePoint = (id, getChanges) => transact([METADATA_STORE], 'readwrite', async store => {
    const metadata = await done(store(METADATA_STORE).get(id));
    if (!metadata) return null;
    const version = Object.assign(parseMetadata(metadata), {id});
    const changes = getChanges(version);
    if (changes) {
        Object.assign(version, changes);
        await writeMetadata(store(METADATA_STORE), version);
    }
    return version;
}).catch(error => {
    throw friendlyError(error);
});

/**
 * The project is saved again but nothing changed: only remember the new reason.
 * @param {number} id the version's ID
 * @param {{reason: string, before: ?object, note: ?string}} why see mergeReason()
 * @returns {Promise<(Metadata & {id: number})|null>} the version, or null if it doesn't exist anymore
 */
const addReason = (id, why) => updateRestorePoint(id, version => {
    const changes = mergeReason(version, why);
    if (changes && changes.reason) changes.type = TYPE_MANUAL;
    return changes;
});

/**
 * @param {number} id the version's ID
 * @param {string} note new note, or an empty string for none
 * @returns {Promise<Metadata|null>} the version
 */
const setNote = (id, note) => updateRestorePoint(id, () => ({note}));

/**
 * @param {number} id the restore point's ID
 * @returns {Promise<void>} Resovles when the restore point has been deleted.
 */
const deleteRestorePoint = id => deleteRestorePoints([id]);

/**
 * Deletes all versions of one project. Its last number stays, so new versions
 * don't get the number of a deleted one.
 * @param {string} project project key
 * @returns {Promise<void>} Resolves when they have been deleted
 */
const deleteAllRestorePoints = async project => {
    const versions = await transact([METADATA_STORE], 'readonly', store => readAllMetadata(store(METADATA_STORE)));
    await deleteRestorePoints(versions.filter(i => i.project === project).map(i => i.id));
};

/**
 * @param {number} id the version's ID
 * @returns {Promise<Metadata & {id: number}>} Resolves with its metadata
 */
const getRestorePoint = async id => {
    const metadata = await transact([METADATA_STORE], 'readonly', store => done(store(METADATA_STORE).get(id)));
    if (!metadata) throw new VersionError('missing', 'That version doesn\'t exist anymore.');
    return Object.assign(parseMetadata(metadata), {id});
};

/**
 * @param {number} id the version's ID
 * @returns {Promise<Uint8Array>} Resolves with binary data for project.json
 */
const getProjectJSON = async id => {
    const projectJSON = await transact([PROJECT_STORE], 'readonly', store => done(store(PROJECT_STORE).get(id)));
    if (!projectJSON) {
        throw new Error(`Restore point project ${id} does not exist`);
    }
    return projectJSON;
};

/**
 * @param {number} id the restore point's ID
 * @returns {Promise<{title: string, number: number, blob: Blob}>} Resolves with compressed project data and title.
 */
const exportRestorePoint = async id => {
    const metadata = await getRestorePoint(id);
    const projectJSON = await getProjectJSON(id);
    const assets = await transact([ASSET_STORE], 'readonly', store => Promise.all(
        Object.keys(metadata.assets).map(async md5ext => ({
            md5ext,
            data: await done(store(ASSET_STORE).get(md5ext))
        }))
    ));

    const zip = new JSZip();
    zip.file('project.json', projectJSON);
    for (const asset of assets) {
        // We'll ignore missing ones, so that a single asset missing somehow does not
        // completely break exporting the restore point.
        if (asset.data) {
            zip.file(asset.md5ext, asset.data);
        }
    }

    const blob = await zip.generateAsync({
        type: 'blob',
        compression: 'DEFLATE'
    });

    return {
        title: metadata.title,
        number: metadata.number,
        blob
    };
};

/**
 * @param {VirtualMachine} vm scratch-vm instance
 * @param {number} id the restore point's ID
 * @returns {Promise<void>} Resolves when the project has been loaded
 */
const loadRestorePoint = async (vm, id) => {
    const db = await openDB();
    const metadata = await getRestorePoint(id);
    const projectJSON = await getProjectJSON(id);

    const storage = vm.runtime.storage;

    // In-memory helper is 100, web helper is -100, we want to be in the middle somewhere
    const PRIORITY = 50;
    const storageHelper = {
        load: (assetType, assetId, dataFormat) => new Promise((resolveFetch, rejectFetch) => {
            const transaction = db.transaction([ASSET_STORE], 'readonly');
            transaction.onerror = event => {
                rejectFetch(new Error(`Loading restore point asset: ${event.target.error}`));
            };

            const md5ext = `${assetId}.${dataFormat}`;
            const assetStore = transaction.objectStore(ASSET_STORE);
            const request = assetStore.get(md5ext);
            request.onsuccess = () => {
                if (request.result) {
                    const asset = storage.createAsset(assetType, dataFormat, request.result, assetId, false);
                    resolveFetch(asset);
                } else {
                    rejectFetch(new Error(`Restore point asset ${md5ext} does not exist`));
                }
            };
        })
    };
    storage.addHelper(storageHelper, PRIORITY);

    try {
        vm.quit();
        await vm.loadProject(projectJSON);
    } finally {
        // No clean API for removing storage helpers yet
        storage._helpers = storage._helpers.filter(i => i.helper !== storageHelper);
    }
    if (metadata.settings) {
        applySettings(vm, metadata.settings);
    }
};

/**
 * @returns {Promise<{totalSize: number, restorePoints: Array, projects: Array}>} all versions
 *     (newest first), and the projects they belong to: {key, title, lastNumber, room}
 */
const getAllRestorePoints = async () => {
    const {restorePoints, projects} = await transact([METADATA_STORE, COUNTER_STORE], 'readonly', async store => {
        const [versions, keys, counters] = await Promise.all([
            readAllMetadata(store(METADATA_STORE)),
            done(store(COUNTER_STORE).getAllKeys()),
            done(store(COUNTER_STORE).getAll())
        ]);
        return {
            restorePoints: versions,
            projects: counters.map((counter, index) => Object.assign({key: keys[index]}, counter))
        };
    });
    return {
        totalSize: measureVersions(restorePoints).total,
        restorePoints,
        projects
    };
};

/**
 * Finds the project that a just-opened file belongs to.
 * @param {object} opened see findMatchingProject()
 * @returns {Promise<{version: Metadata, exact: boolean}|null>} the version it continues from
 */
const findProject = async opened => {
    const {restorePoints, projects} = await getAllRestorePoints();
    return findMatchingProject(opened, restorePoints, projects);
};

/**
 * @param {number[]} ids versions
 * @returns {Promise<Map<number, object>>} their outlines; unreadable versions are left out
 */
const getOutlines = async ids => {
    const outlines = new Map();
    const missing = [];
    await transact([OUTLINE_STORE], 'readonly', store => Promise.all(ids.map(async id => {
        const outline = await done(store(OUTLINE_STORE).get(id));
        if (outline) outlines.set(id, outline);
        else missing.push(id);
    })));

    // Restore points of the old editor don't have one yet.
    for (const id of missing) {
        try {
            const projectJSON = await getProjectJSON(id);
            const {outline} = await digestProject(JSON.parse(new TextDecoder().decode(projectJSON)));
            outlines.set(id, outline);
            await transact([OUTLINE_STORE], 'readwrite', store => done(store(OUTLINE_STORE).put(outline, id)));
        } catch (e) {
            // Then this version just doesn't say what changed.
        }
    }
    return outlines;
};

/**
 * @param {VirtualMachine} vm scratch-vm instance
 * @returns {string|null} data: URL with a picture of the stage, or null
 */
const takePicture = vm => {
    let picture = null;
    try {
        // Requesting a snapshot, not reading the canvas, because that leaves out
        // private things like the webcam. Drawing now makes it ready right away:
        // the next moment the sprite can already be deleted.
        vm.renderer.requestSnapshot(dataURL => {
            picture = dataURL;
        });
        vm.renderer.draw();
    } catch (e) {
        // A version without a picture is better than no version.
    }
    return picture;
};

const THUMBNAIL_WIDTH = 240;

/**
 * Makes a picture small, so 100 versions don't take 100 times a full screenshot.
 * @param {string|null} dataURL picture from takePicture()
 * @returns {Promise<{type: string, data: ArrayBuffer, width: number, height: number}|null>} thumbnail
 */
const shrinkPicture = async dataURL => {
    if (!dataURL) return null;
    try {
        const image = await new Promise((resolve, reject) => {
            const element = new Image();
            element.onload = () => resolve(element);
            element.onerror = () => reject(new Error('Could not read the picture'));
            element.src = dataURL;
        });
        const canvas = document.createElement('canvas');
        canvas.width = Math.min(THUMBNAIL_WIDTH, image.width);
        canvas.height = Math.max(1, Math.round(image.height * (canvas.width / image.width)));
        const context = canvas.getContext('2d');
        // JPEG has no transparency; an empty stage would turn black.
        context.fillStyle = 'white';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const small = canvas.toDataURL('image/jpeg', 0.8);
        return {
            type: 'image/jpeg',
            data: base64ToArrayBuffer(small.substring(small.indexOf(',') + 1)),
            width: canvas.width,
            height: canvas.height
        };
    } catch (e) {
        return null;
    }
};

/**
 * @param {number} id restore point's ID
 * @returns {Promise<string>} The URL to load
 */
const getThumbnail = async id => {
    const thumbnail = await transact([THUMBNAIL_STORE], 'readonly', store => done(store(THUMBNAIL_STORE).get(id)));
    if (!thumbnail) {
        throw new Error('No thumbnail found');
    }
    const blob = new Blob([thumbnail.data], {
        type: thumbnail.type
    });
    return URL.createObjectURL(blob);
};

/**
 * How much space copied restore points may use. Half of what's free stays free,
 * because saving new versions is more important.
 * @param {Array<Metadata>} versions the versions we have
 * @returns {Promise<number>} bytes
 */
const getSpaceForOldVersions = async versions => {
    const space = (await getSpace()) - measureVersions(versions).total;
    try {
        const {quota, usage} = await navigator.storage.estimate();
        return Math.min(space, (quota - usage) / 2);
    } catch (e) {
        return space;
    }
};

/**
 * Copies one restore point of the old editor. It's stored together with a mark
 * that says it was copied. So when the tab closes halfway it isn't there at all,
 * and it's never copied twice: not by another tab, and not after it was deleted here.
 * @param {IDBDatabase} oldDB the old database
 * @param {{id: number, key: string, metadata: Metadata}} old the restore point
 * @returns {Promise<boolean>} whether it was copied now
 */
const copyOldVersion = async (oldDB, old) => {
    const assetIds = Object.keys(old.metadata.assets);
    // Usually once. Again if a costume that we already had was cleaned up in the meantime.
    for (let i = 0; i < 3; i++) {
        const weHave = new Set(await transact([ASSET_STORE], 'readonly', store => (
            done(store(ASSET_STORE).getAllKeys())
        )));
        const missing = assetIds.filter(assetId => !weHave.has(assetId));
        const data = await readOldVersion(oldDB, old.id, missing);
        if (!data) return false;

        const result = await transact(ALL_STORES, 'readwrite', async store => {
            if (await done(store(COPIED_STORE).get(old.key))) return 'already copied';
            const savedAssets = new Set(await done(store(ASSET_STORE).getAllKeys()));
            // The ones in missing were read, or the old editor doesn't have them either.
            if (assetIds.some(assetId => !savedAssets.has(assetId) && !missing.includes(assetId))) return 'again';
            await addVersion(store, oldProjectKey(old.metadata.title), null, old.metadata, data);
            await done(store(COPIED_STORE).add(true, old.key));
            return 'copied';
        });
        if (result !== 'again') return result === 'copied';
    }
    return false;
};

const copyAllOldVersions = async () => {
    const result = {copied: 0, left: 0};
    let oldDB = null;
    try {
        oldDB = await openOldDatabase();
        if (!oldDB) return result;
        const {versions, copied, assets} = await transact(
            [METADATA_STORE, COPIED_STORE, ASSET_STORE], 'readonly', async store => ({
                versions: await readAllMetadata(store(METADATA_STORE)),
                copied: new Set(await done(store(COPIED_STORE).getAllKeys())),
                assets: new Set(await done(store(ASSET_STORE).getAllKeys()))
            })
        );
        const waiting = (await listOldVersions(oldDB))
            .filter(old => !copied.has(old.key))
            .map(old => Object.assign(old, {metadata: parseOldMetadata(old.metadata)}));
        if (waiting.length === 0) return result;

        const chosen = chooseOldVersionsToCopy(waiting, assets, await getSpaceForOldVersions(versions));
        result.left = waiting.length;
        for (const old of chosen) {
            if (await copyOldVersion(oldDB, old)) result.copied++;
            result.left--;
        }
    } catch (error) {
        // The version saver works fine without them, and they're still in the old
        // database. The next time the rest is tried again.
        log.warn('[versions] could not copy all old restore points', error);
    } finally {
        if (oldDB) oldDB.close();
    }
    return result;
};

let copying = null;

/**
 * Copies restore points that the old editor made and that we don't have yet. The old
 * editor keeps its own ones; see old-restore-points.js. Never rejects.
 * @returns {Promise<{copied: number, left: number}>} how many were copied, and how many
 *     couldn't be (because there's no room, for example)
 */
const copyOldRestorePoints = () => {
    if (!copying) {
        copying = copyAllOldVersions().then(result => {
            copying = null;
            return result;
        });
    }
    return copying;
};

const deleteLegacyRestorePoint = () => {
    const LEGACY_DATABASE_NAME = 'TW_AutoSave';
    try {
        if (typeof indexedDB !== 'undefined') {
            const _request = indexedDB.deleteDatabase(LEGACY_DATABASE_NAME);
            // don't really care what happens to the request at this point
        }
    } catch (e) {
        // ignore
    }
};

const DEFAULT_INTERVAL = 1000 * 60 * 5;
const INTERVAL_STORAGE_KEY = 'tw:restore-point-interval';

const readInterval = () => {
    try {
        const stored = localStorage.getItem(INTERVAL_STORAGE_KEY);
        if (stored) {
            const number = +stored;
            if (Number.isFinite(number)) {
                return number;
            }
        }

        // TODO: this is temporary, remove it after enough has passed for people that care to have migrated
        const addonSettings = localStorage.getItem('tw:addons');
        if (addonSettings) {
            const parsedAddonSettings = JSON.parse(addonSettings);
            const addonObject = parsedAddonSettings['tw-disable-restore-points'];
            if (addonObject && addonObject.enabled) {
                return -1;
            }
        }
    } catch (e) {
        // ignore
    }
    return DEFAULT_INTERVAL;
};

const setInterval = interval => {
    try {
        localStorage.setItem(INTERVAL_STORAGE_KEY, interval);
    } catch (err) {
        // ignore
    }
};

export default {
    TYPE_AUTOMATIC,
    TYPE_MANUAL,
    getAllRestorePoints,
    getRestorePoint,
    getOutlines,
    findProject,
    copyOldRestorePoints,
    createRestorePoint,
    addReason,
    setNote,
    removeExtraneousRestorePoints,
    deleteRestorePoint,
    deleteAllRestorePoints,
    takePicture,
    shrinkPicture,
    getThumbnail,
    exportRestorePoint,
    loadRestorePoint,
    deleteLegacyRestorePoint,
    readInterval,
    setInterval
};
