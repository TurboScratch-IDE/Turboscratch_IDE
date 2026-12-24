/* eslint-disable valid-jsdoc */
/**
 * The code library's editor side: turns scripts and sprites of the open
 * project into data that can be shared, and shared data back into blocks.
 *
 * Shared code looks like this (code-check.js says what's allowed exactly):
 *   {version: 1, kind: 'script' | 'sprite',
 *    blocks: [{id: 'b1', opcode, fields: {NAME: [value]}, inputs: {NAME: [block, shadow]},
 *              next, shadow, mutation, x, y}],
 *    variables: [{id: 'v1', name, type: 'variable' | 'list' | 'message', local, value}],
 *    comments: [{block, text, x, y, width, height, minimized}],
 *    sprite, assets}   (these two only for sprites)
 *
 * There are no parents, extension addresses or file names in it: whatever can
 * be worked out is worked out here, so a stranger can't lie about it. Anything
 * from the server goes through checkCode() before it's used.
 */

import JSZip from '@turbowarp/jszip';
import md5 from 'js-md5';
import uid from 'scratch-vm/src/util/uid.js';
import AddonHooks from '../../addons/hooks';
import log from '../log';
import {arrayBufferToBase64, base64ToArrayBuffer} from '../tw-base64-utils';
import LazyScratchBlocks from '../tw-lazy-scratch-blocks';
import {
    BLOCK_SHAPES,
    CORE_PREFIXES,
    LIMITS,
    VARIABLE_TYPES,
    checkCode,
    findParents,
    inputKinds,
    prefixOf,
    topBlocks
} from './code-check';
import {scriptsToRows} from './code-preview';

const CATEGORIES = [
    {id: 'movement', name: 'Movement'},
    {id: 'game', name: 'Game'},
    {id: 'effects', name: 'Effects'},
    {id: 'drawing', name: 'Drawing'},
    {id: 'sound', name: 'Sound'},
    {id: 'text', name: 'Text'},
    {id: 'useful', name: 'Useful'},
    {id: 'other', name: 'Other'}
];

// The extensions shared code may use (EXTENSION_IDS in code-check.js), by name.
const EXTENSIONS = {
    pen: 'Pen',
    music: 'Music',
    videoSensing: 'Video Sensing (it uses the camera)',
    text2speech: 'Text to Speech',
    translate: 'Translate',
    makeymakey: 'Makey Makey',
    microbit: 'micro:bit',
    ev3: 'LEGO EV3',
    boost: 'LEGO BOOST',
    wedo2: 'LEGO WeDo 2.0',
    gdxfor: 'Force and Acceleration',
    tw: 'TurboWarp Blocks'
};

// What the VM calls them.
const VM_TYPES = {variable: '', list: 'list', message: 'broadcast_msg'};
const RESERVED_SPRITE_NAMES = ['_mouse_', '_stage_', '_edge_', '_myself_', '_random_'];

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

const fail = message => {
    throw new Error(message || 'This code is broken, so it can\'t be used.');
};
const need = (condition, message) => {
    if (!condition) fail(message);
};

/** The extension a block comes from, or null for the blocks every project has. */
const extensionOf = opcode => {
    const prefix = prefixOf(opcode);
    return !prefix || CORE_PREFIXES.includes(prefix) ? null : prefix;
};

// ---- from the project to shared code -------------------------------------------

/** Values as they can be shared: JSON has no Infinity, and extensions can store anything. */
const shareableValue = value => {
    if (typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    return value === null || typeof value === 'undefined' ? '' : String(value);
};

const parseList = text => {
    try {
        const list = JSON.parse(text);
        return Array.isArray(list) ? list : [];
    } catch (e) {
        return [];
    }
};

const isTrue = value => String(value) === 'true';

const shareableMutation = block => {
    const mutation = block.mutation || {};
    if (block.opcode === 'control_stop') return {hasnext: isTrue(mutation.hasnext)};
    if (block.opcode !== 'procedures_call' && block.opcode !== 'procedures_prototype') return null;
    const ids = parseList(mutation.argumentids).map(String);
    const out = {proccode: String(mutation.proccode), ids, warp: isTrue(mutation.warp)};
    if (block.opcode === 'procedures_prototype') {
        const names = parseList(mutation.argumentnames);
        const defaults = parseList(mutation.argumentdefaults);
        out.names = ids.map((id, i) => String(shareableValue(names[i])));
        out.defaults = ids.map((id, i) => shareableValue(defaults[i]));
    } else if (Number(mutation.return) === 1 || Number(mutation.return) === 2) {
        out.returns = Number(mutation.return);
    }
    return out;
};

/** Collects the variables that packed blocks use, each under a short new name (v1, v2...). */
class VariablePacker {
    constructor (vm, target, withValues) {
        this.stage = vm.runtime.getTargetForStage();
        this.target = target;
        this.withValues = withValues;
        this.list = [];
        this.known = new Map();
    }

    add (variable, type, name) {
        const key = variable ? variable.id : `${type} ${name}`;
        if (this.known.has(key)) return this.known.get(key);
        const packed = {
            id: `v${this.list.length + 1}`,
            // Cloud variables become normal ones: the cloud belongs to one project.
            name: String(variable ? variable.name : name).replace(/^\u2601 /, '') || type,
            type
        };
        if (type !== 'message') {
            packed.local = !!variable && !this.target.isStage && hasOwn(this.target.variables, variable.id);
            if (type === 'list') {
                packed.value = this.withValues && variable ? variable.value.map(shareableValue) : [];
            } else {
                packed.value = this.withValues && variable ? shareableValue(variable.value) : 0;
            }
        }
        this.list.push(packed);
        this.known.set(key, packed);
        return packed;
    }

    /**
     * For a menu of a block: finds its variable the way the VM does. An id can
     * belong to something of another type: "for each [i]" always makes the same one.
     */
    fromField (fieldName, field) {
        const type = VARIABLE_TYPES[fieldName];
        const sameId = field.id && this.target.lookupVariableById(field.id);
        const variable = sameId && sameId.type === VM_TYPES[type] ? sameId :
            this.target.lookupVariableByNameAndType(field.value, VM_TYPES[type]);
        return this.add(variable, type, String(field.value));
    }
}

/**
 * Turns scripts of a sprite into shared blocks, together with the custom
 * blocks ("My Blocks") they call.
 */
const packBlocks = (vm, target, topIds, variables, {withDefinitions = true} = {}) => {
    const all = target.blocks._blocks;
    const get = id => (id && hasOwn(all, id) ? all[id] : null);
    const isShadow = block => !!block && (!!block.shadow || block.opcode === 'procedures_prototype');
    /**
     * What's in a block's slots: [name, block, shadow]. Old projects can have
     * leftovers here, like the slots a custom block had before it was edited.
     * Blockly doesn't show those, so they aren't shared.
     */
    const getInputs = block => {
        if (!hasOwn(BLOCK_SHAPES, block.opcode)) return [];
        const kinds = inputKinds({opcode: block.opcode, mutation: shareableMutation(block)});
        return Object.keys(kinds)
            .filter(name => hasOwn(block.inputs, name))
            .map(name => {
                const inner = get(block.inputs[name].block);
                const shadow = get(block.inputs[name].shadow);
                if (isShadow(inner)) return [name, inner, inner];
                return [name, inner || shadow, isShadow(shadow) ? shadow : null];
            })
            .filter(([, inner]) => inner);
    };
    const newIds = new Map();
    const order = [];
    const tops = topIds.slice();
    // tops grows while we go, when a script calls a custom block.
    for (let i = 0; i < tops.length; i++) {
        const todo = [tops[i]];
        while (todo.length) {
            const block = get(todo.pop());
            if (!block || newIds.has(block.id)) continue;
            newIds.set(block.id, `b${order.length + 1}`);
            order.push(block);
            need(order.length <= LIMITS.spriteBlocks, 'That\'s too much code to share at once.');
            if (block.opcode === 'procedures_call' && withDefinitions && block.mutation) {
                const definition = target.blocks.getProcedureDefinition(block.mutation.proccode);
                if (definition && !tops.includes(definition)) tops.push(definition);
            }
            // The last one is looked at first, so scripts keep their order.
            if (block.next) todo.push(block.next);
            for (const [, inner, shadow] of getInputs(block).reverse()) {
                if (shadow) todo.push(shadow.id);
                todo.push(inner.id);
            }
        }
    }

    const topSet = new Set(tops);
    const comments = [];
    const blocks = order.map(block => {
        const extension = extensionOf(block.opcode);
        if (extension && !hasOwn(EXTENSIONS, extension)) {
            const info = vm.runtime._blockInfo.find(category => category.id === extension);
            fail(`This code uses the extension "${(info && info.name) || extension}", which comes from another ` +
                'website. Code with extensions like that can\'t be shared here.');
        }
        const packed = {id: newIds.get(block.id), opcode: block.opcode, fields: {}, inputs: {}};
        for (const name of hasOwn(BLOCK_SHAPES, block.opcode) ? BLOCK_SHAPES[block.opcode].fields : []) {
            const field = block.fields[name];
            if (!field) continue;
            if (hasOwn(VARIABLE_TYPES, name)) {
                const variable = variables.fromField(name, field);
                packed.fields[name] = [variable.name, variable.id];
            } else {
                packed.fields[name] = [shareableValue(field.value)];
            }
        }
        for (const [name, inner, shadow] of getInputs(block)) {
            packed.inputs[name] = [newIds.get(inner.id), shadow ? newIds.get(shadow.id) : null];
        }
        if (get(block.next)) packed.next = newIds.get(block.next);
        if (isShadow(block)) packed.shadow = true;
        const mutation = shareableMutation(block);
        if (mutation) packed.mutation = mutation;
        if (topSet.has(block.id)) {
            // Positions can be text (see coordinate() in tsc-collab/full-sb3.js).
            packed.x = Math.round(Number(block.x)) || 0;
            packed.y = Math.round(Number(block.y)) || 0;
        }
        if (block.comment && hasOwn(target.comments, block.comment)) {
            comments.push([packed.id, target.comments[block.comment]]);
        }
        return packed;
    });

    // "[score] of [Stage]" names a variable without pointing at it.
    for (const block of order) {
        if (block.opcode !== 'sensing_of' || !block.fields.PROPERTY || !block.inputs.OBJECT) continue;
        const menu = get(block.inputs.OBJECT.block);
        if (!menu || !menu.fields.OBJECT || menu.fields.OBJECT.value !== '_stage_') continue;
        const variable = variables.stage.lookupVariableByNameAndType(block.fields.PROPERTY.value, '');
        if (variable) variables.add(variable, 'variable');
    }

    return {
        blocks,
        comments: comments.map(([block, comment]) => ({
            block,
            text: String(comment.text).slice(0, LIMITS.commentLength),
            x: Number(comment.x) || 0,
            y: Number(comment.y) || 0,
            width: Number(comment.width) || 200,
            height: Number(comment.height) || 200,
            minimized: !!comment.minimized
        }))
    };
};

/** The scripts of a sprite, in the order they are on the screen from top to bottom. */
const scriptIds = target => target.blocks.getScripts()
    .map(id => target.blocks.getBlock(id))
    .filter(block => block && !block.shadow)
    .sort((a, b) => (Number(a.y) - Number(b.y)) || (Number(a.x) - Number(b.x)))
    .map(block => block.id);

/**
 * @param {VirtualMachine} vm the editor's VM
 * @param {Target} target the sprite (or stage) that has the scripts
 * @param {string[]} topIds the first block of each script to share
 * @returns {object} the scripts as shared code, with everything they need
 */
const packScripts = (vm, target, topIds) => {
    const variables = new VariablePacker(vm, target, true);
    const {blocks, comments} = packBlocks(vm, target, topIds, variables);
    return checkCode({version: 1, kind: 'script', blocks, comments, variables: variables.list});
};

/** A whole sprite as shared code: scripts, costumes, sounds and variables. */
const packSprite = (vm, target) => {
    need(!target.isStage, 'The stage can\'t be shared as a sprite. Pick some of its scripts instead.');
    const variables = new VariablePacker(vm, target, true);
    const {blocks, comments} = packBlocks(vm, target, scriptIds(target), variables);
    for (const variable of Object.values(target.variables)) {
        const type = Object.keys(VM_TYPES).find(key => VM_TYPES[key] === variable.type);
        if (type && type !== 'message') variables.add(variable, type);
    }
    for (const comment of Object.values(target.comments)) {
        if (comment.blockId) continue;
        comments.push({
            block: null,
            text: String(comment.text).slice(0, LIMITS.commentLength),
            x: Number(comment.x) || 0,
            y: Number(comment.y) || 0,
            width: Number(comment.width) || 200,
            height: Number(comment.height) || 200,
            minimized: !!comment.minimized
        });
    }

    const assets = [];
    const assetNumbers = new Map();
    let bytes = 0;
    const addAsset = (item, what) => {
        const {asset} = item.broken || item;
        need(asset && asset.data, `The ${what} "${item.name}" didn't load, so this sprite can't be shared.`);
        // Before turning it into text, which takes a while for a huge sprite.
        bytes += asset.data.byteLength;
        need(bytes <= LIMITS.assetBytes, 'The costumes and sounds of this sprite are too big. ' +
            `Together they can be at most ${LIMITS.assetBytes / 1024 / 1024} MB.`);
        // Two costumes can be the same picture: send it once.
        const key = `${asset.assetId}.${asset.dataFormat}`;
        if (!assetNumbers.has(key)) {
            assetNumbers.set(key, assets.length);
            assets.push({format: asset.dataFormat.toLowerCase(), data: arrayBufferToBase64(asset.data)});
        }
        return assetNumbers.get(key);
    };
    const costumes = target.getCostumes().map(costume => ({
        name: costume.name,
        asset: addAsset(costume, 'costume'),
        centerX: costume.rotationCenterX,
        centerY: costume.rotationCenterY,
        resolution: costume.bitmapResolution
    }));
    const sounds = target.getSounds().map(sound => ({
        name: sound.name,
        asset: addAsset(sound, 'sound'),
        rate: sound.rate,
        sampleCount: sound.sampleCount
    }));
    return checkCode({
        version: 1,
        kind: 'sprite',
        blocks,
        comments,
        variables: variables.list,
        sprite: {
            name: target.getName(),
            costumes,
            sounds,
            costume: target.currentCostume,
            x: target.x,
            y: target.y,
            size: target.size,
            direction: target.direction,
            rotationStyle: target.rotationStyle,
            volume: target.volume,
            visible: target.visible,
            draggable: target.draggable
        },
        assets
    });
};

/**
 * The scripts a person can pick from. A script that can't be shared has a
 * problem (text) instead of rows.
 * @returns {Array<{id: string, rows: ?Array, problem: ?string}>} the scripts
 */
const listScripts = (vm, target) => scriptIds(target).map(id => {
    try {
        const variables = new VariablePacker(vm, target, false);
        const {blocks, comments} = packBlocks(vm, target, [id], variables, {withDefinitions: false});
        const code = checkCode({version: 1, kind: 'script', blocks, comments, variables: variables.list});
        return {id, rows: scriptsToRows(code)[0].rows};
    } catch (e) {
        return {id, problem: e.message};
    }
});

// ---- what shared code needs --------------------------------------------------

/** Values of a menu that sits in a slot, like the costumes in "switch costume to". */
const MENUS = {
    looks_costume: ['COSTUME', 'costume'],
    sound_sounds_menu: ['SOUND_MENU', 'sound'],
    looks_backdrops: ['BACKDROP', 'backdrop'],
    event_whenbackdropswitchesto: ['BACKDROP', 'backdrop'],
    motion_goto_menu: ['TO', 'sprite'],
    motion_glideto_menu: ['TO', 'sprite'],
    motion_pointtowards_menu: ['TOWARDS', 'sprite'],
    looks_go_in_front_of_menu: ['TO', 'sprite'],
    sensing_touchingobjectmenu: ['TOUCHINGOBJECTMENU', 'sprite'],
    sensing_distancetomenu: ['DISTANCETOMENU', 'sprite'],
    sensing_of_object_menu: ['OBJECT', 'sprite'],
    control_create_clone_of_menu: ['CLONE_OPTION', 'sprite']
};
const SPECIAL_BACKDROPS = ['next backdrop', 'previous backdrop', 'random backdrop'];

/** The built-in extensions this code needs, by id. */
const extensionsOf = code => Array.from(new Set(code.blocks.map(block => extensionOf(block.opcode)).filter(Boolean)));

const extensionNames = code => extensionsOf(code).map(id => EXTENSIONS[id]);

/**
 * Costumes, sounds and sprites that a script names but the project doesn't
 * have, as text like 'a costume called "walk2"'.
 */
const findMissing = (vm, target, code) => {
    if (code.kind !== 'script' || !target) return [];
    const stage = vm.runtime.getTargetForStage();
    const has = {
        costume: name => target.getCostumes().some(costume => costume.name === name),
        sound: name => target.getSounds().some(sound => sound.name === name),
        backdrop: name => SPECIAL_BACKDROPS.includes(name) ||
            stage.getCostumes().some(costume => costume.name === name),
        sprite: name => /^_.*_$/.test(name) || !!vm.runtime.getSpriteTargetByName(name)
    };
    const missing = new Set();
    for (const block of code.blocks) {
        if (!hasOwn(MENUS, block.opcode)) continue;
        const [field, what] = MENUS[block.opcode];
        const name = block.fields[field] ? String(block.fields[field][0]) : '';
        if (name && !has[what](name)) missing.add(`a ${what} called "${name}"`);
    }
    return Array.from(missing);
};

/** A project's variable with this name that blocks of the target would use. */
const findVariable = (vm, target, type, name) => {
    const stage = vm.runtime.getTargetForStage();
    // Messages with other capitals are the same message.
    if (type === 'message') return stage.lookupBroadcastByInputValue(name) || null;
    return (target || stage).lookupVariableByNameAndType(name, VM_TYPES[type]);
};

/**
 * Variables, lists and messages of the shared code that the project already
 * has. Using the same one can be just right or a nasty surprise, so ask.
 * @param {Target} target the sprite that gets the scripts
 * @returns {Array<{name: string, type: string}>} the ones that are in both
 */
const findSameNames = (vm, target, code) => code.variables
    // A sprite brings its own "for this sprite only" variables with it.
    .filter(variable => !(code.kind === 'sprite' && variable.local))
    .filter(variable => findVariable(vm, code.kind === 'sprite' ? null : target, variable.type, variable.name))
    .map(variable => ({name: variable.name, type: variable.type}));

// ---- from shared code to the project ---------------------------------------------

/** "score" → "score2" if there is a "score" already. */
const freeName = (name, taken) => {
    if (!taken(name)) return name;
    const start = name.replace(/\d+$/, '');
    let i = 2;
    while (taken(`${start}${i}`)) i++;
    return `${start}${i}`;
};

/**
 * Decides for every variable of the code: use the project's own one with the
 * same name and type, or make a new one. Changes the names and ids in `code` to
 * match. An id never says that two variables are the same: "for each [i]" gives
 * its variable the same id in every project, and it can be renamed.
 * @param {boolean} separate make new ones, also when there is one with that name
 * @returns {Array<object>} the variables to make: {id, name, type, local, value}
 */
const connectVariables = (vm, target, code, separate) => {
    const isSprite = code.kind === 'sprite';
    const taken = {};
    const key = (type, name) => (type === 'message' ? name.toLowerCase() : name);
    for (const type of Object.keys(VM_TYPES)) {
        taken[type] = new Set(vm.runtime.getAllVarNamesOfType(VM_TYPES[type]).map(name => key(type, name)));
    }
    if (isSprite) {
        code.variables.filter(variable => variable.local).forEach(v => taken[v.type].add(key(v.type, v.name)));
    }
    const connected = new Map();
    const renamed = new Map();
    const fresh = [];
    for (const variable of code.variables) {
        const {type, name} = variable;
        const ownOfSprite = isSprite && variable.local;
        const existing = ownOfSprite ? null : findVariable(vm, isSprite ? null : target, type, name);
        if (existing && !separate) {
            connected.set(variable.id, {id: existing.id, name: existing.name});
            continue;
        }
        const newName = ownOfSprite ? name : freeName(name, candidate => taken[type].has(key(type, candidate)));
        taken[type].add(key(type, newName));
        const made = Object.assign({}, variable, {id: uid(), name: newName});
        fresh.push(made);
        connected.set(variable.id, made);
        if (type === 'variable' && !variable.local && newName !== name) renamed.set(name, newName);
    }
    const blocks = new Map(code.blocks.map(block => [block.id, block]));
    for (const block of code.blocks) {
        for (const name of Object.keys(block.fields)) {
            if (!hasOwn(VARIABLE_TYPES, name)) continue;
            const variable = connected.get(block.fields[name][1]);
            block.fields[name] = [variable.name, variable.id];
        }
        // "[score] of [Stage]" finds its variable by name.
        if (block.opcode === 'sensing_of' && block.inputs.OBJECT && block.fields.PROPERTY) {
            const menu = blocks.get(block.inputs.OBJECT[0]);
            if (menu && menu.fields.OBJECT && menu.fields.OBJECT[0] === '_stage_' &&
                renamed.has(block.fields.PROPERTY[0])) {
                block.fields.PROPERTY = [renamed.get(block.fields.PROPERTY[0])];
            }
        }
    }
    return fresh;
};

/**
 * One script as text that's the same for two scripts that do the same, no
 * matter which ids and positions their blocks have.
 */
const describeScript = (code, topId) => {
    const blocks = new Map(code.blocks.map(block => [block.id, block]));
    const describe = firstId => {
        const stack = [];
        for (let id = firstId; id; id = blocks.get(id).next) {
            const block = blocks.get(id);
            const {mutation} = block;
            // Slots of custom blocks are named by random ids: number them.
            const slotName = name => {
                const index = mutation && mutation.ids ? mutation.ids.indexOf(name) : -1;
                return index === -1 ? name : `#${index}`;
            };
            stack.push([
                block.opcode,
                Object.keys(block.fields).sort()
                    .map(name => [name, String(block.fields[name][0])]),
                Object.keys(block.inputs)
                    // What's hidden under a block doesn't do anything.
                    .map(name => [slotName(name), describe(block.inputs[name][0] || block.inputs[name][1])])
                    .sort((a, b) => (a[0] < b[0] ? -1 : 1)),
                mutation ? Object.assign({}, mutation, {ids: mutation.ids ? mutation.ids.length : 0}) : null
            ]);
        }
        return stack;
    };
    return JSON.stringify(describe(topId));
};

const definitionsOf = code => {
    const blocks = new Map(code.blocks.map(block => [block.id, block]));
    return code.blocks
        .filter(block => block.opcode === 'procedures_definition')
        .map(block => ({topId: block.id, mutation: blocks.get(block.inputs.custom_block[0]).mutation}));
};

/** Takes scripts out of the code again. */
const removeScripts = (code, topIds) => {
    const blocks = new Map(code.blocks.map(block => [block.id, block]));
    const gone = new Set();
    const todo = topIds.slice();
    while (todo.length) {
        const block = blocks.get(todo.pop());
        if (!block || gone.has(block.id)) continue;
        gone.add(block.id);
        if (block.next) todo.push(block.next);
        for (const input of Object.values(block.inputs)) todo.push(...input.filter(Boolean));
    }
    code.blocks = code.blocks.filter(block => !gone.has(block.id));
    code.comments = code.comments.filter(comment => !gone.has(comment.block));
};

/**
 * A sprite can only have one custom block with a certain text. If it already
 * has the same one, that one is used. If it has a different one with the same
 * text, the new one gets a number, so both keep working.
 */
const connectDefinitions = (vm, target, code) => {
    const existing = new Map();
    for (const block of Object.values(target.blocks._blocks)) {
        if (block.opcode !== 'procedures_definition') continue;
        try {
            const variables = new VariablePacker(vm, target, false);
            const own = checkCode(Object.assign({version: 1, kind: 'script', variables: variables.list},
                packBlocks(vm, target, [block.id], variables, {withDefinitions: false})));
            const [{topId, mutation}] = definitionsOf(own);
            if (!existing.has(mutation.proccode)) {
                existing.set(mutation.proccode, {ids: mutation.ids, text: describeScript(own, topId)});
            }
        } catch (e) {
            // Uses something that can't be shared, so it isn't the same one.
            const prototype = target.blocks._getCustomBlockInternal(block);
            if (prototype && prototype.mutation) existing.set(prototype.mutation.proccode, {ids: [], text: null});
        }
    }
    const rename = proccode => {
        const mutations = code.blocks.filter(block => block.mutation && block.mutation.proccode === proccode);
        const used = new Set(code.blocks.filter(block => block.mutation).map(block => block.mutation.proccode));
        let i = 2;
        while (existing.has(`${proccode} ${i}`) || used.has(`${proccode} ${i}`)) i++;
        for (const block of mutations) block.mutation.proccode = `${proccode} ${i}`;
    };
    // Again after every new name: a custom block that calls a renamed one
    // isn't the same as the project's own anymore either.
    for (;;) {
        const different = definitionsOf(code).find(({topId, mutation}) => (
            existing.has(mutation.proccode) && existing.get(mutation.proccode).text !== describeScript(code, topId)
        ));
        if (!different) break;
        rename(different.mutation.proccode);
    }
    const same = definitionsOf(code).filter(({mutation}) => existing.has(mutation.proccode));
    // The project's own block has other ids for its slots.
    for (const {mutation: {proccode, ids}} of same) {
        const theirs = existing.get(proccode).ids;
        for (const block of code.blocks) {
            if (block.opcode !== 'procedures_call' || block.mutation.proccode !== proccode) continue;
            const inputs = {};
            for (const name of Object.keys(block.inputs)) {
                const index = ids.indexOf(name);
                inputs[index === -1 ? name : theirs[index]] = block.inputs[name];
            }
            block.inputs = inputs;
            block.mutation.ids = theirs.slice();
        }
    }
    removeScripts(code, same.map(({topId}) => topId));
};

/** Shared blocks in the form the VM keeps them. */
const toVMBlocks = code => {
    const parents = findParents(new Map(code.blocks.map(block => [block.id, block])));
    return code.blocks.map(block => {
        const parent = parents.get(block.id);
        const out = {
            id: block.id,
            opcode: block.opcode,
            fields: {},
            inputs: {},
            next: block.next || null,
            parent: parent ? parent.id : null,
            shadow: !!block.shadow,
            topLevel: !parent
        };
        for (const name of Object.keys(block.fields)) {
            const [value, id] = block.fields[name];
            out.fields[name] = {name, value};
            if (hasOwn(VARIABLE_TYPES, name)) {
                out.fields[name].id = id;
                out.fields[name].variableType = VM_TYPES[VARIABLE_TYPES[name]];
            }
        }
        for (const name of Object.keys(block.inputs)) {
            out.inputs[name] = {name, block: block.inputs[name][0], shadow: block.inputs[name][1]};
        }
        if (!parent) {
            out.x = block.x;
            out.y = block.y;
        }
        if (block.mutation) {
            const {proccode, ids, names, defaults, warp, returns, hasnext} = block.mutation;
            out.mutation = {tagName: 'mutation', children: []};
            if (block.opcode === 'control_stop') {
                out.mutation.hasnext = String(hasnext);
            } else {
                out.mutation.proccode = proccode;
                out.mutation.argumentids = JSON.stringify(ids);
                if (names) {
                    out.mutation.argumentnames = JSON.stringify(names);
                    out.mutation.argumentdefaults = JSON.stringify(defaults);
                }
                out.mutation.warp = String(warp);
                if (returns) out.mutation.return = String(returns);
            }
        }
        return out;
    });
};

/** Loads the built-in extensions the code needs, and checks that they have all its blocks. */
const loadExtensions = async (vm, code) => {
    for (const id of extensionsOf(code)) {
        // Never a web address: only ids from our own list, and only if this VM has them built in.
        need(hasOwn(EXTENSIONS, id) && vm.extensionManager.isBuiltinExtension(id),
            `This editor doesn't have the extension "${id}", so this code can't be used.`);
        if (!vm.extensionManager.isExtensionLoaded(id)) await vm.extensionManager.loadExtensionURL(id);
        const category = vm.runtime._blockInfo.find(info => info.id === id);
        const known = new Set((category ? category.blocks.concat(category.menus) : [])
            .map(block => block.json && block.json.type));
        for (const block of code.blocks) {
            if (extensionOf(block.opcode) !== id) continue;
            need(known.has(block.opcode),
                `This code has a block this editor doesn't know (${block.opcode}), so it can't be used.`);
        }
    }
};

/**
 * Builds the blocks once without showing them. Blocks that don't fit together
 * (like a number block in a yes/no slot) would stop the editor from showing
 * all the other blocks of the sprite too, each time it's opened.
 */
const checkBlocksCanBeShown = (vm, blocks) => {
    if (!LazyScratchBlocks.isLoaded() || blocks.length === 0) return;
    const ScratchBlocks = LazyScratchBlocks.get();
    const Blocks = vm.runtime.flyoutBlocks.constructor;
    const container = new Blocks(vm.runtime, true);
    blocks.forEach(block => container.createBlock(Object.assign({}, block)));
    // A workspace that isn't on the page. Its blocks can't be drawn, but "define"
    // blocks try to draw their parts anyway, so give them something to call.
    // Blocks on the page aren't affected: BlockSvg has its own of these.
    const workspace = new ScratchBlocks.Workspace();
    const drawing = ['initSvg', 'render'].filter(name => !(name in ScratchBlocks.Block.prototype));
    drawing.forEach(name => {
        ScratchBlocks.Block.prototype[name] = () => {};
    });
    ScratchBlocks.Events.disable();
    try {
        const dom = ScratchBlocks.Xml.textToDom(`<xml xmlns="http://www.w3.org/1999/xhtml">${container.toXML()}</xml>`);
        ScratchBlocks.Xml.domToWorkspace(dom, workspace);
    } catch (e) {
        log.warn('[code library] refused blocks that do not fit together', e);
        fail('The blocks of this code don\'t fit together, so it can\'t be used.');
    } finally {
        drawing.forEach(name => {
            delete ScratchBlocks.Block.prototype[name];
        });
        workspace.dispose();
        ScratchBlocks.Events.enable();
    }
};

// Roughly how much room blocks take on the workspace.
const ROW_HEIGHT = 56;
const SCRIPT_GAP = 60;

/** How many rows of blocks a script has, to guess how tall it is. */
const countRows = (get, topId) => {
    let rows = 0;
    const todo = [topId];
    const seen = new Set();
    while (todo.length) {
        const block = get(todo.pop());
        if (!block || seen.has(block.id)) continue;
        seen.add(block.id);
        rows++;
        if (block.next) todo.push(block.next);
        for (const name of Object.keys(block.inputs)) {
            if (!name.startsWith('SUBSTACK')) continue;
            rows++;
            todo.push(block.inputs[name].block);
        }
    }
    return rows;
};

/**
 * Puts the new scripts under each other, below everything the sprite has.
 * Their comments move along with them.
 */
const placeBlocks = (target, blocks, comments) => {
    const own = target.blocks.getScripts()
        .map(id => target.blocks.getBlock(id))
        .filter(Boolean);
    let left = Infinity;
    let bottom = 0;
    for (const block of own) {
        left = Math.min(left, Number(block.x) || 0);
        const height = countRows(id => target.blocks.getBlock(id), block.id) * ROW_HEIGHT;
        bottom = Math.max(bottom, (Number(block.y) || 0) + height + SCRIPT_GAP);
    }
    if (own.length === 0) left = SCRIPT_GAP;
    let y = own.length ? bottom : SCRIPT_GAP;
    const byId = new Map(blocks.map(block => [block.id, block]));
    const moved = new Map();
    for (const block of blocks) {
        if (!block.topLevel) continue;
        moved.set(block.id, {x: left - block.x, y: y - block.y});
        block.x = left;
        block.y = y;
        y += (countRows(id => byId.get(id), block.id) * ROW_HEIGHT) + SCRIPT_GAP;
    }
    for (const comment of comments) {
        let block = byId.get(comment.block);
        while (block.parent) block = byId.get(block.parent);
        comment.x += moved.get(block.id).x;
        comment.y += moved.get(block.id).y;
    }
};

/** Shows new blocks and variables in the editor, and scrolls to the new script. */
const refreshEditor = (vm, showBlockId) => {
    vm.refreshWorkspace();
    const workspace = AddonHooks.blocklyWorkspace;
    if (!workspace) return;
    try {
        // Drawing the workspace switches this off (see containers/blocks.jsx),
        // and then new variables and custom blocks don't appear on the left.
        workspace.toolboxRefreshEnabled_ = true;
        workspace.refreshToolboxSelection_();
        if (showBlockId) workspace.centerOnBlock(showBlockId);
    } catch (e) {
        // The code is in the project; only the view isn't up to date.
    }
};

/**
 * Adds shared scripts to the sprite that's open in the editor.
 * @param {VirtualMachine} vm the editor's VM
 * @param {object} raw shared code
 * @param {{separate: boolean}} options separate: make new variables, also for
 *     names the project already has (see findSameNames)
 * @returns {Promise<{name: string, added: number}>} the sprite's name, and how many scripts were added
 */
const addScripts = async (vm, raw, {separate = false} = {}) => {
    const code = checkCode(raw);
    need(code.kind === 'script');
    await loadExtensions(vm, code);
    // From here to shareBlocksToTarget nothing waits, so the project can't
    // change between looking at it and adding to it.
    const target = vm.editingTarget;
    need(target, 'Click a sprite first. The code is added to that sprite.');
    const variables = connectVariables(vm, target, code, separate);
    connectDefinitions(vm, target, code);
    if (code.blocks.length === 0) return {name: target.getName(), added: 0};

    const blocks = toVMBlocks(code);
    checkBlocksCanBeShown(vm, blocks);
    placeBlocks(target, blocks, code.comments);
    const comments = new Map(code.comments.map(comment => [uid(), comment]));
    for (const [id, comment] of comments) blocks.find(block => block.id === comment.block).comment = id;

    const stage = vm.runtime.getTargetForStage();
    const before = new Set(Object.keys(target.blocks._blocks));
    const sharing = vm.shareBlocksToTarget(blocks, target.id);
    // Made after the call above has started: collaboration compares the
    // project before and after it, and sends what's new to the others in the
    // room (captureSharedBlocks in tsc-collab/vm-sync.js).
    const made = variables.map(variable => {
        const owner = variable.local && !target.isStage ? target : stage;
        owner.createVariable(variable.id, variable.name, VM_TYPES[variable.type], false);
        if (variable.type !== 'message') owner.variables[variable.id].value = variable.value;
        return [owner, variable.id];
    });
    try {
        await sharing;
    } catch (e) {
        made.forEach(([owner, id]) => owner.deleteVariable(id));
        throw e;
    }

    const added = Object.keys(target.blocks._blocks)
        .filter(id => !before.has(id))
        .map(id => target.blocks._blocks[id]);
    if (vm.editingTarget === target) {
        for (const block of added) {
            const comment = block.comment && comments.get(block.comment);
            if (!comment) continue;
            // As if it was just typed, so collaboration sends it too.
            target.blocks.blocklyListen({
                type: 'comment_create',
                commentId: block.comment,
                blockId: block.id,
                text: comment.text,
                xy: {x: comment.x, y: comment.y},
                width: comment.width,
                height: comment.height,
                minimized: comment.minimized
            });
        }
    }
    const tops = added.filter(block => block.topLevel);
    if (vm.editingTarget === target) refreshEditor(vm, tops.length ? tops[0].id : null);
    return {name: target.getName(), added: tops.length};
};

/** A shared sprite as a .sprite3 file, which is what the VM can add. */
const makeSprite3 = code => {
    const ids = new Map(code.blocks.map(block => [block.id, uid()]));
    const {sprite, assets} = code;
    const zip = new JSZip();
    const files = assets.map(({format, data}) => {
        const bytes = base64ToArrayBuffer(data);
        const assetId = md5(bytes);
        zip.file(`${assetId}.${format}`, bytes);
        return {assetId, dataFormat: format, md5ext: `${assetId}.${format}`};
    });
    const json = {
        isStage: false,
        name: RESERVED_SPRITE_NAMES.includes(sprite.name) ? 'Sprite' : sprite.name,
        variables: {},
        lists: {},
        broadcasts: {},
        blocks: {},
        comments: {},
        currentCostume: sprite.costume,
        costumes: sprite.costumes.map(costume => Object.assign({
            name: costume.name,
            bitmapResolution: costume.resolution,
            rotationCenterX: costume.centerX,
            rotationCenterY: costume.centerY
        }, files[costume.asset])),
        sounds: sprite.sounds.map(sound => Object.assign({
            name: sound.name,
            format: '',
            rate: sound.rate,
            sampleCount: sound.sampleCount
        }, files[sound.asset])),
        volume: sprite.volume,
        visible: sprite.visible,
        x: sprite.x,
        y: sprite.y,
        size: sprite.size,
        direction: sprite.direction,
        draggable: sprite.draggable,
        rotationStyle: sprite.rotationStyle
    };
    for (const block of toVMBlocks(code)) {
        const inputs = {};
        for (const name of Object.keys(block.inputs)) {
            const input = block.inputs[name];
            const inner = ids.get(input.block) || null;
            const shadow = ids.get(input.shadow) || null;
            // 1: only a shadow, 2: a block without shadow, 3: a block over a shadow
            if (inner === shadow) inputs[name] = [1, inner];
            else inputs[name] = shadow ? [3, inner, shadow] : [2, inner];
        }
        const fields = {};
        for (const name of Object.keys(block.fields)) {
            const {value, id} = block.fields[name];
            fields[name] = id ? [value, id] : [value];
        }
        const out = {
            opcode: block.opcode,
            next: ids.get(block.next) || null,
            parent: ids.get(block.parent) || null,
            inputs,
            fields,
            shadow: block.shadow,
            topLevel: block.topLevel
        };
        if (block.topLevel) {
            out.x = block.x;
            out.y = block.y;
        }
        if (block.mutation) out.mutation = block.mutation;
        json.blocks[ids.get(block.id)] = out;
    }
    for (const comment of code.comments) {
        const id = uid();
        const blockId = ids.get(comment.block) || null;
        json.comments[id] = {
            blockId,
            x: comment.x,
            y: comment.y,
            width: comment.width,
            height: comment.height,
            minimized: comment.minimized,
            text: comment.text
        };
        if (blockId) json.blocks[blockId].comment = id;
    }
    for (const variable of code.variables) {
        if (!variable.local) continue;
        json[variable.type === 'list' ? 'lists' : 'variables'][variable.id] = [variable.name, variable.value];
    }
    zip.file('sprite.json', JSON.stringify(json));
    return zip.generateAsync({type: 'arraybuffer'});
};

/**
 * Adds a shared sprite to the project.
 * @param {VirtualMachine} vm the editor's VM
 * @param {object} raw shared code
 * @param {{separate: boolean}} options see addScripts
 * @returns {Promise<{name: string, added: number}>} the new sprite's name, and how many scripts it has
 */
const addSprite = async (vm, raw, {separate = false} = {}) => {
    const code = checkCode(raw);
    need(code.kind === 'sprite');
    await loadExtensions(vm, code);
    const variables = connectVariables(vm, null, code, separate);
    // The sprite file only holds the sprite's own variables, so they need
    // their new ids there.
    const own = variables.filter(variable => variable.local);
    code.variables = own;
    checkBlocksCanBeShown(vm, toVMBlocks(code));
    const file = await makeSprite3(code);
    // The VM makes the variables an added sprite uses, but not its messages,
    // and then "broadcast" does nothing. Make them like the "new message"
    // menu does, so collaboration sends them to the others in the room.
    const stage = vm.runtime.getTargetForStage();
    const messages = variables.filter(variable => variable.type === 'message');
    if (vm.editingTarget) {
        for (const {id, name} of messages) {
            vm.editingTarget.blocks.blocklyListen({
                type: 'var_create',
                varId: id,
                varName: name,
                varType: VM_TYPES.message,
                isLocal: false,
                isCloud: false
            });
        }
    }
    try {
        await vm.addSprite(file);
    } catch (e) {
        throw new Error(`This sprite couldn't be added. (${(e && e.message) || e})`);
    }
    // The VM throws away messages no block uses, which can have happened while
    // the sprite was loading.
    for (const {id, name} of messages) stage.createVariable(id, name, VM_TYPES.message, false);
    // The VM made the variables for all sprites that the blocks use, but
    // empty. This call is one that collaboration sends to the others too.
    for (const variable of variables) {
        if (variable.local || variable.type === 'message') continue;
        if (!hasOwn(stage.variables, variable.id)) continue;
        vm.setVariableValue(stage.id, variable.id, variable.value);
    }
    refreshEditor(vm, null);
    return {name: vm.editingTarget.getName(), added: topBlocks(code).length};
};

/** Adds shared code of either kind (see addScripts and addSprite). */
const addCode = (vm, code, options) => (
    code && code.kind === 'sprite' ? addSprite(vm, code, options) : addScripts(vm, code, options)
);

export {
    CATEGORIES,
    LIMITS,
    addCode,
    addScripts,
    addSprite,
    checkCode,
    extensionNames,
    findMissing,
    findSameNames,
    listScripts,
    packScripts,
    packSprite
};
