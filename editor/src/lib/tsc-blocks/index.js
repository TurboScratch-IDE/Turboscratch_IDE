import {CLONE_WITH_OPCODE} from './clone-with';

// Blocks only TurboScratch IDE knows. Scratch, TurboWarp and the TurboWarp
// Packager skip them.
const OUR_OPCODES = [CLONE_WITH_OPCODE];

/**
 * @param {VirtualMachine} vm the scratch-vm instance
 * @returns {boolean} whether the open project uses one of our own blocks
 */
const usesOurBlocks = vm => vm.runtime.targets.some(target => (
    Object.values(target.blocks._blocks).some(block => OUR_OPCODES.includes(block.opcode))
));

export {
    OUR_OPCODES,
    usesOurBlocks
};
