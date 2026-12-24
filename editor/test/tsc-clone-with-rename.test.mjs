/**
 * @fileoverview
 * Tests that renaming a costume updates "create clone of [Ghost] with costume [costume2]" in
 * every sprite, and only when the block means that costume. Also in a collaboration room.
 */

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {saveFullProject} from '../src/lib/tsc-collab/full-sb3.js';
import VMSync from '../src/lib/tsc-collab/vm-sync.js';
import {MODES, Scripts, clonesOf, flagAndRun, makeVM, number, project, sprite} from './tsc-blocks-helper.mjs';

const cloneWith = (s, of, costume) => {
    const costumeMenu = s.menu('looks_costume', 'COSTUME', costume);
    return s.block('control_create_clone_with', {
        CLONE_OPTION: of.reporter ? [3, of.reporter, s.cloneMenu('Ghost')[1]] : s.cloneMenu(of),
        COSTUME: costumeMenu,
        X: number(0),
        Y: number(0)
    });
};

const switchCostume = (s, costume) => s.block('looks_switchcostumeto', {
    COSTUME: s.menu('looks_costume', 'COSTUME', costume)
});

/**
 * Hero and Ghost both have a "red" and a "blue" costume. All scripts use "blue": Hero's own,
 * Ghost's, the one of a sprite that's gone, and one where a reporter picks the sprite.
 */
const makeProject = () => {
    const hero = new Scripts();
    hero.whenFlagClicked(
        cloneWith(hero, 'Ghost', 'blue'),
        cloneWith(hero, '_myself_', 'blue'),
        cloneWith(hero, 'Nobody', 'blue'),
        cloneWith(hero, {reporter: hero.block('operator_join', {
            STRING1: [1, [10, 'Gho']], STRING2: [1, [10, 'st']]
        })}, 'blue'),
        switchCostume(hero, 'blue')
    );
    const ghost = new Scripts();
    ghost.script(
        cloneWith(ghost, 'Hero', 'blue'),
        cloneWith(ghost, '_myself_', 'blue'),
        switchCostume(ghost, 'blue')
    );
    const stage = new Scripts();
    stage.script(cloneWith(stage, 'Ghost', 'blue'), cloneWith(stage, 'Hero', 'blue'));
    const costumes = ['red', 'blue'];
    return project([sprite('Hero', hero, {costumes}), sprite('Ghost', ghost, {costumes})], stage);
};

/** The costume in each block, in the order of the scripts. */
const costumesIn = (vm, name) => {
    const target = name === 'Stage' ? vm.runtime.getTargetForStage() : vm.runtime.getSpriteTargetByName(name);
    const {blocks} = target;
    const costumes = [];
    let id = blocks.getScripts()[0];
    while (id) {
        const block = blocks.getBlock(id);
        if (block.inputs.COSTUME) costumes.push(blocks.getBlock(block.inputs.COSTUME.shadow).fields.COSTUME.value);
        id = block.next;
    }
    return costumes;
};

const select = (vm, name) => vm.setEditingTarget(vm.runtime.getSpriteTargetByName(name).id);

for (const mode of MODES) {
    test(`renaming Ghost's costume updates the blocks that clone Ghost (${mode.name})`, async () => {
        const vm = await makeVM(makeProject(), mode);
        // The scripts already ran once, so the VM remembers them with the old name.
        flagAndRun(vm);
        vm.stopAll();

        select(vm, 'Ghost');
        vm.renameCostume(1, 'spooky');
        assert.deepEqual(costumesIn(vm, 'Hero'), ['spooky', 'blue', 'blue', 'blue', 'blue']);
        assert.deepEqual(costumesIn(vm, 'Ghost'), ['blue', 'spooky', 'spooky']);
        assert.deepEqual(costumesIn(vm, 'Stage'), ['spooky', 'blue']);

        flagAndRun(vm);
        const clone = clonesOf(vm, 'Ghost')[0];
        assert.equal(clone.getCostumes()[clone.currentCostume].name, 'spooky');
        vm.quit();
    });

    test(`renaming the selected sprite's costume leaves Ghost's costume alone (${mode.name})`, async () => {
        const vm = await makeVM(makeProject(), mode);
        flagAndRun(vm);
        vm.stopAll();

        select(vm, 'Hero');
        vm.renameCostume(1, 'sky');
        // With a reporter in the sprite slot the menu shows Hero's own costumes.
        assert.deepEqual(costumesIn(vm, 'Hero'), ['blue', 'sky', 'blue', 'sky', 'sky']);
        assert.deepEqual(costumesIn(vm, 'Ghost'), ['sky', 'blue', 'blue']);
        assert.deepEqual(costumesIn(vm, 'Stage'), ['blue', 'sky']);

        flagAndRun(vm);
        const [ghost] = clonesOf(vm, 'Ghost');
        assert.equal(ghost.getCostumes()[ghost.currentCostume].name, 'blue');
        const [hero] = clonesOf(vm, 'Hero');
        assert.equal(hero.getCostumes()[hero.currentCostume].name, 'sky');
        vm.quit();
    });
}

test('the name that is really given counts, and other names stay', async () => {
    const vm = await makeVM(makeProject());
    select(vm, 'Ghost');
    // "red" is taken, so the costume becomes "red2".
    vm.renameCostume(1, 'red');
    assert.equal(vm.editingTarget.getCostumes()[1].name, 'red2');
    assert.deepEqual(costumesIn(vm, 'Hero'), ['red2', 'blue', 'blue', 'blue', 'blue']);
    vm.renameCostume(0, 'pink');
    assert.deepEqual(costumesIn(vm, 'Hero'), ['red2', 'blue', 'blue', 'blue', 'blue']);
    assert.deepEqual(costumesIn(vm, 'Stage'), ['red2', 'blue']);
    vm.quit();
});

test('renaming a backdrop doesn\'t touch costumes', async () => {
    const vm = await makeVM(makeProject());
    vm.setEditingTarget(vm.runtime.getTargetForStage().id);
    vm.renameCostume(0, 'blue');
    vm.renameCostume(0, 'sky');
    assert.equal(vm.editingTarget.getCostumes()[0].name, 'sky');
    assert.deepEqual(costumesIn(vm, 'Hero'), ['blue', 'blue', 'blue', 'blue', 'blue']);
    assert.deepEqual(costumesIn(vm, 'Stage'), ['blue', 'blue']);
    vm.quit();
});

test('everyone in a collaboration room ends up with the same blocks', async () => {
    const mine = await makeVM(makeProject());
    // Without this the VM can't put the costumes in the file.
    mine.serializeAssets = () => [];
    const file = await saveFullProject(mine);
    const theirs = await makeVM(file);

    const ops = [];
    const sender = new VMSync(mine, op => ops.push(JSON.parse(JSON.stringify(op))));
    const receiver = new VMSync(theirs, () => {});
    assert.equal(sender.fingerprintText(), receiver.fingerprintText(), 'they start the same');

    sender.install();
    sender.setCapturing(true);
    try {
        // The other person is looking at Hero all the time.
        select(theirs, 'Hero');
        select(mine, 'Ghost');
        mine.renameCostume(1, 'spooky');
        select(mine, 'Hero');
        mine.renameCostume(1, 'sky');
        select(mine, 'Ghost');
        mine.renameCostume(0, 'spooky');
        await sender.outgoing;
    } finally {
        sender.setCapturing(false);
        sender.uninstall();
    }
    assert.deepEqual(ops.map(op => [op.method, op.target.name]), [
        ['renameCostume', 'Ghost'], ['renameCostume', 'Hero'], ['renameCostume', 'Ghost']
    ]);
    for (const op of ops) await receiver.applyRemote(op, 'Friend');

    for (const vm of [mine, theirs]) {
        assert.deepEqual(costumesIn(vm, 'Hero'), ['spooky', 'sky', 'blue', 'sky', 'sky']);
        assert.deepEqual(costumesIn(vm, 'Ghost'), ['sky', 'spooky', 'spooky']);
        assert.deepEqual(costumesIn(vm, 'Stage'), ['spooky', 'sky']);
    }
    assert.equal(theirs.editingTarget.getName(), 'Hero', 'their own view stays where it was');
    assert.equal(sender.fingerprintText(), receiver.fingerprintText());
    mine.quit();
    theirs.quit();
});
