/**
 * @fileoverview
 * Keeps "create clone of [Ghost] with costume [costume2]" right when a costume gets a new name.
 *
 * Scratch only updates the scripts of the sprite the costume belongs to. That's enough for
 * "switch costume to", but this block can name a costume of another sprite. Without this,
 * renaming Ghost's costume2 leaves the block with a costume that's gone, and renaming a
 * costume2 of the sprite that has the block changes a name that means Ghost's costume.
 */

import RenderedTarget from 'scratch-vm/src/sprites/rendered-target.js';

/**
 * The costume menus of our clone blocks in one sprite's scripts.
 * @param {RenderedTarget} target the sprite or stage that has the scripts
 * @param {string} opcode the clone block's opcode
 * @returns {Array<{field: object, sprite: Sprite}>} each menu's field, and whose costume it names
 */
const findCostumeMenus = function (target, opcode) {
    const menus = [];
    const blocks = target.blocks;
    for (const block of Object.values(blocks._blocks)) {
        if (block.opcode !== opcode || !block.inputs.COSTUME) continue;
        // The menu stays in the project, as the "shadow", when another block covers it.
        const menu = blocks.getBlock(block.inputs.COSTUME.shadow);
        if (!menu || !menu.fields.COSTUME) continue;

        let sprite = target.sprite;
        const cloned = block.inputs.CLONE_OPTION && blocks.getBlock(block.inputs.CLONE_OPTION.block);
        // With a reporter in the sprite slot nobody knows which sprite it will be. The costume
        // menu shows this sprite's own costumes then, so that's what the name means.
        if (cloned && cloned.fields.CLONE_OPTION && cloned.fields.CLONE_OPTION.value !== '_myself_') {
            const other = target.runtime.getSpriteTargetByName(cloned.fields.CLONE_OPTION.value);
            // null: the sprite was deleted, so the costume is nobody's.
            sprite = other ? other.sprite : null;
        }
        menus.push({field: menu.fields.COSTUME, sprite});
    }
    return menus;
};

/**
 * Make renaming a costume update our clone blocks in every sprite. Safe to call more than once.
 *
 * It changes the VM's own method, because that is what every rename ends up in: the costume
 * tab, addons, and renames by someone else in a collaboration room. All computers in the room
 * have the same scripts, so they all change the same blocks.
 * @param {string} opcode the clone block's opcode
 */
const installCostumeRename = function (opcode) {
    const proto = RenderedTarget.prototype;
    if (proto.tscRenamesClonedCostumes) return;
    proto.tscRenamesClonedCostumes = true;

    const renameCostume = proto.renameCostume;
    proto.renameCostume = function (costumeIndex, newName) {
        // Backdrops have their own menus. The clone block never names one.
        if (this.isStage) return renameCostume.call(this, costumeIndex, newName);

        const costume = this.getCostumes()[costumeIndex];
        const oldName = costume.name;
        const targets = this.runtime.targets.filter(target => target.isOriginal);
        const menusOf = new Map(targets.map(target => [
            target,
            findCostumeMenus(target, opcode).filter(({field}) => field.value === oldName)
        ]));

        const result = renameCostume.call(this, costumeIndex, newName);

        for (const [target, menus] of menusOf) {
            if (menus.length === 0) continue;
            for (const {field, sprite} of menus) {
                // Also undoes what Scratch just did to a name that means another sprite's costume.
                field.value = sprite === this.sprite ? costume.name : oldName;
            }
            // Scripts that already ran remember the old name.
            target.blocks.resetCache();
        }
        return result;
    };
};

export default installCostumeRename;
