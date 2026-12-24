/* eslint-disable valid-jsdoc */
/**
 * Notices when many blocks are about to be deleted, and remembers how the
 * scripts looked before that.
 *
 * Deleting blocks isn't one step. Dragging a script to the block list first
 * pulls it out of its place, then deletes it. "Delete 40 blocks" deletes the
 * scripts one by one with short waits in between. Blockly gives all steps of
 * one action the same "group", so we remember how things were when the group
 * started. That way the saved version has every block in its old place.
 *
 * Making a full copy for every small edit would be slow. Instead we only copy
 * the few blocks that get edited. When something is really deleted, everything
 * else is still like it was, so that's the moment to put the two together.
 *
 * Copyright (C) 2026 TurboScratch IDE contributors. GPL-3.0.
 */

/** Deleting fewer blocks than this doesn't save a version; Ctrl+Z is enough. */
const MANY_BLOCKS = 5;

const EDITS = new Set([
    'create', 'change', 'move', 'delete',
    'comment_create', 'comment_change', 'comment_move', 'comment_delete',
    'var_delete'
]);

const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

const copyBlock = block => Object.assign({}, block, {
    inputs: JSON.parse(JSON.stringify(block.inputs)),
    fields: JSON.parse(JSON.stringify(block.fields))
});

/** Number of blocks in a script, without the gray boxes and menus inside them. */
const countBlocks = (blocks, topId) => {
    let count = 0;
    const seen = new Set();
    const waiting = [topId];
    while (waiting.length > 0) {
        const id = waiting.pop();
        if (!id || seen.has(id) || !has(blocks, id)) continue;
        seen.add(id);
        const block = blocks[id];
        if (!block.shadow) count++;
        waiting.push(block.next);
        for (const name of Object.keys(block.inputs)) {
            waiting.push(block.inputs[name].block, block.inputs[name].shadow);
        }
    }
    return count;
};

class BlockDeleteWatcher {
    constructor () {
        this.group = null;
    }

    startGroup (target, id) {
        this.group = {
            id,
            target,
            // How edited blocks and comments were before this action
            blocks: {},
            comments: {},
            created: new Set(),
            // Everything as it was before this action, once something is deleted
            before: null,
            deleted: 0,
            reported: false
        };
    }

    /** Copies what this event is going to edit, the first time it's edited in this group. */
    remember (event) {
        const {target, blocks, comments, created} = this.group;
        const allBlocks = target.blocks._blocks;
        if (event.type === 'create') {
            for (const id of (event.ids || []).concat(event.blockId)) {
                if (!has(allBlocks, id)) created.add(id);
            }
        }
        for (const id of [event.blockId, event.oldParentId, event.newParentId]) {
            if (id && has(allBlocks, id) && !has(blocks, id) && !created.has(id)) {
                blocks[id] = copyBlock(allBlocks[id]);
            }
        }
        const commentId = event.commentId;
        if (commentId && !has(comments, commentId) && !created.has(commentId)) {
            if (has(target.comments, commentId)) {
                comments[commentId] = Object.assign({}, target.comments[commentId]);
            } else {
                created.add(commentId);
            }
        }
    }

    /** Call this before the first deletion of the group. Keeps the order of the blocks. */
    rebuild () {
        const {target, blocks, comments, created} = this.group;
        const before = {
            blocks: Object.assign({}, target.blocks._blocks, blocks),
            comments: Object.assign({}, target.comments, comments)
        };
        for (const id of created) {
            delete before.blocks[id];
            delete before.comments[id];
        }
        this.group.before = before;
    }

    /**
     * Call this right BEFORE the VM handles a Blockly event.
     * @param {Target} target the sprite whose blocks are edited
     * @param {object} event the Blockly event
     * @param {function(string): ?Variable} findVariable looks up a variable by its ID
     * @returns {null|{before: object, blocks: object, comments: object}} when a version
     *     should be saved now: why, and the sprite's blocks and comments as they were
     *     before this action started. At most once per action.
     */
    handle (target, event, findVariable = () => null) {
        if (!event || !EDITS.has(event.type)) return null;
        // Events without a group are an action of their own.
        if (!this.group || !event.group || this.group.id !== event.group || this.group.target !== target) {
            this.startGroup(target, event.group);
        }
        const group = this.group;
        this.remember(event);
        if (group.reported) return null;

        let before = null;
        if (event.type === 'delete') {
            const block = target.blocks._blocks[event.blockId];
            // The VM ignores these too: gray boxes covered by another block.
            if (!block || block.shadow) return null;
            if (!group.before) this.rebuild();
            group.deleted += countBlocks(target.blocks._blocks, event.blockId);
            if (group.deleted < MANY_BLOCKS) return null;
            before = {action: 'delete-blocks', sprite: target.isStage ? 'Stage' : target.getName()};
        } else if (event.type === 'var_delete') {
            // The blocks that use it were deleted earlier in the same group.
            const variable = findVariable(event.varId);
            if (!variable) return null;
            if (!group.before) this.rebuild();
            before = {action: 'delete-variable', name: variable.name, list: variable.type === 'list'};
        } else {
            return null;
        }
        group.reported = true;
        return {
            before,
            // Again with the edited ones: some were edited after rebuild().
            blocks: Object.assign(group.before.blocks, group.blocks),
            comments: Object.assign(group.before.comments, group.comments)
        };
    }

    /** Forget everything, for example because another project was opened. */
    reset () {
        this.group = null;
    }
}

export {
    BlockDeleteWatcher,
    MANY_BLOCKS
};
