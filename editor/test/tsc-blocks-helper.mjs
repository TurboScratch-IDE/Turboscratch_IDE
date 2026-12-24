/**
 * @fileoverview
 * Shared by the tests of TurboScratch's own blocks: writes small projects the way an .sb3 file
 * keeps them, and runs them in a real scratch-vm (it runs fine without a browser).
 */

import assert from 'node:assert/strict';
import VM from 'scratch-vm';
import vmLog from 'scratch-vm/src/util/log.js';
import {installOurBlocks} from '../src/lib/tsc-blocks/index.js';

// The test projects have no image files and nothing to draw with, and the VM warns
// about that for every costume.
const realWarn = vmLog.warn;
vmLog.warn = (...args) => {
    if (typeof args[0] === 'string' && /^No (storage|rendering) module present/.test(args[0])) return;
    realWarn(...args);
};

const LOG_ID = 'log-list';
const VARIABLE_ID = 'variable-n';

/** A number typed into a block's round slot. */
const number = value => [1, [4, String(value)]];

/** Text typed into a block's slot. */
const text = value => [1, [10, String(value)]];

/** A block dropped into a slot: a reporter, a question or the blocks inside a C-block. */
const inside = id => [2, id];

/** Writes one sprite's (or the stage's) scripts in the form an .sb3 file keeps them. */
class Scripts {
    constructor () {
        this.blocks = {};
        this.count = 0;
    }

    block (opcode, inputs = {}, fields = {}, shadow = false) {
        const id = `${opcode}#${this.count++}`;
        this.blocks[id] = {opcode, next: null, parent: null, inputs, fields, shadow, topLevel: false};
        // Blocks sitting in this block's inputs belong to it.
        for (const input of Object.values(inputs)) {
            for (const part of input.slice(1)) {
                if (typeof part === 'string') this.blocks[part].parent = id;
            }
        }
        return id;
    }

    /** A dropdown that is a block of its own, like the sprite menu of "create clone of". */
    menu (opcode, field, value) {
        return [1, this.block(opcode, {}, {[field]: [value, null]}, true)];
    }

    cloneMenu (value) {
        return this.menu('control_create_clone_of_menu', 'CLONE_OPTION', value);
    }

    /** Puts blocks under each other. Returns the first one's id. */
    stack (...ids) {
        for (let i = 1; i < ids.length; i++) {
            this.blocks[ids[i - 1]].next = ids[i];
            this.blocks[ids[i]].parent = ids[i - 1];
        }
        return ids[0];
    }

    /** Like stack(), for the blocks of a whole script. */
    script (...ids) {
        Object.assign(this.blocks[ids[0]], {topLevel: true, x: 0, y: 0});
        return this.stack(...ids);
    }

    whenFlagClicked (...ids) {
        return this.script(this.block('event_whenflagclicked'), ...ids);
    }

    /** Makes a "run without screen refresh" custom block of these blocks and returns a call to it. */
    withoutRefresh (...ids) {
        const proccode = `fast ${this.count}`;
        const mutation = {
            tagName: 'mutation',
            children: [],
            proccode,
            argumentids: '[]',
            warp: 'true'
        };
        const prototype = this.block('procedures_prototype', {}, {}, true);
        this.blocks[prototype].mutation = {...mutation, argumentnames: '[]', argumentdefaults: '[]'};
        this.script(this.block('procedures_definition', {custom_block: [1, prototype]}), ...ids);
        const call = this.block('procedures_call');
        this.blocks[call].mutation = mutation;
        return call;
    }

    /** Adds text, or a reporter's value ({reporter: id}), to the log list. */
    log (value) {
        const item = value && value.reporter ? [3, value.reporter, [10, '']] : text(value);
        return this.block('data_addtolist', {ITEM: item}, {LIST: ['log', LOG_ID]});
    }

    /** < > that is always yes or always no. */
    question (answer) {
        return this.block('operator_equals', {OPERAND1: text('1'), OPERAND2: text(answer ? '1' : '2')});
    }

    variable () {
        return this.block('data_variable', {}, {VARIABLE: ['n', VARIABLE_ID]});
    }

    setVariable (value) {
        return this.block('data_setvariableto', {VALUE: text(value)}, {VARIABLE: ['n', VARIABLE_ID]});
    }

    changeVariable (value) {
        return this.block('data_changevariableby', {VALUE: number(value)}, {VARIABLE: ['n', VARIABLE_ID]});
    }

    /** < the variable = value > */
    variableIs (value) {
        return this.block('operator_equals', {OPERAND1: [3, this.variable(), [10, '']], OPERAND2: text(value)});
    }

    wait (seconds) {
        return this.block('control_wait', {DURATION: number(seconds)});
    }

    repeat (times, ...ids) {
        return this.block('control_repeat', {TIMES: number(times), SUBSTACK: inside(this.stack(...ids))});
    }

    createClone (of = '_myself_') {
        return this.block('control_create_clone_of', {CLONE_OPTION: this.cloneMenu(of)});
    }
}

const costume = name => ({
    name,
    assetId: 'cd21514d0531fdffb22204e0ec5ed84a',
    md5ext: 'cd21514d0531fdffb22204e0ec5ed84a.svg',
    dataFormat: 'svg',
    rotationCenterX: 0,
    rotationCenterY: 0
});

const sprite = (name, scripts = new Scripts(), {costumes = ['a', 'b'], layerOrder = 1} = {}) => ({
    isStage: false,
    name,
    variables: {},
    lists: {},
    broadcasts: {},
    blocks: scripts.blocks,
    comments: {},
    currentCostume: 0,
    costumes: costumes.map(costume),
    sounds: [],
    volume: 100,
    layerOrder,
    visible: true,
    x: 0,
    y: 0,
    size: 100,
    direction: 90,
    draggable: false,
    rotationStyle: 'all around'
});

/** A project with these sprites. The stage has the log list and one variable, "n". */
const project = (sprites, stageScripts = new Scripts()) => ({
    targets: [
        {
            isStage: true,
            name: 'Stage',
            variables: {[VARIABLE_ID]: ['n', 0]},
            lists: {[LOG_ID]: ['log', []]},
            broadcasts: {},
            blocks: stageScripts.blocks,
            comments: {},
            currentCostume: 0,
            costumes: [costume('backdrop1')],
            sounds: [],
            volume: 100,
            layerOrder: 0
        },
        ...sprites
    ],
    monitors: [],
    extensions: [],
    meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}
});

/** The ways a script can run. Every block has to do the same in all of them. */
const MODES = [
    {name: 'compiler on', compiler: true},
    {name: 'compiler off', compiler: false},
    // In the editor the compiler looks for loops that hang ("warp timer"), in the player not.
    {name: 'compiler on, warp timer on', compiler: true, warpTimer: true}
];

/** A VirtualMachine that knows our blocks, set up like the editor's, with the project loaded. */
const makeVM = async (projectData, {compiler = true, warpTimer = false} = {}) => {
    const vm = new VM();
    installOurBlocks(vm);
    vm.setCompilerOptions({enabled: compiler, warpTimer});
    vm.compileErrors = [];
    vm.runtime.on('COMPILE_ERROR', (target, error) => vm.compileErrors.push(error));
    vm.shouldCompile = compiler;
    await vm.loadProject(projectData);
    return vm;
};

/**
 * Fails when a script isn't running the way it should. Without the compiler's help a script
 * with our blocks would still work, but in the slow interpreter.
 */
const checkCompiled = vm => {
    assert.deepEqual(vm.compileErrors, [], 'every script compiled');
    for (const thread of vm.runtime.threads) {
        assert.equal(thread.isCompiled, vm.shouldCompile, 'the script runs in the right mode');
    }
};

/** Runs the VM for some frames, like the editor does 30 times a second. */
const runFrames = (vm, frames) => {
    for (let i = 0; i < frames; i++) {
        vm.runtime._step();
        checkCompiled(vm);
    }
};

/** Clicks the green flag and runs. */
const flagAndRun = (vm, frames = 5) => {
    vm.greenFlag();
    assert.ok(vm.runtime.threads.length > 0, 'something runs');
    checkCompiled(vm);
    runFrames(vm, frames);
};

/** What the scripts added to the log list, exactly as they are. */
const readLog = vm => vm.runtime.getTargetForStage().lookupVariableById(LOG_ID).value;

const clonesOf = (vm, name) => vm.runtime.targets.filter(t => !t.isOriginal && t.sprite.name === name);

export {
    LOG_ID,
    MODES,
    Scripts,
    VARIABLE_ID,
    clonesOf,
    flagAndRun,
    inside,
    makeVM,
    number,
    project,
    readLog,
    runFrames,
    sprite,
    text
};
