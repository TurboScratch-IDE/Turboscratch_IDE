/* eslint-disable valid-jsdoc */
/**
 * Turns a project.json into:
 *  - an outline: a small summary, enough to tell later what changed
 *  - a hash of everything, to see that nothing changed since the last version
 *  - a "shape" hash without the things that change while a project runs
 *    (positions, variable values...), to recognise a file that's opened again
 *
 * Block and comment IDs are left out everywhere: saving gives them new names.
 * Where scripts are is not in the hashes either, because drawing them again can
 * move them by one pixel. Use isSameProject() to compare two digests.
 *
 * Copyright (C) 2026 TurboScratch IDE contributors. GPL-3.0.
 */

/**
 * Small, fast text hash (cyrb53). It isn't for security. crypto.subtle isn't
 * used because it's missing when the editor is opened over plain http.
 */
const hashText = text => {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ code, 2654435761);
        h2 = Math.imul(h2 ^ code, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return ((4294967296 * (2097151 & h2)) + (h1 >>> 0)).toString(36);
};

/** JSON with sorted object keys, so equal data always gives equal text. */
const stableText = value => {
    if (value === null || typeof value !== 'object') {
        return typeof value === 'undefined' ? 'null' : JSON.stringify(value);
    }
    if (Array.isArray(value)) return `[${value.map(stableText).join(',')}]`;
    return `{${Object.keys(value).sort()
        .map(key => `${JSON.stringify(key)}:${stableText(value[key])}`)
        .join(',')}}`;
};

const hash = value => hashText(stableText(value));

/** Numbers can come back from a file with tiny rounding differences. */
const round = value => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.round(number * 100) / 100 : 0;
};

// project.json writes these as short arrays instead of blocks.
const VARIABLE_PRIMITIVE = 12;
const LIST_PRIMITIVE = 13;
const PRIMITIVE_OPCODES = {
    [VARIABLE_PRIMITIVE]: 'data_variable',
    [LIST_PRIMITIVE]: 'data_listcontents'
};

/**
 * Where scripts or comments are, in an order that only depends on what they say.
 * @param {Array<{text: string, x: number, y: number}>} things scripts or comments
 * @returns {number[]} x1, y1, x2, y2...
 */
const describePlaces = things => {
    const sorted = things.slice().sort((a, b) => {
        if (a.text !== b.text) return a.text < b.text ? -1 : 1;
        return (a.y - b.y) || (a.x - b.x);
    });
    const places = [];
    for (const {x, y} of sorted) places.push(Math.round(x) || 0, Math.round(y) || 0);
    return places;
};

/**
 * Describes scripts as text without block IDs, and counts the blocks by kind.
 * The gray parts that can't be dragged (number boxes, menus) aren't counted.
 */
const describeBlocks = blocks => {
    const counts = {};
    const seen = new Set();
    const count = opcode => {
        counts[opcode] = (counts[opcode] || 0) + 1;
    };

    const describePrimitive = primitive => {
        if (PRIMITIVE_OPCODES[primitive[0]]) count(PRIMITIVE_OPCODES[primitive[0]]);
        return `${primitive[0]}:${JSON.stringify(String(primitive[1]))}`;
    };

    // Follows "next" in a loop, not by calling itself: scripts can be very long.
    const describeStack = topId => {
        const parts = [];
        let id = topId;
        while (id && blocks[id] && !seen.has(id)) {
            seen.add(id);
            const block = blocks[id];
            if (Array.isArray(block)) {
                parts.push(describePrimitive(block));
                break;
            }
            if (!block.shadow) count(block.opcode);
            const fields = Object.keys(block.fields || {}).sort()
                .map(name => `${name}=${JSON.stringify(String(block.fields[name][0]))}`);
            const inputs = Object.keys(block.inputs || {}).sort()
                .map(name => {
                    const input = block.inputs[name].slice(1)
                        .map(part => {
                            if (part === null) return '';
                            return Array.isArray(part) ? describePrimitive(part) : describeStack(part);
                        });
                    return `${name}(${input.join('|')})`;
                });
            const mutation = block.mutation ? stableText(block.mutation) : '';
            parts.push(`${block.opcode}{${fields.join(',')}}${inputs.join('')}${mutation}`);
            id = block.next;
        }
        return parts.join(';');
    };

    const scripts = [];
    for (const id of Object.keys(blocks)) {
        const block = blocks[id];
        if (Array.isArray(block)) {
            scripts.push({text: describePrimitive(block), x: block[3], y: block[4]});
        } else if (block.topLevel) {
            scripts.push({text: describeStack(id), x: block.x, y: block.y});
        }
    }
    return {
        counts,
        code: hash(scripts.map(i => i.text).sort()),
        places: describePlaces(scripts)
    };
};

const describeAsset = asset => [
    asset.name,
    asset.md5ext || `${asset.assetId}.${asset.dataFormat}`
];
// Moving the middle of a costume is an edit too.
const describeCostume = costume => describeAsset(costume)
    .concat(`${round(costume.rotationCenterX)},${round(costume.rotationCenterY)}`);

const describeTarget = target => {
    const {counts, code, places} = describeBlocks(target.blocks || {});
    const variables = target.variables || {};
    const lists = target.lists || {};
    const comments = Object.values(target.comments || {}).map(i => ({
        text: stableText([i.text, i.extraText || '', round(i.width), round(i.height), !!i.minimized]),
        x: i.x,
        y: i.y
    }));
    return {
        stage: !!target.isStage,
        name: target.name,
        blocks: counts,
        code,
        places: places.concat(describePlaces(comments)),
        costumes: (target.costumes || []).map(describeCostume),
        sounds: (target.sounds || []).map(describeAsset),
        variables: Object.keys(variables).sort()
            .map(id => [id, variables[id][0], 'variable'])
            .concat(Object.keys(lists).sort()
                .map(id => [id, lists[id][0], 'list'])),
        comments: comments.length,
        notes: hash(comments.map(i => i.text).sort()),
        setup: hash([!!target.draggable, target.rotationStyle || null]),
        // From here on: things that also change while the project runs.
        values: hash([
            Object.keys(variables).sort()
                .map(id => [id, variables[id][1]]),
            Object.keys(lists).sort()
                .map(id => [id, lists[id][1]])
        ]),
        look: hash([
            round(target.x), round(target.y), round(target.size), round(target.direction),
            target.visible !== false, target.currentCostume || 0, round(target.volume),
            round(target.tempo), target.videoState || null,
            round(target.videoTransparency), target.textToSpeechLanguage || null
        ])
    };
};

const describeMonitors = monitors => hash((monitors || [])
    // Hidden ones come and go just by looking through the block list.
    .filter(monitor => monitor.visible)
    .map(monitor => stableText([
        monitor.opcode, monitor.params || {}, monitor.spriteName || null, monitor.mode,
        round(monitor.x), round(monitor.y), monitor.sliderMin, monitor.sliderMax
    ]))
    .sort());

const without = (object, keys) => {
    const copy = Object.assign({}, object);
    for (const key of keys) delete copy[key];
    return copy;
};

/** Scripts have to move further than this to count as moved. */
const MOVE_TOLERANCE = 2;

/** Are the scripts and comments of a sprite still in the same places? */
const hasSamePlaces = (before, after) => before.places.length === after.places.length &&
    before.places.every((place, index) => Math.abs(place - after.places[index]) <= MOVE_TOLERANCE);

/**
 * @param {{hash: string, outline: object}} a digest of a project
 * @param {{hash: string, outline: object}} b another one
 * @returns {boolean} whether nothing was changed between them
 */
const isSameProject = (a, b) => a.hash === b.hash &&
    a.outline.targets.every((target, index) => hasSamePlaces(target, b.outline.targets[index]));

/**
 * @param {object} project parsed project.json
 * @param {object} [settings] TurboWarp settings that aren't in project.json (FPS, stage size...)
 * @param {function(): Promise} [pause] awaited between sprites, so a big
 *     project doesn't freeze the editor while it's being looked at
 * @returns {Promise<{hash: string, shape: string, outline: object}>}
 */
const digestProject = async (project, settings = null, pause = null) => {
    const targets = [];
    for (const target of project.targets || []) {
        targets.push(describeTarget(target));
        if (pause) await pause();
    }
    const outline = {
        targets,
        // From back to front. The numbers themselves change when a sprite is deleted.
        layers: (project.targets || []).filter(i => !i.isStage)
            .sort((a, b) => (a.layerOrder || 0) - (b.layerOrder || 0))
            .map(i => i.name),
        extensions: (project.extensions || []).slice().sort(),
        fonts: hash(project.customFonts || null),
        monitors: describeMonitors(project.monitors),
        // Unknown in restore points from before the version saver.
        settings: settings ? hash(settings) : null
    };
    const everything = Object.assign({}, outline, {
        targets: targets.map(target => without(target, ['places']))
    });
    const shape = {
        targets: targets.map(target => without(target, ['places', 'values', 'look'])),
        extensions: outline.extensions
    };
    return {hash: hash(everything), shape: hash(shape), outline};
};

export {
    digestProject,
    hasSamePlaces,
    isSameProject
};
