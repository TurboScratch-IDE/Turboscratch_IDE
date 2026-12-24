/**
 * @fileoverview
 * Tests for tsc-vm-safety.js: one script that crashes may not stop all the others. Shared code
 * is checked before it's added (see tsc-code-check.test.mjs). These projects skip that check,
 * like a project file that somebody changed by hand.
 */

import {test} from 'node:test';
import assert from 'node:assert/strict';
import VM from 'scratch-vm';
import vmLog from 'scratch-vm/src/util/log.js';
import log from '../src/lib/log.js';
import {installOurBlocks} from '../src/lib/tsc-blocks/index.js';
import installVMSafety from '../src/lib/tsc-vm-safety.js';

vmLog.warn = () => {};
vmLog.error = () => {};
// What the safety net wrote to the console.
let reports = [];
log.error = (...args) => reports.push(args);

// The camera extension has a clock that never stops. It would keep the tests open.
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (...args) => {
    const timer = realTimeout(...args);
    if (/[\\/]extensions[\\/]/.test(new Error().stack)) timer.unref();
    return timer;
};

const block = (opcode, parts = {}) => Object.assign({
    opcode, next: null, parent: null, inputs: {}, fields: {}, shadow: false, topLevel: false
}, parts);
const top = (opcode, parts = {}) => block(opcode, Object.assign({topLevel: true, x: 0, y: 0}, parts));

/** when flag clicked, forever, change [count] by 1. And when [a] key pressed, change [keys] by 1. */
const goodScripts = () => ({
    goodFlag: top('event_whenflagclicked', {next: 'forever'}),
    forever: block('control_forever', {parent: 'goodFlag', inputs: {SUBSTACK: [2, 'count']}}),
    count: block('data_changevariableby', {
        parent: 'forever', inputs: {VALUE: [1, [4, '1']]}, fields: {VARIABLE: ['count', 'count-id']}
    }),
    goodKey: top('event_whenkeypressed', {next: 'keys', fields: {KEY_OPTION: ['a', null]}}),
    keys: block('data_changevariableby', {
        parent: 'goodKey', inputs: {VALUE: [1, [4, '1']]}, fields: {VARIABLE: ['keys', 'keys-id']}
    })
});

const target = (name, blocks) => ({
    isStage: name === 'Stage',
    name,
    variables: {'count-id': ['count', 0], 'keys-id': ['keys', 0]},
    lists: {},
    broadcasts: {},
    // The broken ones are in the middle: they can't be lucky and get the last turn.
    blocks: Object.assign(goodScripts(), blocks),
    comments: {},
    currentCostume: 0,
    costumes: [{
        name: 'one',
        assetId: 'cd21514d0531fdffb22204e0ec5ed84a',
        md5ext: 'cd21514d0531fdffb22204e0ec5ed84a.svg',
        dataFormat: 'svg'
    }],
    sounds: []
});

const makeVM = async (blocks, {compiler, safe, extensions = []}) => {
    const vm = new VM();
    installOurBlocks(vm);
    if (safe) installVMSafety(vm);
    vm.setCompilerOptions({enabled: compiler});
    // Blocks that only crash, to see what happens for crashes nobody thought of.
    vm.runtime._primitives.looks_testcrash = () => {
        throw new Error('crashed');
    };
    vm.runtime._primitives.looks_testcrashLater = (args, util) => {
        if (util.stackFrame.waited) throw new Error('crashed later');
        util.stackFrame.waited = true;
        util.yield();
    };
    await vm.loadProject({
        targets: [target('Stage', {}), target('One', blocks), target('Two', {})],
        monitors: [],
        extensions,
        meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}
    });
    return vm;
};

const valuesOf = (vm, id) => vm.runtime.targets.map(owner => Number(owner.variables[id].value));

const afterFlag = blocks => Object.assign({
    badFlag: top('event_whenflagclicked', {next: 'bad'})
}, blocks);
const call = proccode => ({
    mutation: {tagName: 'mutation', children: [], proccode, argumentids: '[]', warp: 'false'}
});

/** Broken scripts, and what they need to start. All of them freeze an unprotected VM. */
const BROKEN = {
    'a variable block without a variable': afterFlag({bad: block('data_setvariableto', {parent: 'badFlag'})}),
    'a list block without a list': afterFlag({bad: block('data_deletealloflist', {parent: 'badFlag'})}),
    'a call to "constructor"': afterFlag({bad: block('procedures_call', Object.assign({parent: 'badFlag'}, call('constructor')))}),
    'a block that crashes': afterFlag({bad: block('looks_testcrash', {parent: 'badFlag'})}),
    'a block that crashes in the second frame': afterFlag({bad: block('looks_testcrashLater', {parent: 'badFlag'})})
};

/** Runs a project like the editor does. Returns how often a frame crashed. */
const play = (vm, frames = 10) => {
    let crashes = 0;
    const attempt = action => {
        try {
            action();
        } catch (e) {
            crashes++;
        }
    };
    attempt(() => vm.greenFlag());
    for (let i = 0; i < frames; i++) attempt(() => vm.runtime._step());
    attempt(() => vm.postIOData('keyboard', {key: 'a', isDown: true}));
    for (let i = 0; i < 3; i++) attempt(() => vm.runtime._step());
    return crashes;
};

for (const compiler of [true, false]) {
    const how = compiler ? 'compiled' : 'interpreted';

    for (const [what, blocks] of Object.entries(BROKEN)) {
        test(`${what} stops only its own script (${how})`, async () => {
            // Without the safety net, to be sure that this really is a problem.
            const unsafe = await makeVM(blocks, {compiler, safe: false});
            assert.ok(play(unsafe) > 5, 'this crashes every frame without the safety net');
            unsafe.quit();

            reports = [];
            const vm = await makeVM(blocks, {compiler, safe: true});
            assert.equal(play(vm), 0);
            for (const count of valuesOf(vm, 'count-id')) assert.ok(count >= 10, `the others go on: ${count}`);
            assert.deepEqual(valuesOf(vm, 'keys-id'), [1, 1, 1]);
            assert.ok(!vm.runtime.threads.some(thread => thread.topBlock === 'badFlag'));
            assert.equal(reports.length <= 1, true, 'says it once');
            // Clicking the flag again works as well.
            assert.equal(play(vm), 0);
            vm.quit();
        });
    }

    test(`a hat without its menu doesn't stop the other hats (${how})`, async () => {
        const blocks = {
            badKey: top('event_whenkeypressed', {next: 'never'}),
            never: block('looks_testcrash', {parent: 'badKey'}),
            badMessage: top('event_whenbroadcastreceived')
        };
        const unsafe = await makeVM(blocks, {compiler, safe: false});
        assert.ok(play(unsafe) > 0);
        unsafe.quit();
        const vm = await makeVM(blocks, {compiler, safe: true});
        assert.equal(play(vm), 0);
        assert.deepEqual(valuesOf(vm, 'keys-id'), [1, 1, 1]);
        vm.quit();
    });

    test(`a hat that crashes in every frame doesn't stop the project (${how})`, async () => {
        const blocks = {
            // Looks at the camera's picture, and there's nothing here that has one.
            bad: top('videoSensing_whenMotionGreaterThan', {inputs: {REFERENCE: [1, [4, '10']]}})
        };
        const extensions = ['videoSensing'];
        const unsafe = await makeVM(blocks, {compiler, safe: false, extensions});
        // A compiled one crashes once, and its broken script stays in the way of the next try.
        assert.ok(play(unsafe) >= (compiler ? 1 : 10));
        unsafe.quit();
        const vm = await makeVM(blocks, {compiler, safe: true, extensions});
        assert.equal(play(vm), 0);
        for (const count of valuesOf(vm, 'count-id')) assert.ok(count >= 10);
        assert.deepEqual(valuesOf(vm, 'keys-id'), [1, 1, 1]);
        // It doesn't leave broken scripts behind either, one more every frame.
        assert.equal(vm.runtime.threads.length, 3);
        vm.quit();
    });

    test(`healthy projects run exactly the same (${how})`, async () => {
        const results = [];
        for (const safe of [false, true]) {
            const vm = await makeVM({}, {compiler, safe});
            if (safe) installVMSafety(vm); // twice does nothing
            const started = vm.runtime.startHats('event_whenflagclicked');
            assert.equal(started.length, 3);
            for (let i = 0; i < 20; i++) {
                // As if everything was drawn in between, so every frame is one turn.
                vm.runtime.redrawRequested = false;
                vm.runtime._step();
            }
            assert.equal(vm.runtime.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: 'x'}).length, 0);
            results.push(vm.runtime.threads.map(thread => [thread.topBlock, thread.target.getName(), thread.status]));
            assert.ok(valuesOf(vm, 'count-id').every(count => count >= 20));
            vm.quit();
        }
        assert.deepEqual(results[0], results[1]);
    });
}

test('an error of someone who steps a script by hand still arrives there', async () => {
    // The debugger addon stops after one block with an error of its own.
    const vm = await makeVM({}, {compiler: false, safe: true});
    vm.greenFlag();
    const [thread] = vm.runtime.threads;
    const special = ['stop here'];
    Object.defineProperty(thread, 'blockGlowInFrame', {
        configurable: true,
        set () {
            throw special;
        }
    });
    let caught = null;
    try {
        vm.runtime.sequencer.stepThread(thread);
    } catch (e) {
        caught = e;
    }
    assert.equal(caught, special);
    assert.ok(vm.runtime.threads.includes(thread));
    assert.notEqual(thread.status, 4, 'the script isn\'t stopped');
    vm.quit();
});
