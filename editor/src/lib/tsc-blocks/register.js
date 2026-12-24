/**
 * @fileoverview
 * Small helpers that teach a scratch-vm VirtualMachine one of our own blocks.
 *
 * What a block does is one function. The harder part is TurboWarp's compiler, which turns
 * scripts into JavaScript: it only accepts blocks it knows, and one unknown block makes the
 * whole script quietly fall back to the much slower interpreter. So every helper here also
 * tells the compiler to run the block through its "compatibility layer".
 */

import BlockType from 'scratch-vm/src/extension-support/block-type.js';
// The compiler's list of built-in blocks that it runs through its "compatibility layer".
import compatBlocks from 'scratch-vm/src/compiler/compat-blocks.js';

// The compiler's lists are shared by every VM on the page, so add an opcode only once.
const addOnce = (list, opcode) => {
    if (!list.includes(opcode)) list.push(opcode);
};

/**
 * A block that does one thing, like "move 10 steps".
 * @param {VirtualMachine} vm the VM to teach
 * @param {string} opcode the block's opcode
 * @param {function(object, BlockUtility): void} run what the block does
 */
const addCommand = (vm, opcode, run) => {
    vm.runtime._primitives[opcode] = run;
    addOnce(compatBlocks.stacked, opcode);
};

/**
 * A block with a value, round or pointy, like "length of [apple]".
 * @param {VirtualMachine} vm the VM to teach
 * @param {string} opcode the block's opcode
 * @param {function(object, BlockUtility): *} run gives the block's value
 */
const addReporter = (vm, opcode, run) => {
    vm.runtime._primitives[opcode] = run;
    addOnce(compatBlocks.inputs, opcode);
};

/**
 * The compiler asks the VM's list of extension categories whether a block has branches.
 * Built-in blocks aren't in that list, so add a category for ours. Nobody should see it:
 * the palette takes a category called "control" as a replacement for the whole Control
 * category.
 * @param {Runtime} runtime the VM's runtime
 * @param {string} id the part of the opcodes before the first "_"
 * @returns {object} the category
 */
const hiddenCategory = (runtime, id) => {
    const existing = runtime._blockInfo.find(category => category.id === id);
    if (existing) return existing;

    const hidden = {
        id,
        name: id,
        // Never seen, but the VM logs an error for a category without colours.
        color1: '#000000',
        color2: '#000000',
        blocks: [],
        // The editor goes through these two for every category.
        menus: [],
        customFieldTypes: {}
    };
    runtime._blockInfo.push(hidden);

    const getBlocksXML = runtime.getBlocksXML;
    runtime.getBlocksXML = function (...args) {
        // One item for each category, in the same order.
        return getBlocksXML.apply(this, args).filter((_, index) => this._blockInfo[index] !== hidden);
    };
    return hidden;
};

/**
 * A block that runs the blocks inside it, or itself again, with util.startBranch().
 * @param {VirtualMachine} vm the VM to teach
 * @param {string} opcode the block's opcode
 * @param {function(object, BlockUtility): void} run picks the branch to run
 */
const addBranchingCommand = (vm, opcode, run) => {
    vm.runtime._primitives[opcode] = run;
    const split = opcode.indexOf('_');
    const category = hiddenCategory(vm.runtime, opcode.substring(0, split));
    const name = opcode.substring(split + 1);
    if (!category.blocks.some(block => block.info.opcode === name)) {
        category.blocks.push({
            info: {
                opcode: name,
                blockType: BlockType.CONDITIONAL,
                hideFromPalette: true
            },
            xml: ''
        });
    }
};

export {
    addCommand,
    addReporter,
    addBranchingCommand
};
