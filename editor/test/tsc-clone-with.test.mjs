/**
 * @fileoverview
 * Tests for TurboScratch's "create clone of [ v] with costume [ v] at x: () y: ()" block.
 * Each test loads a small project into a real scratch-vm (it runs fine without a browser)
 * and runs it a few frames, once with TurboWarp's compiler on and once with it off.
 */

import {test} from 'node:test';
import assert from 'node:assert/strict';
import VM from 'scratch-vm';
import vmLog from 'scratch-vm/src/util/log.js';
import {CLONE_WITH_OPCODE, installCloneWithBlock} from '../src/lib/tsc-blocks/clone-with.js';

// The test projects have no image files and nothing to draw with, and the VM warns
// about that for every costume.
const realWarn = vmLog.warn;
vmLog.warn = (...args) => {
    if (typeof args[0] === 'string' && /^No (storage|rendering) module present/.test(args[0])) return;
    realWarn(...args);
};

const LOG_ID = 'log-list';

/** A number typed into a block's round slot. */
const number = value => [1, [4, String(value)]];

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

    /** Stacks blocks under each other; the first one is the script's top block. Returns its id. */
    script (...ids) {
        const top = this.blocks[ids[0]];
        top.topLevel = true;
        top.x = 0;
        top.y = 0;
        for (let i = 1; i < ids.length; i++) {
            this.blocks[ids[i - 1]].next = ids[i];
            this.blocks[ids[i]].parent = ids[i - 1];
        }
        return ids[0];
    }

    /** A reporter that gives a number, not text: (a + b). */
    sum (a, b) {
        return this.block('operator_add', {NUM1: number(a), NUM2: number(b)});
    }

    /**
     * The new block. costume is the dropdown's text, or {reporter: id} for a block dropped on it.
     * Without "of" it clones "myself".
     */
    cloneWith ({of = '_myself_', costume, x = 0, y = 0}) {
        const costumeInput = typeof costume === 'string' ?
            this.menu('looks_costume', 'COSTUME', costume) :
            [3, costume.reporter, this.menu('looks_costume', 'COSTUME', 'a')[1]];
        return this.block(CLONE_WITH_OPCODE, {
            CLONE_OPTION: this.menu('control_create_clone_of_menu', 'CLONE_OPTION', of),
            COSTUME: costumeInput,
            X: number(x),
            Y: number(y)
        });
    }

    addToLog (reporterId) {
        return this.block('data_addtolist', {ITEM: [3, reporterId, [10, '']]}, {LIST: ['log', LOG_ID]});
    }

    /** "when I start as a clone": write my costume name, x and y into the log list. */
    logWhenStartingAsClone () {
        return this.script(
            this.block('control_start_as_clone'),
            this.addToLog(this.block('looks_costumenumbername', {}, {NUMBER_NAME: ['name', null]})),
            this.addToLog(this.block('motion_xposition')),
            this.addToLog(this.block('motion_yposition'))
        );
    }

    /** "when green flag clicked" with the given blocks under it. */
    whenFlagClicked (...ids) {
        return this.script(this.block('event_whenflagclicked'), ...ids);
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

const sprite = (name, scripts, {costumes = ['a', 'b'], currentCostume = 0, x = 0, y = 0} = {}) => ({
    isStage: false,
    name,
    variables: {},
    lists: {},
    broadcasts: {},
    blocks: scripts.blocks,
    comments: {},
    currentCostume,
    costumes: costumes.map(costume),
    sounds: [],
    volume: 100,
    layerOrder: 1,
    visible: true,
    x,
    y,
    size: 100,
    direction: 90,
    draggable: false,
    rotationStyle: 'all around'
});

/** A project with these sprites. The stage keeps the log list that clones write into. */
const project = (sprites, stageScripts = new Scripts()) => ({
    targets: [
        {
            isStage: true,
            name: 'Stage',
            variables: {},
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

/**
 * Stands in for scratch-render, the part of the editor that draws the stage. It keeps
 * sprites within 100 steps of the middle and remembers what it was asked to do.
 */
const fakeStage = () => {
    const stage = {fenced: [], penLines: []};
    const skins = {};
    let drawables = 0;
    const known = {
        createDrawable: () => ++drawables,
        createPenSkin: () => 1,
        setDrawableOrder: () => 0,
        updateDrawableSkinId: (drawableID, skinId) => {
            skins[drawableID] = skinId;
        },
        getFencedPositionOfDrawable: (drawableID, [x, y]) => {
            stage.fenced.push({skin: skins[drawableID], x, y});
            const keepOn = n => Math.max(-100, Math.min(100, n));
            return [keepOn(x), keepOn(y)];
        },
        penLine: (penSkinId, attributes, x0, y0, x1, y1) => stage.penLines.push([x0, y0, x1, y1])
    };
    // Everything else the VM asks for does nothing.
    stage.renderer = new Proxy(known, {
        get: (obj, key) => {
            if (key in obj) return obj[key];
            if (key === 'then' || typeof key === 'symbol') return;
            return () => {};
        }
    });
    // Without image files no costume gets a picture to draw, so make up one per costume.
    stage.giveCostumesSkins = vm => {
        for (const target of vm.runtime.targets) {
            for (const targetCostume of target.getCostumes()) {
                targetCostume.skinId = `skin of ${targetCostume.name}`;
            }
        }
    };
    return stage;
};

/** A VirtualMachine that knows the block, set up like the editor's. */
const makeVM = async (projectData, {compiler, renderer}) => {
    const vm = new VM();
    installCloneWithBlock(vm);
    vm.setCompilerOptions({enabled: compiler});
    if (renderer) vm.attachRenderer(renderer);
    const compileErrors = [];
    vm.runtime.on('COMPILE_ERROR', (target, error) => compileErrors.push(error));
    await vm.loadProject(projectData);
    return {vm, compileErrors};
};

/** Runs the VM for some frames, like the editor does 30 times a second. */
const runFrames = (vm, frames) => {
    for (let i = 0; i < frames; i++) {
        vm.runtime._step();
    }
};

/** What the clones wrote when they started: [{costume, x, y}, ...]. */
const readLog = vm => {
    const items = vm.runtime.getTargetForStage().lookupVariableById(LOG_ID).value;
    const starts = [];
    for (let i = 0; i < items.length; i += 3) {
        starts.push({costume: String(items[i]), x: Number(items[i + 1]), y: Number(items[i + 2])});
    }
    return starts;
};

const clonesOf = (vm, name) => vm.runtime.targets.filter(t => !t.isOriginal && t.sprite.name === name);

/** Clicks the green flag and runs, then checks the compiler took every script. */
const flagAndRun = async (projectData, {compiler, frames = 5, before, renderer}) => {
    const {vm, compileErrors} = await makeVM(projectData, {compiler, renderer});
    if (before) await before(vm);
    vm.greenFlag();
    runFrames(vm, frames);
    // Without the compiler's help a script with the block would be run by the slow
    // interpreter instead, and the compiler reports that as an error.
    assert.deepEqual(compileErrors, [], 'every script compiled');
    if (compiler) {
        for (const target of vm.runtime.targets.filter(t => t.isOriginal)) {
            for (const topId of target.blocks.getScripts()) {
                const cached = target.blocks.getCachedCompileResult(topId);
                if (cached) assert.equal(cached.success, true, `${target.getName()}'s script compiled`);
            }
        }
    }
    return vm;
};

/** Hero: when flag clicked, create clone of myself with costume b at x: 50 y: -20. */
const heroProject = () => {
    const hero = new Scripts();
    hero.whenFlagClicked(hero.cloneWith({costume: 'b', x: 50, y: -20}));
    hero.logWhenStartingAsClone();
    return project([sprite('Hero', hero, {x: 10, y: 10})]);
};

const heroProjectWith = hero => project([sprite('Hero', hero)]);

for (const compiler of [true, false]) {
    const mode = compiler ? 'compiler on' : 'compiler off';

    test(`the clone has its costume and position when its clone script starts (${mode})`, async () => {
        const vm = await flagAndRun(heroProject(), {compiler});
        assert.deepEqual(readLog(vm), [{costume: 'b', x: 50, y: -20}]);

        const [clone] = clonesOf(vm, 'Hero');
        assert.equal(clonesOf(vm, 'Hero').length, 1);
        assert.equal(clone.getCostumes()[clone.currentCostume].name, 'b');
        assert.deepEqual([clone.x, clone.y], [50, -20]);

        // The sprite it was copied from stays the way it was.
        const hero = vm.runtime.getSpriteTargetByName('Hero');
        assert.equal(hero.currentCostume, 0);
        assert.deepEqual([hero.x, hero.y], [10, 10]);
        vm.quit();
    });

    test(`clicking the block on its own also works (${mode})`, async () => {
        const hero = new Scripts();
        const lone = hero.script(hero.cloneWith({costume: 'b', x: -7, y: 8}));
        hero.logWhenStartingAsClone();
        const {vm, compileErrors} = await makeVM(project([sprite('Hero', hero)]), {compiler});
        const target = vm.runtime.getSpriteTargetByName('Hero');
        vm.runtime.toggleScript(lone, {target, stackClick: true});
        runFrames(vm, 3);
        assert.deepEqual(compileErrors, []);
        assert.deepEqual(readLog(vm), [{costume: 'b', x: -7, y: 8}]);
        vm.quit();
    });

    test(`another sprite can be cloned by name, also from the stage (${mode})`, async () => {
        const hero = new Scripts();
        hero.whenFlagClicked(hero.cloneWith({of: 'Ghost', costume: 'ghost2', x: 100, y: 50}));
        const ghost = new Scripts();
        ghost.logWhenStartingAsClone();
        const stage = new Scripts();
        // The stage can't clone itself: this one does nothing.
        stage.whenFlagClicked(
            stage.cloneWith({costume: 'ghost1', x: 1, y: 1}),
            stage.cloneWith({of: 'Ghost', costume: 'ghost1', x: -100, y: 30})
        );
        const vm = await flagAndRun(project([
            sprite('Hero', hero),
            sprite('Ghost', ghost, {costumes: ['ghost1', 'ghost2'], x: 5, y: 5})
        ], stage), {compiler});

        const starts = readLog(vm).sort((p, q) => p.x - q.x);
        assert.deepEqual(starts, [
            {costume: 'ghost1', x: -100, y: 30},
            {costume: 'ghost2', x: 100, y: 50}
        ]);
        assert.equal(clonesOf(vm, 'Ghost').length, 2);
        assert.equal(clonesOf(vm, 'Hero').length, 0);
        vm.quit();
    });

    test(`a costume can be picked by number (${mode})`, async () => {
        const hero = new Scripts();
        hero.whenFlagClicked(
            // A number from a reporter is a costume number: 1 + 1 = costume #2.
            hero.cloneWith({costume: {reporter: hero.sum(1, 1)}, x: 1}),
            // Text that is no costume's name but is a number counts as a number too.
            hero.cloneWith({costume: '3', x: 2}),
            // A costume called "1" wins over costume number 1 when it's text...
            hero.cloneWith({costume: '1', x: 3}),
            // ...but not when it's a number.
            hero.cloneWith({costume: {reporter: hero.sum(1, 0)}, x: 4}),
            // Numbers past the end wrap around, like "switch costume to": 5 of 3 is #2.
            hero.cloneWith({costume: {reporter: hero.sum(5, 0)}, x: 5})
        );
        hero.logWhenStartingAsClone();
        const vm = await flagAndRun(project([sprite('Hero', hero, {costumes: ['a', 'b', '1']})]), {compiler});
        const byX = readLog(vm).sort((p, q) => p.x - q.x);
        assert.deepEqual(byX.map(start => start.costume), ['b', '1', '1', 'a', 'b']);
        vm.quit();
    });

    test(`an unknown costume name keeps the costume it was copied with (${mode})`, async () => {
        const hero = new Scripts();
        hero.whenFlagClicked(
            hero.cloneWith({costume: 'no such costume', x: 1}),
            hero.cloneWith({costume: '', x: 2}),
            hero.cloneWith({costume: '   ', x: 3})
        );
        hero.logWhenStartingAsClone();
        // Hero itself wears costume b (number 1 counted from 0).
        const vm = await flagAndRun(project([sprite('Hero', hero, {currentCostume: 1})]), {compiler});
        assert.deepEqual(readLog(vm).map(start => start.costume), ['b', 'b', 'b']);
        vm.quit();
    });

    test(`the clone limit still counts (${mode})`, async () => {
        const hero = new Scripts();
        hero.whenFlagClicked(
            hero.block('control_repeat', {
                TIMES: [1, [6, '20']],
                SUBSTACK: [2, hero.cloneWith({costume: 'b', x: 3, y: 4})]
            })
        );
        hero.logWhenStartingAsClone();
        const vm = await flagAndRun(heroProjectWith(hero), {
            compiler,
            frames: 40,
            before: v => v.setRuntimeOptions({maxClones: 5})
        });
        assert.equal(clonesOf(vm, 'Hero').length, 5);
        assert.equal(readLog(vm).length, 5);
        vm.quit();
    });

    test(`the clone is kept on the stage, using its new costume, and draws no pen line (${mode})`, async () => {
        const hero = new Scripts();
        hero.whenFlagClicked(
            hero.block('pen_penDown'),
            hero.cloneWith({costume: 'b', x: 500, y: 20})
        );
        hero.logWhenStartingAsClone();
        const projectData = {...heroProjectWith(hero), extensions: ['pen']};
        const stage = fakeStage();
        // With a renderer the VM checks whether the page is hidden before drawing.
        globalThis.document = {hidden: true};
        try {
            const vm = await flagAndRun(projectData, {
                compiler,
                renderer: stage.renderer,
                before: stage.giveCostumesSkins
            });
            // Like "go to x: 500 y: 20": kept on the stage, and its clone script sees that.
            assert.deepEqual(readLog(vm), [{costume: 'b', x: 100, y: 20}]);
            // The stage was asked once, and costume b was on by then, so a big or small
            // costume is kept on the stage by its own size.
            assert.deepEqual(stage.fenced, [{skin: 'skin of b', x: 500, y: 20}]);
            // Hero's pen is down and the clone copies that, but appearing somewhere isn't
            // moving there: no line from Hero to the clone.
            assert.deepEqual(stage.penLines, []);
            vm.quit();
        } finally {
            delete globalThis.document;
        }
    });

    test(`odd numbers don't crash (${mode})`, async () => {
        const hero = new Scripts();
        hero.whenFlagClicked(
            hero.cloneWith({costume: {reporter: hero.sum('9e30', 0)}, x: 'Infinity', y: 'NaN'}),
            hero.cloneWith({costume: {reporter: hero.sum('-1e308', 0)}, x: '1e400', y: '-Infinity'}),
            hero.cloneWith({costume: 'Infinity', x: 'hello', y: ''})
        );
        hero.logWhenStartingAsClone();
        const vm = await flagAndRun(project([sprite('Hero', hero, {costumes: ['a', 'b', 'c']})]), {compiler});
        const clones = clonesOf(vm, 'Hero');
        assert.equal(clones.length, 3);
        for (const clone of clones) {
            // Always a real costume. (The VM's own wrapping would make 9e30 a costume
            // number past the end, which crashes the renderer.)
            assert.ok(Number.isInteger(clone.currentCostume), 'costume is a whole number');
            assert.ok(clone.currentCostume >= 0 && clone.currentCostume < 3, 'costume exists');
        }
        // Like "go to x: y:": text that isn't a number is 0, and with no stage around
        // to keep the clone on (no renderer here) Infinity stays Infinity.
        assert.deepEqual(clones.map(c => [c.x, c.y]), [[Infinity, 0], [Infinity, -Infinity], [0, 0]]);
        // "Infinity" as a costume is the first costume, like "switch costume to".
        assert.equal(clones[2].currentCostume, 0);
        vm.quit();
    });
}


test('the block survives saving and loading the project', async () => {
    const first = await flagAndRun(heroProject(), {compiler: true});
    const saved = JSON.parse(first.toJSON());
    first.quit();
    // The log list is saved too: empty it so the runs below start from nothing.
    saved.targets[0].lists[LOG_ID][1] = [];

    const heroJSON = saved.targets.find(t => t.name === 'Hero');
    const block = Object.values(heroJSON.blocks).find(b => b.opcode === CLONE_WITH_OPCODE);
    assert.ok(block, 'the block was saved');
    assert.deepEqual(Object.keys(block.inputs).sort(), ['CLONE_OPTION', 'COSTUME', 'X', 'Y']);
    assert.deepEqual(block.inputs.X, [1, [4, '50']]);
    // "control_" means it's a built-in block, not an extension the loader would look for.
    assert.deepEqual(saved.extensions, []);

    for (const compiler of [true, false]) {
        const vm = await flagAndRun(saved, {compiler});
        assert.deepEqual(readLog(vm), [{costume: 'b', x: 50, y: -20}]);
        vm.quit();
    }
});

test('a duplicated sprite keeps a working block', async () => {
    const vm = await flagAndRun(heroProject(), {
        compiler: true,
        frames: 0,
        before: async v => {
            const hero = v.runtime.getSpriteTargetByName('Hero');
            // Duplicating copies each costume's image, which the editor would have loaded.
            for (const heroCostume of hero.getCostumes()) {
                heroCostume.asset = {assetId: heroCostume.assetId};
            }
            await v.duplicateSprite(hero.id);
        }
    });
    runFrames(vm, 5);
    assert.ok(vm.runtime.getSpriteTargetByName('Hero2'), 'the copy exists');
    assert.deepEqual(readLog(vm), [{costume: 'b', x: 50, y: -20}, {costume: 'b', x: 50, y: -20}]);
    assert.equal(clonesOf(vm, 'Hero2').length, 1);
    vm.quit();
});

test('the block works after being dragged to another sprite', async () => {
    const hero = new Scripts();
    hero.whenFlagClicked(hero.cloneWith({costume: 'b', x: 12, y: 34}));
    const other = new Scripts();
    other.logWhenStartingAsClone();
    const {vm, compileErrors} = await makeVM(project([sprite('Hero', hero), sprite('Other', other)]), {
        compiler: true
    });
    const heroTarget = vm.runtime.getSpriteTargetByName('Hero');
    const otherTarget = vm.runtime.getSpriteTargetByName('Other');
    // Dropping a script on another sprite in the sprite list shares a copy of its blocks.
    const blocks = JSON.parse(JSON.stringify(Object.values(heroTarget.blocks._blocks)));
    await vm.shareBlocksToTarget(blocks, otherTarget.id, heroTarget.id);

    vm.greenFlag();
    runFrames(vm, 5);
    assert.deepEqual(compileErrors, []);
    // Hero's own script still makes a clone of Hero, which has nothing to write in the log.
    assert.deepEqual(readLog(vm), [{costume: 'b', x: 12, y: 34}]);
    assert.equal(clonesOf(vm, 'Other').length, 1);
    assert.equal(clonesOf(vm, 'Hero').length, 1);
    vm.quit();
});

test('installing twice is harmless', async () => {
    const {vm} = await makeVM(heroProject(), {compiler: true});
    installCloneWithBlock(vm);
    vm.greenFlag();
    runFrames(vm, 5);
    assert.equal(readLog(vm).length, 1);
    vm.quit();
});
