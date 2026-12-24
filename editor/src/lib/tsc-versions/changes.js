/* eslint-disable valid-jsdoc */
/**
 * Says in plain words what changed between two project outlines (digest.js).
 *
 * Copyright (C) 2026 TurboScratch IDE contributors. GPL-3.0.
 */

import {hasSamePlaces} from './digest';

const MAX_NAMES = 3;

/** "A", "A and B", "A, B, C and 2 more" */
const listNames = names => {
    if (names.length > MAX_NAMES + 1) {
        return `${names.slice(0, MAX_NAMES).join(', ')} and ${names.length - MAX_NAMES} more`;
    }
    if (names.length < 2) return names.join('');
    return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
};

const plural = (count, word) => (count === 1 ? `1 ${word}` : `${count} ${word}s`);

/** Takes one item that passes the test out of the list. */
const takeOut = (list, test) => {
    const index = list.findIndex(test);
    return index === -1 ? null : list.splice(index, 1)[0];
};

/**
 * Pairs up two lists of [name, file, middle of the costume].
 * @returns {{added: string[], deleted: string[], renamed: Array<string[]>, edited: string[]}}
 */
const compareAssets = (before, after) => {
    // All the same: nothing happened to it.
    let added = after.slice();
    const deleted = before.filter(old => !takeOut(added, i => i.join('\n') === old.join('\n')));
    const edited = [];
    const renamed = [];
    added = added.filter(now => {
        const sameName = takeOut(deleted, i => i[0] === now[0]);
        if (sameName) {
            edited.push(now[0]);
            return false;
        }
        const sameFile = takeOut(deleted, i => i[1] === now[1]);
        if (sameFile) {
            renamed.push([sameFile[0], now[0]]);
            return false;
        }
        return true;
    });
    return {added: added.map(i => i[0]), deleted: deleted.map(i => i[0]), renamed, edited};
};

const describeAssetChanges = (before, after, word, where) => {
    const {added, deleted, renamed, edited} = compareAssets(before, after);
    const lines = [];
    // "New costume in Dog: walk", or "3 new costumes in Dog: a, b and c"
    const line = (one, many, names) => {
        if (names.length === 0) return;
        const start = names.length === 1 ? `${one} ${word}` : `${many(names.length)} ${word}s`;
        lines.push(`${start}${where}: ${listNames(names)}`);
    };
    line('Deleted', n => `Deleted ${n}`, deleted);
    line('New', n => `${n} new`, added);
    line('Changed', n => `Changed ${n}`, edited);
    line('Renamed', n => `Renamed ${n}`, renamed.map(([from, to]) => `${from} is now ${to}`));
    if (lines.length === 0 && before.map(i => i[0]).join('\n') !== after.map(i => i[0]).join('\n')) {
        lines.push(`Changed the order of the ${word}s${where}`);
    }
    return lines;
};

const describeBlockChanges = (before, after) => {
    let added = 0;
    let deleted = 0;
    for (const opcode of new Set(Object.keys(before.blocks).concat(Object.keys(after.blocks)))) {
        const difference = (after.blocks[opcode] || 0) - (before.blocks[opcode] || 0);
        if (difference > 0) added += difference;
        else deleted -= difference;
    }
    if (added > 0 && deleted > 0) return [`Added ${plural(added, 'block')} and deleted ${deleted} in ${after.name}`];
    if (deleted > 0) return [`Deleted ${plural(deleted, 'block')} in ${after.name}`];
    if (added > 0) return [`Added ${plural(added, 'block')} in ${after.name}`];
    if (before.code !== after.code) return [`Changed blocks in ${after.name}`];
    if (!hasSamePlaces(before, after)) return [`Moved blocks around in ${after.name}`];
    return [];
};

const describeVariableChanges = (before, after) => {
    const lines = [];
    // The stage's variables are "for all sprites", so no sprite name there.
    const where = after.stage ? '' : ` in ${after.name}`;
    const added = after.variables.slice();
    for (const [id, name, type] of before.variables) {
        const now = takeOut(added, i => i[0] === id);
        if (!now) lines.push(`Deleted ${type} ${name}${where}`);
        else if (now[1] !== name) lines.push(`Renamed ${type} ${name} to ${now[1]}${where}`);
    }
    for (const [, name, type] of added) lines.push(`New ${type} ${name}${where}`);
    return lines;
};

const describeCommentChanges = (before, after) => {
    if (after.comments > before.comments) return [`New comment in ${after.name}`];
    if (after.comments < before.comments) return [`Deleted a comment in ${after.name}`];
    if (after.notes !== before.notes) return [`Changed a comment in ${after.name}`];
    return [];
};

/** Everything that stays the same when a sprite only gets another name. */
const spriteContent = sprite => JSON.stringify([sprite.code, sprite.costumes, sprite.sounds]);

/**
 * @param {object} before outline of the older project
 * @param {object} after outline of the newer project
 * @param {object} [titles]
 * @param {string} titles.before the project's title back then
 * @param {string} titles.after its title now
 * @returns {string[]} what changed, most important first; empty when nothing did
 */
const describeChanges = (before, after, titles = null) => {
    const sprites = [];
    const details = [];
    const small = [];

    const newSprites = after.targets.filter(i => !i.stage);
    const pairs = [];
    const gone = before.targets.filter(old => {
        const now = old.stage ?
            after.targets.find(i => i.stage) :
            takeOut(newSprites, i => i.name === old.name);
        if (now) pairs.push([old, now]);
        return !now;
    });
    // A sprite with a new name but the same content was renamed. Duplicated sprites all
    // have the same content, so first look for one that's also in the same place.
    const findRenamed = isRenamed => old => {
        const now = takeOut(newSprites, i => isRenamed(old, i));
        if (now) {
            sprites.push(`Renamed sprite ${old.name} to ${now.name}`);
            pairs.push([old, now]);
        }
        return !now;
    };
    const hasSameContent = (old, now) => spriteContent(old) === spriteContent(now);
    const deleted = gone
        .filter(findRenamed((old, now) => old.look === now.look && hasSameContent(old, now)))
        .filter(findRenamed(hasSameContent));
    if (newSprites.length > 0) {
        sprites.unshift(`${newSprites.length === 1 ? 'New sprite' : `${newSprites.length} new sprites:`} ${
            listNames(newSprites.map(i => i.name))}`);
    }
    if (deleted.length > 0) {
        sprites.unshift(`Deleted ${deleted.length === 1 ? 'sprite' : `${deleted.length} sprites:`} ${
            listNames(deleted.map(i => i.name))}`);
    }

    const moved = [];
    let valuesChanged = false;
    for (const [old, now] of pairs) {
        details.push(...describeBlockChanges(old, now));
        details.push(...(now.stage ?
            describeAssetChanges(old.costumes, now.costumes, 'backdrop', '') :
            describeAssetChanges(old.costumes, now.costumes, 'costume', ` in ${now.name}`)));
        details.push(...describeAssetChanges(old.sounds, now.sounds, 'sound', ` in ${now.name}`));
        details.push(...describeVariableChanges(old, now));
        small.push(...describeCommentChanges(old, now));
        if (old.look !== now.look || old.setup !== now.setup) moved.push(now.name);
        // A new or deleted variable already has its own line.
        if (old.values !== now.values && describeVariableChanges(old, now).length === 0) valuesChanged = true;
    }

    const spriteOrder = outline => outline.targets.map(i => i.name).join('\n');
    if (sprites.length === 0 && spriteOrder(before) !== spriteOrder(after)) {
        small.push('Changed the order of the sprites');
    }
    // Only sprites that are in both; a deleted one doesn't change the order of the others.
    const layersOf = (outline, other) => outline.layers.filter(i => other.layers.includes(i)).join('\n');
    if (layersOf(before, after) !== layersOf(after, before)) small.push('Changed which sprite is in front');
    const newExtensions = after.extensions.filter(i => !before.extensions.includes(i));
    if (newExtensions.length > 0) small.push(`New extension: ${listNames(newExtensions)}`);
    if (moved.length > 0) small.push(`Moved or changed the look of ${listNames(moved)}`);
    if (valuesChanged) small.push('Variables have other values');
    if (before.monitors !== after.monitors) small.push('Changed which variables show on the stage');
    if (before.fonts !== after.fonts) small.push('Changed the fonts');
    if (before.settings && after.settings && before.settings !== after.settings) {
        small.push('Changed the settings (like FPS or stage size)');
    }
    if (titles && titles.before !== titles.after && titles.after) small.push(`Renamed the project to ${titles.after}`);

    return sprites.concat(details, small);
};

export {
    describeChanges,
    listNames
};
