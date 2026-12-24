/**
 * @fileoverview
 * Tests that the version saver notices deletions in a real scratch-vm, copies the
 * project BEFORE they happen, and never gets in the way when saving fails.
 */

import {test} from 'node:test';
import assert from 'node:assert/strict';
import VM from 'scratch-vm';
import vmLog from 'scratch-vm/src/util/log.js';
import RestorePointAPI from '../src/lib/tw-restore-point-api.js';
import {attachRecorder, startSavingVersion} from '../src/lib/tsc-versions/recorder.js';

vmLog.warn = () => {};

const asset = (name, letter, dataFormat) => {
    const assetId = letter.repeat(32);
    return {name, assetId, md5ext: `${assetId}.${dataFormat}`, dataFormat, rotationCenterX: 0, rotationCenterY: 0};
};

const target = (name, more = {}) => ({
    isStage: name === 'Stage',
    name,
    variables: {},
    lists: {},
    broadcasts: {},
    blocks: {},
    comments: {},
    currentCostume: 0,
    costumes: [asset('one', 'a', 'svg'), asset('two', 'b', 'svg')],
    sounds: [asset('pop', 'c', 'wav'), asset('meow', 'd', 'wav')],
    volume: 100,
    ...more
});

const project = () => JSON.stringify({
    targets: [target('Stage', {variables: {v: ['score', 5]}}), target('Cat', {x: 1, y: 2}), target('Dog')],
    monitors: [],
    extensions: [],
    meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}
});

/** An editor with a project; everything that would be saved ends up in `saved`. */
const openEditor = async () => {
    const vm = new VM();
    // Costumes and sounds are never really loaded here, so there's nothing to read.
    vm.serializeAssets = () => [];
    const recorder = attachRecorder(vm);
    // No automatic versions: their timer would keep the tests running for minutes.
    recorder.interval = -1;
    recorder.setEnabled(true);
    await vm.loadProject(project());
    await new Promise(resolve => setTimeout(resolve, 5));
    const saved = [];
    const realSave = recorder.save;
    recorder.save = (capture, why) => {
        saved.push({why, project: JSON.parse(capture.text)});
        return Promise.resolve({version: null, isNew: false});
    };
    return {vm, recorder, saved, realSave, sprite: name => vm.runtime.getSpriteTargetByName(name)};
};

test('deleting a sprite saves it first', async () => {
    const {vm, saved, sprite} = await openEditor();
    vm.deleteSprite(sprite('Cat').id);
    assert.ok(!sprite('Cat'));
    assert.equal(saved.length, 1);
    assert.deepEqual(saved[0].why, {reason: 'before', before: {action: 'delete-sprite', name: 'Cat'}});
    assert.deepEqual(saved[0].project.targets.map(i => i.name), ['Stage', 'Cat', 'Dog']);
});

test('deleting a costume or backdrop saves it first', async () => {
    const {vm, recorder, saved, sprite} = await openEditor();
    vm.setEditingTarget(sprite('Dog').id);
    vm.deleteCostume(1);
    assert.deepEqual(saved[0].why.before, {action: 'delete-costume', name: 'two', sprite: 'Dog', stage: false});
    assert.equal(saved[0].project.targets[2].costumes.length, 2);
    assert.equal(sprite('Dog').getCostumes().length, 1);
    // The last costume can't be deleted, so there's nothing to save.
    recorder.lastDelete = 0;
    vm.deleteCostume(0);
    assert.equal(saved.length, 1);

    vm.setEditingTarget(vm.runtime.getTargetForStage().id);
    vm.deleteCostume(0);
    assert.equal(saved[1].why.before.stage, true);
});

test('deleting a sound saves it first', async () => {
    const {vm, saved, sprite} = await openEditor();
    vm.setEditingTarget(sprite('Cat').id);
    vm.deleteSound(1);
    assert.deepEqual(saved[0].why.before, {action: 'delete-sound', name: 'meow', sprite: 'Cat'});
    assert.equal(saved[0].project.targets[1].sounds.length, 2);
    assert.equal(sprite('Cat').getSounds().length, 1);
});

test('deleting a variable in the editor saves its value first', async () => {
    const {vm, saved, sprite} = await openEditor();
    vm.setEditingTarget(sprite('Cat').id);
    await new Promise(resolve => setTimeout(resolve, 20));
    vm.blockListener({type: 'var_delete', group: 'g', varId: 'v'});
    assert.deepEqual(saved[0].why.before, {action: 'delete-variable', name: 'score', list: false});
    assert.deepEqual(saved[0].project.targets[0].variables.v, ['score', 5]);
    assert.equal(vm.runtime.getTargetForStage().variables.v, undefined); // eslint-disable-line no-undefined
});

test('deleting many sprites at once saves one version', async () => {
    const {vm, saved, sprite} = await openEditor();
    vm.deleteSprite(sprite('Cat').id);
    vm.deleteSprite(sprite('Dog').id);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].project.targets.length, 3);
});

test('opening another project saves this one, but only when it was edited', async () => {
    const {vm, saved, sprite} = await openEditor();
    await vm.loadProject(project());
    assert.equal(saved.length, 0);
    await new Promise(resolve => setTimeout(resolve, 5));
    vm.renameSprite(sprite('Cat').id, 'Tiger');
    await vm.loadProject(project());
    assert.equal(saved.length, 1);
    assert.equal(saved[0].why.before.action, 'open-project');
    assert.deepEqual(saved[0].project.targets.map(i => i.name), ['Stage', 'Tiger', 'Dog']);
});

test('going back saves what is open now, exactly when the dialog says so', async t => {
    const {vm, recorder, saved} = await openEditor();
    t.mock.method(RestorePointAPI, 'getRestorePoint', id => Promise.resolve({id, number: 1, title: 'Project'}));
    t.mock.method(RestorePointAPI, 'loadRestorePoint', () => vm.loadProject(project()));
    const goBack = async () => {
        const {isUntouched} = await recorder.getStatus();
        saved.length = 0;
        await recorder.openVersion(1);
        assert.equal(saved.length, 1);
        assert.equal(saved[0].why.skipUntouched, isUntouched);
        return isUntouched;
    };
    const makeNew = async () => {
        await new Promise(resolve => setTimeout(resolve, 5));
        const {opened} = recorder.project;
        Object.assign(recorder.project, {isNew: true, current: null, prepared: null, opened});
    };
    // A new project without any edits: nothing worth saving.
    await makeNew();
    assert.equal(await goBack(), true);
    // The same, but this project has a version already: add a sprite, save, delete the sprite.
    await makeNew();
    await recorder.prepare(recorder.project);
    recorder.project.current = {id: 1, digests: [{hash: 'other', shape: 'other'}]};
    assert.equal(await goBack(), false);
});

test('posting or saving makes a version only when it worked, with what was really sent', async () => {
    const {vm, saved, sprite} = await openEditor();
    const posted = startSavingVersion(vm, 'posted');
    // Someone in the room goes on while it uploads.
    vm.renameSprite(sprite('Cat').id, 'Tiger');
    assert.equal(saved.length, 0);
    posted();
    assert.equal(saved[0].why.reason, 'posted');
    assert.deepEqual(saved[0].project.targets.map(i => i.name), ['Stage', 'Cat', 'Dog']);
    // An upload that fails never calls it.
    startSavingVersion(vm, 'posted');
    assert.equal(saved.length, 1);
    startSavingVersion(vm, 'saved')();
    assert.equal(saved[1].why.reason, 'saved');
    // Without an editor (on the player page) it does nothing.
    startSavingVersion(new VM(), 'posted')();
});

test('a broken file does not replace or save anything', async () => {
    const {vm, saved, sprite} = await openEditor();
    vm.renameSprite(sprite('Cat').id, 'Tiger');
    await assert.rejects(vm.loadProject('not a project'));
    assert.ok(sprite('Tiger'));
    assert.equal(saved.length, 0);
});

test('people who only play projects do not get versions', async () => {
    const {vm, recorder, saved, sprite} = await openEditor();
    recorder.enabled = false;
    vm.deleteSprite(sprite('Cat').id);
    assert.equal(saved.length, 0);
});

test('deleting always works, also when saving a version fails', async () => {
    const {vm, recorder, realSave, sprite} = await openEditor();
    const events = [];
    recorder.subscribe(event => events.push(event.type));
    // Node.js has no IndexedDB, so storing the version really fails.
    recorder.save = realSave;
    vm.deleteSprite(sprite('Cat').id);
    assert.ok(!sprite('Cat'));
    await recorder.queue;
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.deepEqual(events, ['saving', 'error']);
    // The next automatic version tries again.
    assert.equal(recorder.isEdited(), true);

    // Even when the project can't be read at all
    recorder.lastDelete = 0;
    vm.serializeAssets = spriteId => {
        if (!spriteId) throw new Error('broken');
        // The VM itself reads the sprite, for "Restore sprite" in the Edit menu.
        return [];
    };
    vm.deleteSprite(sprite('Dog').id);
    assert.ok(!sprite('Dog'));
});
