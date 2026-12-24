/**
 * @fileoverview
 * The VM side of TurboScratch's own Looks blocks: which sprite is in front of which.
 *
 * How the blocks look is in lib/blocks.js and their place in the palette in
 * lib/make-toolbox-xml.js. The opcodes are saved in projects, so never change them. They have
 * to start with "looks_": the .sb3 loader takes any prefix it doesn't know for an extension.
 */

import Cast from 'scratch-vm/src/util/cast.js';
import {addCommand, addReporter} from './register';

const GO_IN_FRONT_OF_OPCODE = 'looks_go_in_front_of';
/** The block's sprite menu, which is a block of its own. */
const GO_IN_FRONT_OF_MENU_OPCODE = 'looks_go_in_front_of_menu';
const LAYER_OPCODE = 'looks_layer';

// The VM keeps runtime.executableTargets in the same order as the layers: the stage first,
// then the sprites and clones from back to front. The blocks use that list and not the
// renderer's, which also counts the pen and the camera picture as layers.

/**
 * "go in front of [sprite]": right in front of it, and of all its clones too. Someone who
 * wants to be in front of the trees means every tree.
 * @param {object} args the block's inputs
 * @param {BlockUtility} util the block's connection to the VM
 */
const goInFrontOf = function (args, util) {
    const {target, runtime} = util;
    if (target.isStage) return;
    const other = runtime.getSpriteTargetByName(Cast.toString(args.TO));
    if (!other) return;

    const layers = runtime.executableTargets;
    let front = layers.length - 1;
    // A clone can be told to go in front of its own sprite, so don't find the clone itself.
    while (front >= 0 && (layers[front] === target || layers[front].sprite !== other.sprite)) front--;
    if (front < 0) return;

    const own = layers.indexOf(target);
    // Leaving a place below the other sprite moves that one down by one.
    const steps = (own < front ? front : front + 1) - own;
    if (steps > 0) {
        target.goForwardLayers(steps);
    } else if (steps < 0) {
        target.goBackwardLayers(-steps);
    }
};

/**
 * "layer": 1 is all the way at the back. The stage is behind everything, so it's 0.
 * @param {object} args the block's inputs
 * @param {BlockUtility} util the block's connection to the VM
 * @returns {number} the layer
 */
const layer = (args, util) => util.runtime.executableTargets.indexOf(util.target);

/**
 * @param {VirtualMachine} vm the VM to teach the blocks
 */
const installLooksBlocks = function (vm) {
    addCommand(vm, GO_IN_FRONT_OF_OPCODE, goInFrontOf);
    addReporter(vm, LAYER_OPCODE, layer);
};

export {
    GO_IN_FRONT_OF_OPCODE,
    GO_IN_FRONT_OF_MENU_OPCODE,
    LAYER_OPCODE,
    installLooksBlocks
};
