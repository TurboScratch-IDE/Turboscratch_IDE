import {CLONE_WITH_OPCODE, installCloneWithBlock} from './clone-with';
import {
    IF_ELSE_IF_ELSE_OPCODE,
    WAIT_UNTIL_OR_SECONDS_OPCODE,
    DELETE_CLONES_OF_OPCODE,
    NUMBER_OF_CLONES_OF_OPCODE,
    installControlBlocks
} from './control';
import {
    GO_IN_FRONT_OF_OPCODE,
    GO_IN_FRONT_OF_MENU_OPCODE,
    LAYER_OPCODE,
    installLooksBlocks
} from './looks';
import {
    LESS_OR_EQUAL_OPCODE,
    GREATER_OR_EQUAL_OPCODE,
    NOT_EQUAL_OPCODE,
    KEEP_BETWEEN_OPCODE,
    POWER_OPCODE,
    REPLACE_TEXT_OPCODE,
    LETTERS_OF_OPCODE,
    IF_THEN_ELSE_OPCODE,
    installOperatorBlocks
} from './operators';

// Blocks only TurboScratch IDE knows. Scratch, TurboWarp and the TurboWarp
// Packager skip them.
const OUR_OPCODES = [
    CLONE_WITH_OPCODE,
    IF_ELSE_IF_ELSE_OPCODE,
    WAIT_UNTIL_OR_SECONDS_OPCODE,
    DELETE_CLONES_OF_OPCODE,
    NUMBER_OF_CLONES_OF_OPCODE,
    GO_IN_FRONT_OF_OPCODE,
    GO_IN_FRONT_OF_MENU_OPCODE,
    LAYER_OPCODE,
    LESS_OR_EQUAL_OPCODE,
    GREATER_OR_EQUAL_OPCODE,
    NOT_EQUAL_OPCODE,
    KEEP_BETWEEN_OPCODE,
    POWER_OPCODE,
    REPLACE_TEXT_OPCODE,
    LETTERS_OF_OPCODE,
    IF_THEN_ELSE_OPCODE
];

/**
 * Teach a VirtualMachine all of our own blocks. Safe to call more than once.
 * @param {VirtualMachine} vm the VM the editor uses
 */
const installOurBlocks = vm => {
    installCloneWithBlock(vm);
    installControlBlocks(vm);
    installLooksBlocks(vm);
    installOperatorBlocks(vm);
};

/**
 * @param {VirtualMachine} vm the scratch-vm instance
 * @returns {boolean} whether the open project uses one of our own blocks
 */
const usesOurBlocks = vm => vm.runtime.targets.some(target => (
    Object.values(target.blocks._blocks).some(block => OUR_OPCODES.includes(block.opcode))
));

export {
    OUR_OPCODES,
    installOurBlocks,
    usesOurBlocks
};
