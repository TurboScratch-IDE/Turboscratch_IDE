/**
 * @fileoverview
 * The VM side of TurboScratch's "create clone of [ v] with costume [ v] at x: () y: ()" block.
 *
 * The block's look lives in lib/blocks.js and its place in the palette in lib/make-toolbox-xml.js.
 * This file teaches a scratch-vm VirtualMachine what the block does.
 */

import Cast from 'scratch-vm/src/util/cast.js';
// The compiler's list of built-in blocks that it runs through its "compatibility layer".
import compatBlocks from 'scratch-vm/src/compiler/compat-blocks.js';

/**
 * The block's opcode. Saved in every project that uses the block, so never change it.
 * It has to start with "control_": the .sb3 loader treats any other prefix it doesn't
 * know as an extension and fails to load the project when it can't find one by that name.
 */
const CLONE_WITH_OPCODE = 'control_create_clone_with';

/**
 * Switch a fresh clone to a costume, the way "switch costume to" reads its input:
 * a costume name first, a number means "costume number", and an unknown name changes nothing.
 * @param {RenderedTarget} clone the new clone
 * @param {*} requested what's in the block's costume slot
 */
const switchCloneCostume = function (clone, requested) {
    // A project file can be missing the input. "switch costume to" would crash on that.
    if (requested === null || typeof requested === 'undefined') return;
    const count = clone.sprite.costumes.length;
    if (count === 0) return;

    const switchToNumber = number => {
        let index = Math.round(number - 1);
        // Same as the VM's setCostume(): Infinity and NaN mean the first costume.
        if (!Number.isFinite(index)) index = 0;
        // Wrap with % ourselves because the VM's wrapClamp() rounds huge numbers wrong
        // (1e17 gives costume -8), and the renderer crashes on a costume that doesn't exist.
        index = ((index % count) + count) % count;
        clone.setCostume(index);
    };

    if (typeof requested === 'number') {
        // A number from a reporter is always a costume number, like in "switch costume to".
        switchToNumber(requested);
        return;
    }
    const name = requested.toString();
    const index = clone.getCostumeIndexByName(name);
    if (index !== -1) {
        clone.setCostume(index);
    } else if (name === 'next costume') {
        clone.setCostume(clone.currentCostume + 1);
    } else if (name === 'previous costume') {
        clone.setCostume(clone.currentCostume - 1);
    } else if (!(isNaN(requested) || Cast.isWhiteSpace(requested))) {
        // Text like "2" that isn't a costume's name means costume number 2.
        switchToNumber(Number(requested));
    }
};

/**
 * Run the block once.
 * @param {Runtime} runtime the VM's runtime
 * @param {object} args the block's inputs: CLONE_OPTION, COSTUME, X, Y
 * @param {Target} target the sprite or stage running the block
 */
const createCloneWith = function (runtime, args, target) {
    // Which sprite to copy works exactly like "create clone of".
    const cloneOption = Cast.toString(args.CLONE_OPTION);
    const original = cloneOption === '_myself_' ? target : runtime.getSpriteTargetByName(cloneOption);
    if (!original) return;

    // makeClone() says no when the clone limit is reached or when asked to copy the stage.
    const clone = original.makeClone();
    if (!clone) return;
    runtime.addTarget(clone);
    clone.goBehindOther(original);

    // makeClone() already queued the clone's "when I start as a clone" scripts, but
    // queued scripts only run after this block is done. So setting the costume and
    // position here means those scripts see them from their very first block.
    // Costume first: keeping the clone on the stage depends on the costume's size.
    switchCloneCostume(clone, args.COSTUME);
    // Same as "go to x: y:", which also keeps the sprite on the stage. "true" tells the
    // pen it's not a real move: a clone with its pen down shouldn't draw a line from
    // the sprite it was copied from to the spot where it appears.
    clone.setXY(Cast.toNumber(args.X), Cast.toNumber(args.Y), true);
};

/**
 * Teach a VirtualMachine the block. Safe to call more than once.
 * @param {VirtualMachine} vm the VM the editor uses
 */
const installCloneWithBlock = function (vm) {
    const runtime = vm.runtime;
    runtime._primitives[CLONE_WITH_OPCODE] = (args, util) => createCloneWith(runtime, args, util.target);

    // TurboWarp compiles scripts to JavaScript. The compiler only accepts blocks it knows,
    // and without this a script using the block would quietly fall back to the slower
    // interpreter. The list is shared by every VM on the page, so add the opcode once.
    if (!compatBlocks.stacked.includes(CLONE_WITH_OPCODE)) {
        compatBlocks.stacked.push(CLONE_WITH_OPCODE);
    }
};

export {
    CLONE_WITH_OPCODE,
    installCloneWithBlock
};
