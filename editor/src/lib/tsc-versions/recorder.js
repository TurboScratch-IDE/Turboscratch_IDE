/* eslint-disable valid-jsdoc, require-atomic-updates */
/**
 * The version saver's "camera": decides when to save a version of the open
 * project, and takes the copy.
 *
 * When versions are made:
 *  - every few minutes, if something was edited (the person picks how often)
 *  - when the person saves or posts the project
 *  - right BEFORE a sprite, costume, sound, variable or many blocks are deleted
 *  - before another project (file, room, New) or another version replaces it
 *  - when the person clicks "Save a version now"
 * A version is never saved twice when nothing changed: the newest one then
 * only remembers the extra reason or note.
 *
 * A copy is taken in two steps, so the editor doesn't stutter. Reading the
 * project has to happen right away (a moment later the sprite is gone), but
 * that part is quick. Comparing it with the last version and storing it
 * happens in small pieces afterwards.
 *
 * Nothing here may ever break what the person is doing: deleting a sprite
 * always works, also when saving a version failed.
 *
 * Copyright (C) 2026 TurboScratch IDE contributors. GPL-3.0.
 */

import log from '../log';
import RestorePointAPI from '../tw-restore-point-api';
import {readSettings} from '../tsc-collab/full-sb3';
import {getState as getCollabState, subscribe as subscribeCollab} from '../tsc-collab/store';
import {BlockDeleteWatcher} from './block-deletes';
import {digestProject, isSameProject} from './digest';

/** Deleting 20 sprites at once (with an addon) saves one version, not 20. */
const DELETE_BURST_MS = 1000;
/** Opening a project is busy enough; look at what was opened a bit later. */
const LOOK_AT_OPENED_DELAY_MS = 2000;
/** Copying many restore points of the old editor can take long; don't wait longer than this. */
const MAX_COPY_WAIT_MS = 5000;
/** Work this long at most before the editor gets a turn. */
const WORK_SLICE_MS = 8;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Waits for a moment when the editor has nothing better to do. */
const whenIdle = () => new Promise(resolve => {
    if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(() => resolve(), {timeout: 5000});
    } else {
        setTimeout(resolve, 50);
    }
});

/** A pause function for digestProject that only pauses when it's needed. */
const createPause = () => {
    let started = Date.now();
    return async () => {
        if (Date.now() - started > WORK_SLICE_MS) {
            await sleep(0);
            started = Date.now();
        }
    };
};

/**
 * project.json as text. TurboWarp normally gives all blocks shorter IDs to make the
 * file smaller, but in a big project that takes as long as all the rest.
 */
const readProjectText = vm => vm.toJSON(null, {allowOptimization: false});

const digestText = (text, settings) => digestProject(JSON.parse(text), settings, createPause());

/**
 * @typedef OpenProject
 * What we know about the project that's open now.
 * @property {string|null} key project key; null until its first version is saved
 * @property {number|null} base number of the version the current work was made from
 * @property {{id: number, digests: Array<object>}|null} current the version that was
 *     the same as the project when it was last saved or opened. It can have two
 *     digests: loading a version sometimes changes tiny details, and then the
 *     project must still count as that version.
 * @property {object|null} baseline digest of the project when it was opened
 * @property {boolean} isNew made with File > New (or by opening the editor)
 * @property {string|null} room collaboration room it's in
 * @property {string} title
 */

const createOpenProject = fields => Object.assign({
    key: null,
    base: null,
    current: null,
    baseline: null,
    isNew: false,
    room: null,
    title: '',
    hasDefaultTitle: true,
    /** project.json and settings right after opening, until we looked at them */
    opened: null,
    /** The open project before this one, if this is a newer copy of the same project */
    continues: null,
    prepared: null
}, fields);

class VersionRecorder {
    constructor (vm) {
        this.vm = vm;
        this.listeners = new Set();
        this.interval = RestorePointAPI.readInterval();
        this.timer = null;
        /** False until the person has been in the editor; just playing doesn't save versions. */
        this.enabled = false;
        /**
         * What the editor is loading now: 'new' for File > New, 'file' for anything else
         * this person opened, or null. Replaced by the React side, which knows.
         */
        this.getLoadSource = () => null;

        this.project = createOpenProject({isNew: true});
        /** Counts edits, so we know if there were any since the last version. */
        this.edits = 0;
        this.savedEdits = 0;

        this.blockDeletes = new BlockDeleteWatcher();
        this.redrawing = false;
        this.lastDelete = 0;
        /** The project fields to use for the project that's being loaded, or null */
        this.nextProject = null;
        /** Versions are saved one after another. */
        this.queue = Promise.resolve();

        vm.on('PROJECT_CHANGED', () => this.handleEdit());
        // Redrawing the scripts (when switching sprites) sends "delete" events for
        // everything that was on screen. Nobody deleted anything then. They arrive
        // one tick later; ours has to end after Blockly's own timer.
        vm.on('workspaceUpdate', () => {
            this.redrawing = true;
            clearTimeout(this.redrawTimer);
            this.redrawTimer = setTimeout(() => {
                this.redrawTimer = setTimeout(() => {
                    this.redrawing = false;
                }, 0);
            }, 0);
        });
        subscribeCollab(state => {
            if (state.status === 'connected' && state.room) this.project.room = state.room;
        });
    }

    // ---- telling the interface ---------------------------------------------

    /** Calls listener({type: 'saving'|'saved'|'error', reason, version, error}). */
    subscribe (listener) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    emit (event) {
        for (const listener of this.listeners) {
            this.safely(() => listener(event));
        }
    }

    /** Runs something that must never break what the person is doing. */
    safely (work) {
        try {
            return work();
        } catch (e) {
            log.error('[versions]', e);
            return null;
        }
    }

    // ---- from the interface -------------------------------------------------

    setEnabled (enabled) {
        if (enabled && !this.enabled) {
            this.enabled = true;
            this.safely(() => this.lookAtOpened(this.project));
            // Early, so they're there when someone opens a file or the dialog.
            setTimeout(() => {
                whenIdle().then(() => RestorePointAPI.copyOldRestorePoints());
            }, LOOK_AT_OPENED_DELAY_MS);
        }
    }

    setTitle (title, isDefault) {
        this.project.title = title;
        this.project.hasDefaultTitle = isDefault;
    }

    setInterval (interval) {
        RestorePointAPI.setInterval(interval);
        this.interval = interval;
        clearTimeout(this.timer);
        this.timer = null;
        if (this.isEdited()) this.scheduleAutomatic();
    }

    // ---- noticing edits ------------------------------------------------------

    isEdited () {
        return this.edits !== this.savedEdits;
    }

    handleEdit () {
        this.edits++;
        this.scheduleAutomatic();
    }

    scheduleAutomatic () {
        if (this.timer || this.interval < 0 || !this.enabled) return;
        this.timer = setTimeout(() => {
            whenIdle().then(() => {
                this.timer = null;
                if (!this.isEdited() || !this.hasProject()) return;
                this.saveQuietly(this.safely(() => this.capture()), {
                    reason: 'automatic',
                    skipUntouched: true
                });
            });
        }, this.interval);
    }

    hasProject () {
        return !!this.vm.runtime.getTargetForStage();
    }

    // ---- taking a copy ---------------------------------------------------------

    /**
     * Reads the whole project right now.
     * @param {object} [scripts] use these older scripts for one sprite
     * @param {Target} scripts.target the sprite
     * @param {object} scripts.blocks its blocks
     * @param {object} scripts.comments its comments
     */
    capture (scripts = null) {
        if (!this.hasProject()) throw new Error('There is no project to save');
        let text;
        if (scripts) {
            const {target, blocks, comments} = scripts;
            const blocksNow = target.blocks._blocks;
            const commentsNow = target.comments;
            target.blocks._blocks = blocks;
            target.comments = comments;
            try {
                text = readProjectText(this.vm);
            } finally {
                target.blocks._blocks = blocksNow;
                target.comments = commentsNow;
            }
        } else {
            text = readProjectText(this.vm);
        }
        const assets = {};
        for (const {fileName, fileContent} of this.vm.serializeAssets()) {
            assets[fileName] = fileContent;
        }
        return {
            project: this.project,
            title: this.project.title,
            created: Math.round(Date.now() / 1000),
            text,
            assets,
            settings: readSettings(this.vm),
            picture: RestorePointAPI.takePicture(this.vm),
            edits: this.edits
        };
    }

    /**
     * Saves a copy as a version, after the ones that are still being saved.
     * @param {object|null} capture from capture()
     * @param {object} why
     * @param {string} why.reason automatic, before, saved, posted or made
     * @param {object} [why.before] what is about to happen, see describeReason()
     * @param {string} [why.note] the person's note
     * @param {boolean} [why.skipUntouched] don't save a project that's still as it was opened
     * @returns {Promise<{version: object|null, isNew: boolean}>} the version that has this
     *     copy; isNew is false when it already existed. Null when it was skipped.
     */
    save (capture, why) {
        if (capture.project === this.project) this.savedEdits = capture.edits;
        this.emit({type: 'saving', reason: why.reason});
        const saving = this.queue.then(() => this.saveNow(capture, why));
        this.queue = saving.then(() => {}, () => {});
        return saving.then(result => {
            this.emit({type: 'saved', reason: why.reason, version: result.version, isNew: result.isNew});
            return result;
        }, error => {
            log.error('[versions] could not save a version', error);
            // Try again with the next automatic version.
            if (capture.project === this.project) this.savedEdits = -1;
            this.emit({type: 'error', reason: why.reason, error});
            throw error;
        });
    }

    /** Like save(), for when nobody is waiting for the result. */
    saveQuietly (capture, why) {
        if (!capture) {
            this.emit({type: 'error', reason: why.reason, error: new Error('The project could not be read')});
            return;
        }
        this.save(capture, why).catch(() => {
            // Already logged and shown.
        });
    }

    async saveNow (capture, {reason, before = null, note = '', skipUntouched = false}) {
        const project = capture.project;
        await this.prepare(project);
        const digest = await digestText(capture.text, capture.settings);

        const current = project.current;
        if (current && current.digests.some(i => isSameProject(i, digest))) {
            const existing = await RestorePointAPI.addReason(current.id, {reason, before, note});
            if (existing) return {version: existing, isNew: false};
            // It was deleted from the list in the meantime.
            project.current = null;
        }
        if (skipUntouched && project.baseline && isSameProject(project.baseline, digest)) {
            return {version: null, isNew: false};
        }

        const version = await RestorePointAPI.createRestorePoint({
            project: project.key,
            room: project.room,
            metadata: {
                title: capture.title,
                created: capture.created,
                type: reason === 'automatic' || reason === 'before' ?
                    RestorePointAPI.TYPE_AUTOMATIC :
                    RestorePointAPI.TYPE_MANUAL,
                reason,
                before,
                note,
                after: project.base,
                hash: digest.hash,
                shape: digest.shape,
                settings: capture.settings
            },
            projectJSON: new TextEncoder().encode(capture.text),
            assets: capture.assets,
            thumbnail: await RestorePointAPI.shrinkPicture(capture.picture),
            outline: digest.outline
        });
        project.key = version.project;
        project.base = version.number;
        project.current = {id: version.id, digests: [digest]};

        try {
            await RestorePointAPI.removeExtraneousRestorePoints({keep: [version.id]});
        } catch (e) {
            // The version itself was saved, that's what counts.
            log.error('[versions] could not clean up', e);
        }
        return {version, isNew: true};
    }

    // ---- moments when a version is saved ------------------------------------

    /** Something is about to be deleted. Never throws. */
    beforeDelete (before, scripts = null) {
        this.safely(() => {
            if (!this.enabled || !this.hasProject()) return;
            const now = Date.now();
            if (now - this.lastDelete < DELETE_BURST_MS) return;
            this.lastDelete = now;
            this.saveQuietly(this.capture(scripts), {reason: 'before', before});
        });
    }

    /** Called when the VM throws away the open project to load another one. Never throws. */
    beforeReplace () {
        this.safely(() => {
            this.blockDeletes.reset();
            if (!this.enabled || !this.isEdited() || !this.hasProject()) return;
            this.saveQuietly(this.capture(), {
                reason: 'before',
                before: {action: this.isRoomLoad() ? 'load-room' : 'open-project'},
                skipUntouched: true
            });
        });
    }

    handleBlockEvent (target, event) {
        const found = this.safely(() => this.blockDeletes.handle(target, event, id => {
            const stage = this.vm.runtime.getTargetForStage();
            return target.variables[id] || (stage && stage.variables[id]) || null;
        }));
        if (found) this.beforeDelete(found.before, {target, blocks: found.blocks, comments: found.comments});
    }

    /**
     * The person saves the project to a file, or posts it.
     * @param {string} reason saved or posted
     * @returns {function()} call this when that really worked
     */
    startSaving (reason) {
        const capture = this.enabled ? this.safely(() => this.capture()) : null;
        return () => {
            if (capture) this.saveQuietly(capture, {reason});
        };
    }

    // ---- opening projects ------------------------------------------------------

    /** Does the project that's being loaded come from the room, and not from this person? */
    isRoomLoad () {
        const {room, status} = getCollabState();
        return !!room && ['syncing', 'connected', 'reconnecting'].includes(status) &&
            !this.nextProject && !this.getLoadSource();
    }

    /** The VM finished loading a project. Never throws. */
    handleOpened () {
        this.safely(() => this.startProject());
    }

    startProject () {
        const old = this.project;
        const {room} = getCollabState();
        const isRoomLoad = this.isRoomLoad();
        let project;
        if (this.nextProject) {
            project = createOpenProject(this.nextProject);
        } else if (isRoomLoad && room && old.room === room) {
            // The room sent its project again (after a lost connection, or a friend
            // went back to an old version). It's still the same project.
            // It gets its own record anyway: the old copy can still be being saved.
            project = createOpenProject({
                continues: old,
                room,
                title: old.title,
                hasDefaultTitle: old.hasDefaultTitle
            });
        } else {
            project = createOpenProject({
                isNew: this.getLoadSource() === 'new',
                room: isRoomLoad ? room : null,
                // Someone else's project doesn't have our title.
                hasDefaultTitle: isRoomLoad || old.hasDefaultTitle,
                title: old.title
            });
        }
        this.project = project;
        this.savedEdits = this.edits;
        this.blockDeletes.reset();
        // Loading sends some "project changed" events a moment later.
        setTimeout(() => {
            if (this.project === project) this.savedEdits = this.edits;
        });
        // openVersion() does this itself, when the settings are back too.
        if (this.enabled && !this.nextProject) this.lookAtOpened(project);
    }

    /** Remember how the project was when it was opened. */
    lookAtOpened (project) {
        if (!this.hasProject()) return;
        project.opened = {text: readProjectText(this.vm), settings: readSettings(this.vm)};
        project.prepared = null;
        setTimeout(() => {
            whenIdle().then(() => this.queue)
                .then(() => this.prepare(project));
        }, LOOK_AT_OPENED_DELAY_MS);
    }

    /**
     * Finds out which saved versions the open project belongs to. Done once per
     * opened project, when it's first needed. Never rejects. Projects that were
     * open before this one have to be saved already (so wait for the queue first).
     */
    prepare (project) {
        if (!project.prepared) {
            project.prepared = this.findVersions(project).catch(e => {
                // Then its versions start a new list. The old list is still there.
                log.error('[versions] could not look up the project', e);
            });
        }
        return project.prepared;
    }

    async findVersions (project) {
        const opened = project.opened;
        if (!opened) return;
        project.opened = null;
        // The title is set right after loading.
        await sleep(0);
        const digest = await digestText(opened.text, opened.settings);
        project.baseline = digest;
        if (project.current) {
            // A version was just opened.
            project.current.digests.push(digest);
            return;
        }
        if (project.continues) {
            await this.prepare(project.continues);
            const {key, base, current} = project.continues;
            project.continues = null;
            project.key = key;
            project.base = base;
            if (current && current.digests.some(i => isSameProject(i, digest))) project.current = current;
        }
        // A new project is always a new list, although all new projects look the same.
        if (project.isNew || project.current) return;
        const assetIds = JSON.parse(opened.text).targets
            .reduce((all, target) => all.concat(target.costumes, target.sounds), [])
            .map(asset => asset.md5ext);
        // The old editor can have restore points of this project.
        await Promise.race([RestorePointAPI.copyOldRestorePoints(), sleep(MAX_COPY_WAIT_MS)]);
        const found = await RestorePointAPI.findProject({
            hash: digest.hash,
            shape: digest.shape,
            assetIds: Array.from(new Set(assetIds)),
            title: project.hasDefaultTitle ? null : project.title,
            room: project.room
        });
        if (!found) return;
        // When we already know which project it is, only use a version of that one, and
        // only if it's exactly the same (a friend went back to a version we have too).
        if (project.key && !(found.exact && found.version.project === project.key)) return;
        project.key = found.version.project;
        project.base = found.version.number;
        if (found.exact) project.current = {id: found.version.id, digests: [digest]};
    }

    // ---- for the dialog ----------------------------------------------------------

    /**
     * Which project is open, and is it different from its last version?
     * @returns {Promise<{key, base, currentId, isUntouched, outline, title}>} currentId is
     *     the version that's the same as the project now, or null; isUntouched means it's
     *     still a new project without any edits
     */
    async getStatus () {
        const project = this.project;
        const text = this.hasProject() ? readProjectText(this.vm) : null;
        const settings = readSettings(this.vm);
        await this.queue;
        await this.prepare(project);
        const status = {
            key: project.key,
            base: project.base,
            currentId: null,
            isUntouched: false,
            outline: null,
            title: project.title
        };
        if (!text) return status;
        const digest = await digestText(text, settings);
        const {current, baseline} = project;
        if (current && current.digests.some(i => isSameProject(i, digest))) status.currentId = current.id;
        status.isUntouched = project.isNew && !current && !!baseline && isSameProject(baseline, digest);
        status.outline = digest.outline;
        return status;
    }

    /** "Save a version now" */
    saveByHand (note) {
        return this.save(this.capture(), {reason: 'made', note});
    }

    /** A version was deleted in the dialog. */
    forgetVersion (id) {
        if (this.project.current && this.project.current.id === id) this.project.current = null;
    }

    /**
     * Puts the project back how it was in a version. What's open now is saved as
     * a version first, so this can be undone.
     * @param {number} id the version
     * @param {object} [options]
     * @param {boolean} [options.withoutSaving] go on even though saving isn't possible
     * @returns {Promise<{version: object, saved: object|null, isSameProject: boolean}>} the
     *     opened version, and the one that has what was open before
     * @throws an error with saveFailed = true when the project that's open couldn't be
     *     saved first. Nothing has happened to it then.
     */
    async openVersion (id, {withoutSaving = false} = {}) {
        const version = await RestorePointAPI.getRestorePoint(id);
        const project = this.project;
        let saved = null;
        if (this.hasProject() && !withoutSaving) {
            await this.queue;
            await this.prepare(project);
            try {
                saved = (await this.save(this.capture(), {
                    reason: 'before',
                    before: Object.assign({action: 'open-version', number: version.number},
                        project.key === version.project ? null : {otherProject: version.title}),
                    // The same rule as isUntouched in getStatus(): the dialog tells what happens.
                    skipUntouched: project.isNew && !project.current
                })).version;
            } catch (error) {
                error.saveFailed = true;
                throw error;
            }
        }

        const ownVersion = project.key === version.project;
        const {room} = getCollabState();
        this.nextProject = {
            key: version.project,
            base: version.number,
            current: {id: version.id, digests: []},
            // Renaming a project isn't a mistake to undo, so it keeps its new name.
            title: ownVersion ? project.title : version.title,
            hasDefaultTitle: ownVersion && project.hasDefaultTitle,
            room: ownVersion ? project.room : room
        };
        try {
            await RestorePointAPI.loadRestorePoint(this.vm, version.id);
            this.lookAtOpened(this.project);
        } catch (error) {
            if (saved) {
                // Better to be back where we were than with an empty project.
                this.nextProject = Object.assign({}, this.nextProject, {
                    key: saved.project,
                    base: saved.number,
                    current: {id: saved.id, digests: []},
                    title: project.title,
                    hasDefaultTitle: project.hasDefaultTitle
                });
                await RestorePointAPI.loadRestorePoint(this.vm, saved.id);
                this.lookAtOpened(this.project);
            }
            throw error;
        } finally {
            this.nextProject = null;
        }
        return {version, saved, isSameProject: ownVersion};
    }
}

/** @type {WeakMap<Runtime, VersionRecorder>} */
const recorders = new WeakMap();

const getRecorder = vm => recorders.get(vm.runtime) || null;

/** Makes proto[name] run before() first. before() must never throw. */
const runBefore = (proto, name, before) => {
    const original = proto[name];
    proto[name] = function (...args) {
        const recorder = recorders.get(this.runtime);
        if (recorder) recorder.safely(() => before(recorder, this, args));
        return original.apply(this, args);
    };
};

let hooksInstalled = false;

/**
 * Lets the recorder know what happens in the VM. The methods are replaced on
 * the prototype, not on the VM itself: collaboration replaces them on the VM
 * while someone is in a room, and puts back what it found when they leave. It
 * looks up the prototype on every call, so this works in any order. It also
 * means that things friends delete are saved first too.
 */
const installHooks = vm => {
    if (hooksInstalled) return;
    hooksInstalled = true;
    const VMProto = Object.getPrototypeOf(vm);

    runBefore(VMProto, 'deleteSprite', (recorder, {runtime}, [targetId]) => {
        const target = runtime.getTargetById(targetId);
        if (!target || !target.isSprite()) return;
        recorder.beforeDelete({action: 'delete-sprite', name: target.getName()});
    });
    runBefore(VMProto, 'deleteCostume', (recorder, {editingTarget}, [index]) => {
        const costumes = editingTarget ? editingTarget.getCostumes() : [];
        // The last costume can't be deleted.
        if (!costumes[index] || costumes.length < 2) return;
        recorder.beforeDelete({
            action: 'delete-costume',
            name: costumes[index].name,
            sprite: editingTarget.getName(),
            stage: !!editingTarget.isStage
        });
    });
    runBefore(VMProto, 'deleteSound', (recorder, {editingTarget}, [index]) => {
        const sound = editingTarget && editingTarget.getSounds()[index];
        if (!sound) return;
        recorder.beforeDelete({
            action: 'delete-sound',
            name: sound.name,
            sprite: editingTarget.isStage ? 'Stage' : editingTarget.getName()
        });
    });
    // The VM clears itself at the moment it really replaces the project. A file
    // that turns out to be broken never gets that far.
    runBefore(VMProto, 'clear', recorder => recorder.beforeReplace());

    const loadProject = VMProto.loadProject;
    VMProto.loadProject = function (...args) {
        const recorder = recorders.get(this.runtime);
        const loading = loadProject.apply(this, args);
        if (!recorder) return loading;
        return loading.then(result => {
            recorder.handleOpened();
            return result;
        });
    };

    const BlocksProto = Object.getPrototypeOf(vm.runtime.flyoutBlocks);
    runBefore(BlocksProto, 'blocklyListen', (recorder, blocks, [event]) => {
        // forceNoGlow: the block list and the variable displays, not a sprite.
        if (!recorder.enabled || recorder.redrawing || blocks.forceNoGlow) return;
        const {editingTarget} = recorder.vm;
        const target = editingTarget && editingTarget.blocks === blocks ?
            editingTarget :
            blocks.runtime.targets.find(i => i.blocks === blocks);
        if (target) recorder.handleBlockEvent(target, event);
    });
};

/**
 * @param {VirtualMachine} vm the editor's VM
 * @returns {VersionRecorder} its recorder, always the same one
 */
const attachRecorder = vm => {
    installHooks(vm);
    if (!recorders.has(vm.runtime)) recorders.set(vm.runtime, new VersionRecorder(vm));
    return recorders.get(vm.runtime);
};

/**
 * Call this right before the project is saved to a file or posted. The copy is taken
 * now, so the version is exactly what's in the file.
 * @param {VirtualMachine} vm the editor's VM
 * @param {'saved'|'posted'} reason which of the two
 * @returns {function()} call this when it really worked. Without that there's no version.
 */
const startSavingVersion = (vm, reason) => {
    const recorder = getRecorder(vm);
    return recorder ? recorder.startSaving(reason) : () => {};
};

export {
    attachRecorder,
    startSavingVersion
};
