/**
 * @fileoverview
 * The VM side of TurboScratch's own Control blocks.
 *
 * How the blocks look is in lib/blocks.js and their place in the palette in
 * lib/make-toolbox-xml.js. The opcodes are saved in projects, so never change them. They have
 * to start with "control_": the .sb3 loader takes any prefix it doesn't know for an extension.
 */

import Cast from 'scratch-vm/src/util/cast.js';
import {addBranchingCommand, addCommand, addReporter} from './register';

const IF_ELSE_IF_ELSE_OPCODE = 'control_if_else_if_else';
const WAIT_UNTIL_OR_SECONDS_OPCODE = 'control_wait_until_or_seconds';
const DELETE_CLONES_OF_OPCODE = 'control_delete_clones_of';
const NUMBER_OF_CLONES_OF_OPCODE = 'control_number_of_clones_of';

/** How long a script may run without a break, in milliseconds. Same as the VM's own limit. */
const STUCK_TIME = 500;

/**
 * "if < > then / else if < > then / else".
 * Like every block, it gets the answers to all its questions before it starts, so the second
 * question is also asked when the first answer is yes.
 * @param {object} args the block's inputs
 * @param {BlockUtility} util the block's connection to the VM
 */
const ifElseIfElse = function (args, util) {
    // Runs one branch, once. The compiler can call this again after the branch: when the
    // block is the last one in a loop and its branch ends with a block like "play sound until
    // done", the compiler's shortcut to "the next round of the loop" lands here instead.
    // (Then the questions were asked one more time, which only shows when a question is a
    // custom block that changes something.)
    if (util.stackFrame.pickedBranch) return;
    util.stackFrame.pickedBranch = true;

    if (Cast.toBoolean(args.CONDITION)) {
        util.startBranch(1, false);
    } else if (Cast.toBoolean(args.CONDITION2)) {
        util.startBranch(2, false);
    } else {
        util.startBranch(3, false);
    }
};

/**
 * "wait until < > or ( ) seconds".
 * It works like a loop with nothing in it, because only a loop gets a fresh answer to its
 * question every round when the script is compiled.
 * @param {object} args the block's inputs
 * @param {BlockUtility} util the block's connection to the VM
 */
const waitUntilOrSeconds = function (args, util) {
    if (util.stackTimerNeedsInit()) {
        // The seconds count from the start, like in "wait ( ) seconds".
        util.startStackTimer(Math.max(0, 1000 * Cast.toNumber(args.DURATION)));
    }
    if (Cast.toBoolean(args.CONDITION) || util.stackTimerFinished()) return;

    if (util.sequencer.timer.timeElapsed() > STUCK_TIME) {
        // Inside "run without screen refresh" loops don't take breaks. But the clock and
        // the other scripts only go on in a break, so without one this would wait forever.
        util.yield();
        return;
    }
    util.startBranch(1, true);
};

/**
 * Finds the sprite chosen in a clone menu, the way "create clone of" does.
 * @param {*} option what's in the block's menu slot
 * @param {BlockUtility} util the block's connection to the VM
 * @returns {?Sprite} what the sprite and its clones share, or null when there's no such sprite
 */
const spriteFromMenu = function (option, util) {
    const name = Cast.toString(option);
    const target = name === '_myself_' ? util.target : util.runtime.getSpriteTargetByName(name);
    return target ? target.sprite : null;
};

const clonesOf = sprite => (sprite ? sprite.clones.filter(target => !target.isOriginal) : []);

/**
 * "delete all clones of [sprite]". When a clone deletes them all, it's gone too.
 * @param {object} args the block's inputs
 * @param {BlockUtility} util the block's connection to the VM
 */
const deleteClonesOf = function (args, util) {
    const runtime = util.runtime;
    for (const clone of clonesOf(spriteFromMenu(args.CLONE_OPTION, util))) {
        // Same as "delete this clone".
        runtime.disposeTarget(clone);
        runtime.stopForTarget(clone);
    }
};

/**
 * "number of clones of [sprite]". The sprite itself doesn't count.
 * @param {object} args the block's inputs
 * @param {BlockUtility} util the block's connection to the VM
 * @returns {number} how many there are now
 */
const numberOfClonesOf = (args, util) => clonesOf(spriteFromMenu(args.CLONE_OPTION, util)).length;

/**
 * Scratch's hidden "for each [variable] in ( )" already works. Only trying it out in the
 * palette is a problem: it shows a variable that doesn't exist until you drag the block out,
 * and running it would make a variable that the editor and a collaboration room don't know
 * about. There is nothing inside the block there, so skip it: nobody can see the difference.
 * @param {Runtime} runtime the VM's runtime
 */
const dontRunForEachInPalette = function (runtime) {
    if (runtime.tscSkipsForEachInPalette) return;
    runtime.tscSkipsForEachInPalette = true;
    const toggleScript = runtime.toggleScript;
    runtime.toggleScript = function (topBlockId, ...args) {
        const paletteBlock = this.flyoutBlocks.getBlock(topBlockId);
        if (paletteBlock && paletteBlock.opcode === 'control_for_each') return;
        return toggleScript.call(this, topBlockId, ...args);
    };
};

/**
 * @param {VirtualMachine} vm the VM to teach the blocks
 */
const installControlBlocks = function (vm) {
    addBranchingCommand(vm, IF_ELSE_IF_ELSE_OPCODE, ifElseIfElse);
    addBranchingCommand(vm, WAIT_UNTIL_OR_SECONDS_OPCODE, waitUntilOrSeconds);
    addCommand(vm, DELETE_CLONES_OF_OPCODE, deleteClonesOf);
    addReporter(vm, NUMBER_OF_CLONES_OF_OPCODE, numberOfClonesOf);
    dontRunForEachInPalette(vm.runtime);
};

export {
    IF_ELSE_IF_ELSE_OPCODE,
    WAIT_UNTIL_OR_SECONDS_OPCODE,
    DELETE_CLONES_OF_OPCODE,
    NUMBER_OF_CLONES_OF_OPCODE,
    installControlBlocks
};
