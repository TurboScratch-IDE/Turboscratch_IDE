/**
 * Checks code that people share in the code library. Everything is written by
 * strangers, so it's rebuilt here from only the parts we know, and refused if
 * it could break or slow down the project it's added to.
 *
 * The server and the editor both use this, so they always agree. The editor's
 * copy is made from the server's by editor/scripts/make-code-check.mjs. It has
 * to run in both, so it uses nothing that only one of them has.
 */

/* eslint-disable valid-jsdoc */
// Made by scripts/make-code-check.mjs from collab-server/community/code-check.js.
// Change that file and run the script again.

// Per block: its shape, fields and inputs, read from the real block
// definitions by editor/scripts/make-code-check.mjs.
import BLOCK_SHAPES from './block-shapes.json';

const MB = 1024 * 1024;

const LIMITS = {
    scriptBlocks: 3000,
    spriteBlocks: 10000,
    scriptBytes: MB,
    spriteBytes: 4 * MB,
    // Blocks inside blocks, and blocks from the top to the bottom of a script.
    // Drawing takes longer and longer the further down a block is.
    nesting: 100,
    scriptLength: 500,
    variables: 500,
    listItems: 10000,
    comments: 500,
    commentLength: 8000,
    name: 200,
    proccode: 1000,
    parameters: 100,
    costumes: 300,
    sounds: 300,
    // What costumes and sounds take up. Something used twice counts twice,
    // because it's loaded twice. Files say little about it: a picture of one
    // colour or an hour of silence is tiny until it's opened.
    assetBytes: 4 * MB,
    costumePixels: 4096 * 4096,
    allCostumePixels: 4 * 4096 * 4096,
    soundSeconds: 5 * 60,
    // Stereo counts double here.
    allSoundSeconds: 15 * 60
};

// The extensions built into the editor. Others would have to be loaded from
// some web address, and a stranger's extension is a program that can do
// anything.
const EXTENSION_IDS = [
    'pen', 'music', 'videoSensing', 'text2speech', 'translate', 'makeymakey',
    'microbit', 'ev3', 'boost', 'wedo2', 'gdxfor', 'tw'
];
const CORE_PREFIXES = [
    'argument', 'colour', 'control', 'data', 'event', 'looks', 'math',
    'motion', 'operator', 'procedures', 'sensing', 'sound'
];

// Fields that hold a variable, and what kind.
const VARIABLE_TYPES = {VARIABLE: 'variable', LIST: 'list', BROADCAST_OPTION: 'message'};
// Little blocks for typing a value. Any other shadow block is a menu.
const VALUE_SHADOWS = /^(math_\w+|text|note|matrix|colour_picker)$/;
const IMAGE_FORMATS = ['svg', 'png', 'jpg', 'jpeg', 'bmp', 'gif'];
const SOUND_FORMATS = ['wav', 'mp3'];
const ROTATION_STYLES = ['all around', 'left-right', 'don\'t rotate'];

/** Something is wrong with the shared code. The message is for the person. */
class CodeError extends Error {}

const fail = message => {
    throw new CodeError(message || 'This code is broken, so it can\'t be used');
};

const need = (condition, message) => {
    if (!condition) fail(message);
};

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// ---- values ----------------------------------------------------------------

// Characters that can't be in XML: one of them would stop the editor from
// showing any of the sprite's blocks. Also half emoji (a lone surrogate).
// eslint-disable-next-line no-control-regex
const NOT_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g;
const EMOJI_OR_HALF = /[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g;

const cleanString = value => value
    .replace(NOT_XML, '')
    .replace(EMOJI_OR_HALF, match => (match.length === 2 ? match : '\ufffd'));

const cleanName = (value, max = LIMITS.name) => {
    need(typeof value === 'string');
    const name = cleanString(value);
    need(name.length > 0 && name.length <= max, 'A name in this code is too long or empty');
    return name;
};

/** Names used as keys. "__proto__" and friends mean something special in JavaScript. */
const cleanKey = value => {
    need(typeof value === 'string' && value.length > 0 && value.length <= 200);
    need(!(value in Object.prototype) && cleanString(value) === value);
    return value;
};

/** What a slot or variable can hold: text, a number or true/false. */
const cleanValue = value => {
    if (typeof value === 'string') return cleanString(value);
    need(typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)));
    return value;
};

const cleanNumber = (value, min, max, fallback) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.min(max, Math.max(min, value));
};

const cleanList = (value, max, message) => {
    if (typeof value === 'undefined') return [];
    need(Array.isArray(value));
    need(value.length <= max, message);
    return value;
};

const checkId = (value, letter) => {
    need(typeof value === 'string' && value[0] === letter && /^[a-z]\d{1,6}$/.test(value));
    return value;
};

// ---- variables ---------------------------------------------------------------

const cleanVariables = list => {
    const variables = new Map();
    for (const raw of cleanList(list, LIMITS.variables, 'This code has too many variables')) {
        need(isObject(raw));
        const id = checkId(raw.id, 'v');
        need(!variables.has(id) && Object.values(VARIABLE_TYPES).includes(raw.type));
        const variable = {id, name: cleanName(raw.name), type: raw.type};
        if (raw.type !== 'message') {
            variable.local = raw.local === true;
            if (raw.type === 'list') {
                variable.value = cleanList(raw.value, LIMITS.listItems,
                    `The list "${variable.name}" is too long. Lists can have at most ${LIMITS.listItems} things`)
                    .map(cleanValue);
            } else {
                variable.value = cleanValue(raw.value);
            }
        }
        variables.set(id, variable);
    }
    return variables;
};

// ---- blocks --------------------------------------------------------------------

/** The part of an opcode before the first "_". */
const prefixOf = opcode => opcode.slice(0, Math.max(0, opcode.indexOf('_')));

const checkOpcode = opcode => {
    need(typeof opcode === 'string' && opcode.length <= 100);
    if (hasOwn(BLOCK_SHAPES, opcode)) return opcode;
    need(/^\w+$/.test(opcode));
    const prefix = prefixOf(opcode);
    need(!prefix || CORE_PREFIXES.includes(prefix) || EXTENSION_IDS.includes(prefix),
        `This code uses an extension from another website (${prefix}). Code like that can't be shared here`);
    return fail(`This code has a block that isn't known here (${opcode}), so it can't be used`);
};

/** The extra settings of "My Blocks" and "stop" blocks. */
const cleanMutation = (opcode, raw) => {
    if (opcode === 'control_stop') {
        return {hasnext: isObject(raw) && raw.hasnext === true};
    }
    if (opcode !== 'procedures_call' && opcode !== 'procedures_prototype') {
        need(typeof raw === 'undefined');
        return null;
    }
    need(isObject(raw));
    const mutation = {
        proccode: cleanName(raw.proccode, LIMITS.proccode),
        ids: cleanList(raw.ids, LIMITS.parameters).map(cleanKey),
        warp: raw.warp === true
    };
    // The VM keeps custom blocks by their text in plain objects, where a name
    // like "constructor" finds something that isn't a custom block.
    need(!(mutation.proccode in Object.prototype),
        `A custom block can't be called "${mutation.proccode}"`);
    need(new Set(mutation.ids).size === mutation.ids.length);
    if (opcode === 'procedures_call') {
        if (raw.returns === 1 || raw.returns === 2) mutation.returns = raw.returns;
    } else {
        mutation.names = cleanList(raw.names, LIMITS.parameters).map(name => {
            need(typeof name === 'string' && name.length <= LIMITS.name);
            return cleanString(name);
        });
        mutation.defaults = cleanList(raw.defaults, LIMITS.parameters).map(cleanValue);
        need(mutation.names.length === mutation.ids.length && mutation.defaults.length === mutation.ids.length);
    }
    return mutation;
};

const cleanBlock = (raw, variables) => {
    need(isObject(raw) && isObject(raw.fields) && isObject(raw.inputs));
    const block = {id: checkId(raw.id, 'b'), opcode: checkOpcode(raw.opcode), fields: {}, inputs: {}};
    for (const name of Object.keys(raw.fields)) {
        cleanKey(name);
        const field = raw.fields[name];
        need(Array.isArray(field) && field.length >= 1 && field.length <= 2);
        if (hasOwn(VARIABLE_TYPES, name)) {
            const variable = variables.get(field[1]);
            need(variable && variable.type === VARIABLE_TYPES[name]);
            block.fields[name] = [variable.name, variable.id];
        } else {
            need(field.length === 1);
            // Only number slots can hold numbers: menus are always text.
            const value = cleanValue(field[0]);
            block.fields[name] = [/^math_|^note$/.test(block.opcode) ? value : String(value)];
        }
    }
    for (const name of Object.keys(raw.inputs)) {
        cleanKey(name);
        const input = raw.inputs[name];
        need(Array.isArray(input) && input.length === 2);
        block.inputs[name] = [checkId(input[0], 'b'), input[1] === null ? null : checkId(input[1], 'b')];
    }
    if (raw.next !== null && typeof raw.next !== 'undefined') block.next = checkId(raw.next, 'b');
    if (raw.shadow === true) block.shadow = true;
    const mutation = cleanMutation(block.opcode, raw.mutation);
    if (mutation) block.mutation = mutation;
    return block;
};

/** The shape of a block: 'hat', 'stack', 'cap', 'reporter', 'boolean' or 'prototype'. */
const shapeOf = ({opcode, mutation}) => {
    // These two depend on their settings, so the table can't know.
    if (opcode === 'procedures_call') return mutation.returns ? 'boolean' : 'stack';
    if (opcode === 'control_stop') return mutation.hasnext ? 'stack' : 'cap';
    if (opcode === 'procedures_prototype') return 'prototype';
    return BLOCK_SHAPES[opcode].shape;
};

/**
 * What goes into each input of a block:
 *   'value', 'boolean', 'blocks' (blocks go inside), 'prototype', 'parameter',
 *   or the opcode of the menu that's in it when nothing else is
 * @param {{opcode: string, mutation: ?object}} block a block of shared code
 * @returns {object} the kinds by the inputs' names
 */
const inputKinds = ({opcode, mutation}) => {
    if (opcode === 'procedures_definition') return {custom_block: 'prototype'};
    if (opcode !== 'procedures_call' && opcode !== 'procedures_prototype') return BLOCK_SHAPES[opcode].inputs;
    const kinds = {};
    const types = Array.from(mutation.proccode.matchAll(/(?:^|[^\\])%([nbs])/g), match => match[1]);
    mutation.ids.forEach((id, i) => {
        kinds[id] = types[i] === 'b' ? 'boolean' : 'value';
        if (opcode === 'procedures_prototype') kinds[id] = 'parameter';
    });
    return kinds;
};

/**
 * Checks one block the way Blockly does when you drop it somewhere: it has all
 * its menus, and what's in its slots fits in there. The VM trusts blocks to be
 * complete, and stops running everything if one isn't.
 */
const checkBlockFits = (block, blocks) => {
    const missing = `A part of a "${block.opcode}" block is missing or wrong, so this code can't be used`;
    const {fields} = BLOCK_SHAPES[block.opcode];
    need(Object.keys(block.fields).length === fields.length &&
        fields.every(name => hasOwn(block.fields, name)), missing);

    const kinds = inputKinds(block);
    need(Object.keys(block.inputs).every(name => hasOwn(kinds, name)), missing);
    for (const name of Object.keys(kinds)) {
        const kind = kinds[name];
        const isMenu = hasOwn(BLOCK_SHAPES, kind);
        if (!hasOwn(block.inputs, name)) {
            // Slots for blocks and conditions can be empty, and a typed value
            // that's gone counts as 0. But a menu's slot always has something
            // in it: the menu, or a block that was dropped on it.
            need(!isMenu && kind !== 'prototype', missing);
            continue;
        }
        const [innerId, shadowId] = block.inputs[name];
        const inner = blocks.get(innerId);
        const shape = shapeOf(inner);
        need(!inner.shadow || innerId === shadowId, missing);
        if (kind === 'blocks') {
            need((shape === 'stack' || shape === 'cap') && shadowId === null, missing);
        } else if (kind === 'prototype' || kind === 'parameter') {
            need(shadowId === null || shadowId === innerId, missing);
            need(kind === 'prototype' ? shape === kind : inner.opcode.startsWith('argument_reporter_'), missing);
        } else {
            need(shape === 'boolean' || (shape === 'reporter' && kind !== 'boolean'), missing);
            if (shadowId !== null) {
                const shadow = blocks.get(shadowId).opcode;
                need(isMenu ? shadow === kind : (kind === 'value' && VALUE_SHADOWS.test(shadow)), missing);
            }
        }
    }

    if (block.next) {
        need(['hat', 'stack'].includes(shapeOf(block)), missing);
        const next = blocks.get(block.next);
        need(!next.shadow && ['stack', 'cap'].includes(shapeOf(next)), missing);
    }
};

/**
 * Which block each block hangs in or under.
 * @param {Map<string, object>} blocks blocks by id
 * @returns {Map<string, object>} the parents by the block's id
 */
const findParents = blocks => {
    const parents = new Map();
    const claim = (id, parent) => {
        // A block can only be in one place.
        need(blocks.has(id) && !parents.has(id));
        parents.set(id, parent);
    };
    for (const block of blocks.values()) {
        if (block.next) claim(block.next, block);
        for (const [inner, shadow] of Object.values(block.inputs)) {
            claim(inner, block);
            if (shadow !== null && shadow !== inner) claim(shadow, block);
        }
    }
    return parents;
};

/**
 * Checks that the blocks fit together: every block hangs in exactly one place,
 * and following them always ends. Which block belongs to which is worked out
 * here instead of believed.
 * @returns {Set<string>} the blocks that start a script
 */
const checkBlockTree = blocks => {
    const parents = findParents(blocks);
    const tops = new Set();
    const todo = [];
    for (const block of blocks.values()) {
        for (const [, shadow] of Object.values(block.inputs)) {
            need(shadow === null || blocks.get(shadow).shadow);
        }
        checkBlockFits(block, blocks);
        if (parents.has(block.id)) continue;
        need(!block.shadow && block.opcode !== 'procedures_prototype');
        tops.add(block.id);
        todo.push([block, 0, 1]);
    }
    let seen = 0;
    while (todo.length) {
        const [block, nesting, length] = todo.pop();
        seen++;
        need(nesting <= LIMITS.nesting && length <= LIMITS.scriptLength,
            `A script in this code is too long. It can have at most ${LIMITS.scriptLength} blocks under each other`);
        if (block.next) todo.push([blocks.get(block.next), nesting, length + 1]);
        for (const [inner, shadow] of Object.values(block.inputs)) {
            todo.push([blocks.get(inner), nesting + 1, length + 1]);
            if (shadow !== null && shadow !== inner) todo.push([blocks.get(shadow), nesting + 1, length + 1]);
        }
    }
    // Blocks in a circle all have a parent, so no script ever reaches them.
    need(seen === blocks.size);
    return tops;
};

/**
 * TurboWarp reads settings from some comments: "_twconfig_" ones change the
 * whole project (its speed, its limits), and lines that start with "tw" change
 * how a script runs. "tw stuck" only makes a script safer, so that one may stay.
 */
const isSettingsComment = text => text.includes('_twconfig_') || text.split('\n').some(line => (
    /^tw\b/.test(line) && !/^tw(\s+stuck)*\s*$/.test(line)
));

const cleanComments = (list, blocks, isSprite) => {
    const taken = new Set();
    return cleanList(list, LIMITS.comments, 'This code has too many comments')
        .map(raw => {
            need(isObject(raw) && typeof raw.text === 'string');
            need(raw.text.length <= LIMITS.commentLength, 'A comment in this code is too long');
            const block = raw.block === null && isSprite ? null : checkId(raw.block, 'b');
            need(block === null || (blocks.has(block) && !taken.has(block)));
            taken.add(block);
            return {
                block,
                text: cleanString(raw.text),
                x: cleanNumber(raw.x, -1e6, 1e6, 0),
                y: cleanNumber(raw.y, -1e6, 1e6, 0),
                width: cleanNumber(raw.width, 10, 5000, 200),
                height: cleanNumber(raw.height, 10, 5000, 200),
                minimized: raw.minimized === true
            };
        })
        // Left out and not refused: the code works the same without them.
        .filter(comment => !isSettingsComment(comment.text));
};

// ---- how big pictures and sounds really are ----------------------------------------

const ascii = (bytes, start, length) => String.fromCharCode(...bytes.subarray(start, start + length));

const fromBase64 = text => {
    // Looks for one wrong character instead of matching megabytes of right ones.
    need(text.length > 0 && text.length % 4 === 0 && !/[^A-Za-z0-9+/]/.test(text.replace(/[=]{1,2}$/, '')));
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
};

const BROKEN_ASSET = 'A costume or sound in this sprite is broken, so it can\'t be shared';

/** Width x height of a bitmap picture, read from the start of the file. */
const bitmapPixels = bytes => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    need(bytes.length >= 26, BROKEN_ASSET);
    if (ascii(bytes, 0, 8) === '\x89PNG\r\n\x1a\n' && ascii(bytes, 12, 4) === 'IHDR') {
        return view.getUint32(16) * view.getUint32(20);
    }
    if (ascii(bytes, 0, 4) === 'GIF8') return view.getUint16(6, true) * view.getUint16(8, true);
    if (ascii(bytes, 0, 2) === 'BM') {
        // The oldest kind of BMP has smaller numbers.
        if (view.getUint32(14, true) === 12) return view.getUint16(18, true) * view.getUint16(20, true);
        return Math.abs(view.getInt32(18, true) * view.getInt32(22, true));
    }
    need(bytes[0] === 0xff && bytes[1] === 0xd8, BROKEN_ASSET);
    // JPEG: a row of parts that each say how long they are.
    let position = 2;
    while (position + 9 < bytes.length) {
        if (bytes[position] !== 0xff) {
            position++;
            continue;
        }
        const marker = bytes[position + 1];
        // C0-CF say the size, except these three, which are something else.
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
            return view.getUint16(position + 5) * view.getUint16(position + 7);
        }
        const hasLength = marker !== 0xff && marker !== 0 && marker !== 1 && !(marker >= 0xd0 && marker <= 0xd8);
        position += hasLength ? 2 + view.getUint16(position + 2) : 1;
    }
    return fail(BROKEN_ASSET);
};

/** "&#51;" is another way to write "3" in an SVG. */
const decodeLetters = text => text.replace(/&#(x[0-9a-f]{1,6}|\d{1,7});/gi, (match, code) => {
    const number = code[0].toLowerCase() === 'x' ? parseInt(code.slice(1), 16) : Number(code);
    return number <= 0x10ffff ? String.fromCodePoint(number) : '';
});

const UNITS = {'': 1, 'px': 1, 'pt': 4 / 3, 'pc': 16, 'em': 16, 'ex': 8, 'mm': 3.8, 'cm': 38, 'in': 96};

/** "12.5px" → 12.5. Percentages and the like say nothing, so they're 0. */
const svgLength = text => {
    const short = decodeLetters(text || '').trim();
    need(short.length <= 60, BROKEN_ASSET);
    const match = /^\+?(\d*(?:\.\d+)?(?:e\+?\d+)?)\s*([a-z]*)$/i.exec(short);
    if (!match) return 0;
    const unit = match[2].toLowerCase();
    return hasOwn(UNITS, unit) ? Number(match[1]) * UNITS[unit] : 0;
};

// How often an SVG can say "draw that part again" (<use>). Parts that use
// parts that use parts... make a tiny file take forever to draw.
const MAX_SVG_USES = 20;

/** Leaves out everything from each `start` to the next `end`. */
const cutOut = (text, start, end) => {
    const parts = [];
    let position = 0;
    for (;;) {
        const from = text.indexOf(start, position);
        const to = from === -1 ? -1 : text.indexOf(end, from + start.length);
        if (to === -1) break;
        parts.push(text.slice(position, from));
        position = to + end.length;
    }
    return parts.join('') + text.slice(position);
};

// Where a picture inside an SVG can start: at the beginning of an attribute, of
// a url(...) or of a piece of a list. "Data: 5" in a normal text is no picture.
const DATA_URL = /["'(;,=]\s*data:/gi;

/** How many pixels the pictures inside an SVG have. */
const picturesInside = raw => {
    // Other ways to write the same address that browsers understand: letters
    // as numbers, in the way of XML or CSS, and line breaks in the middle.
    const text = decodeLetters(raw)
        .replace(/\\([0-9a-f]{1,6})\s?/gi, (match, code) => decodeLetters(`&#x${code};`))
        .replace(/[\t\n\r\\]/g, '');
    // An address that's cut in pieces is only made to hide something.
    const inOnePiece = cutOut(cutOut(text, '<!--', '-->'), '<?', '?>').replace(/<!\[CDATA\[|\]\]>/g, '');
    const count = where => (where.match(DATA_URL) || []).length;
    need(count(inOnePiece) <= count(text), BROKEN_ASSET);

    let pixels = 0;
    let pictures = 0;
    for (const match of text.matchAll(DATA_URL)) {
        const start = match.index + match[0].length;
        const [type] = text.slice(start, start + 200).split(',');
        // Browsers look at what's in it and not at what it says it is. So
        // everything has to be a picture that can be measured.
        need(/^image\/(png|jpe?g|gif|bmp);(.*;)?base64$/i.test(type), BROKEN_ASSET);
        need(++pictures <= LIMITS.costumes, BROKEN_ASSET);
        const notBase64 = /[^A-Za-z0-9+/=\s]/g;
        notBase64.lastIndex = start + type.length + 1;
        const end = notBase64.exec(text);
        need(end && end[0] !== '%', BROKEN_ASSET);
        const data = text.slice(start + type.length + 1, end.index).replace(/[\s=]/g, '');
        need(data.length % 4 !== 1, BROKEN_ASSET);
        pixels += bitmapPixels(fromBase64(data.padEnd(Math.ceil(data.length / 4) * 4, '=')));
    }
    return pixels;
};

/** How many pixels an SVG and the pictures inside it have at normal size. */
const svgPixels = bytes => {
    const text = new TextDecoder().decode(bytes);
    // These can hide anything: names for pieces of text (that also grow
    // without end), and attributes that a tag has without saying so.
    need(!/<!(ENTITY|ATTLIST)/i.test(text), BROKEN_ASSET);
    let pixels = picturesInside(text);
    let uses = 0;

    // Goes through the tags by hand: one search with quotes and all in it
    // could take forever on text that's made for that. The letters aren't
    // decoded here: a decoded quote or < looks like the end of something it isn't.
    let found = false;
    let position = text.indexOf('<');
    const skipTo = end => {
        const at = text.indexOf(end, position);
        need(at !== -1, BROKEN_ASSET);
        position = at + end.length;
    };
    while (position !== -1) {
        if (text.startsWith('<!--', position)) {
            skipTo('-->');
        } else if (text.startsWith('<![CDATA[', position)) {
            skipTo(']]>');
        } else if (text.startsWith('<?', position)) {
            skipTo('?>');
        } else if (/[!/]/.test(text[position + 1] || '')) {
            skipTo('>');
        } else {
            const [, name] = /^<(?:[\w.-]{1,50}:)?([\w.-]{0,50})/.exec(text.slice(position, position + 110)) || [];
            const start = position;
            let quote = null;
            while (position < text.length && (quote || text[position] !== '>')) {
                const letter = text[position++];
                if (quote) {
                    if (letter === quote) quote = null;
                } else if (letter === '"' || letter === '\'') {
                    quote = letter;
                }
            }
            need(position < text.length, BROKEN_ASSET);
            if (name === 'use') need(++uses <= MAX_SVG_USES, 'A costume in this sprite is too complicated to share');
            if (name === 'svg') {
                found = true;
                const attributes = {};
                // Names can have any letters, and are only looked at from their
                // start, or a very long one would be tried from every letter.
                for (const [, key, double, single] of text.slice(start, position)
                    .matchAll(/(?<![^\s="'<>])([^\s="'<>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
                    if (['width', 'height', 'viewBox'].includes(key)) attributes[key] = double || single || '';
                }
                const box = (attributes.viewBox || '').trim().split(/[\s,]+/)
                    .map(svgLength);
                pixels += Math.max(
                    svgLength(attributes.width) * svgLength(attributes.height),
                    (box[2] || 0) * (box[3] || 0)
                );
            }
        }
        position = text.indexOf('<', position);
    }
    need(found, BROKEN_ASSET);
    return pixels;
};

/** Seconds and channels of a WAV file, worked out from how much sound data it has. */
const wavLength = bytes => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    need(bytes.length >= 44 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WAVE', BROKEN_ASSET);
    let format = null;
    let position = 12;
    while (position + 8 <= bytes.length) {
        const part = ascii(bytes, position, 4);
        const start = position + 8;
        const size = Math.min(view.getUint32(position + 4, true), bytes.length - start);
        if (part === 'fmt ' && size >= 16) {
            const code = view.getUint16(start, true);
            format = {
                // 0xfffe: "the real one is further on"
                code: code === 0xfffe && size >= 26 ? view.getUint16(start + 24, true) : code,
                channels: view.getUint16(start + 2, true),
                rate: view.getUint32(start + 4, true),
                block: view.getUint16(start + 12, true),
                bits: view.getUint16(start + 14, true),
                samplesPerBlock: size >= 20 ? view.getUint16(start + 18, true) : 0
            };
        } else if (part === 'data') {
            need(format && format.channels >= 1 && format.channels <= 8 && format.rate >= 1, BROKEN_ASSET);
            let samples = 0;
            if (format.code === 2 || format.code === 17) {
                // ADPCM: Scratch's own way to make sounds smaller.
                need(format.block >= 1 && format.samplesPerBlock >= 1, BROKEN_ASSET);
                samples = Math.ceil(size / format.block) * format.samplesPerBlock;
            } else {
                // Plain (1), with decimals (3), or as in telephones (6 and 7).
                need([1, 3, 6, 7].includes(format.code) && format.bits >= 1, BROKEN_ASSET);
                samples = size / Math.ceil(format.bits / 8) / format.channels;
            }
            return {seconds: samples / format.rate, channels: format.channels};
        }
        // Parts start at an even place.
        position = start + size + (size % 2);
    }
    return fail(BROKEN_ASSET);
};

// Thousands of bits per second, by MPEG version and layer.
const MP3_BITRATES = {
    '1 1': [32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
    '1 2': [32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
    '1 3': [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
    '2 1': [32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
    '2 2': [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
    '2 3': [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
};
const MP3_RATES = [44100, 48000, 32000];

/** One piece of an MP3 file, or null if there's none here. */
const mp3Frame = (bytes, position) => {
    if (bytes[position] !== 0xff || (bytes[position + 1] & 0xe0) !== 0xe0) return null;
    const versionBits = (bytes[position + 1] >> 3) & 3;
    const layer = 4 - ((bytes[position + 1] >> 1) & 3);
    const bitrateNumber = bytes[position + 2] >> 4;
    const rateNumber = (bytes[position + 2] >> 2) & 3;
    if (versionBits === 1 || layer === 4 || bitrateNumber === 0 || bitrateNumber === 15 || rateNumber === 3) {
        return null;
    }
    const version = versionBits === 3 ? 1 : 2;
    const slowdown = {3: 1, 2: 2, 0: 4}[versionBits];
    const rate = MP3_RATES[rateNumber] / slowdown;
    const bitrate = MP3_BITRATES[`${version} ${layer}`][bitrateNumber - 1] * 1000;
    const padding = (bytes[position + 2] >> 1) & 1;
    const samples = layer === 1 ? 384 : (layer === 3 && version === 2 ? 576 : 1152);
    const length = layer === 1 ?
        (Math.floor(12 * bitrate / rate) + padding) * 4 :
        Math.floor(samples / 8 * bitrate / rate) + padding;
    return {seconds: samples / rate, length, channels: (bytes[position + 3] >> 6) === 3 ? 1 : 2};
};

/** Seconds and channels of an MP3 file: adds up its pieces, like a player does. */
const mp3Length = bytes => {
    let position = 0;
    // Titles and such come first, with their length in 4 x 7 bits.
    while (bytes.length > position + 10 && ascii(bytes, position, 3) === 'ID3') {
        let size = 0;
        for (let i = 6; i < 10; i++) size = (size * 128) + (bytes[position + i] & 0x7f);
        position += 10 + size;
    }
    while (position < bytes.length && bytes[position] === 0) position++;
    // Browsers look at what's inside and not at the name, so another kind of
    // file (that could hold hours of silence) must not pass as MP3.
    need(position + 4 <= bytes.length && mp3Frame(bytes, position), BROKEN_ASSET);
    let seconds = 0;
    let channels = 1;
    while (position + 4 <= bytes.length) {
        const frame = mp3Frame(bytes, position);
        if (frame) {
            seconds += frame.seconds;
            channels = Math.max(channels, frame.channels);
            position += Math.max(1, frame.length);
        } else {
            position++;
        }
    }
    return {seconds, channels};
};

// ---- sprites -----------------------------------------------------------------------

/** A costume's or sound's file, and what it takes up once it's loaded. */
const cleanAsset = raw => {
    need(isObject(raw) && typeof raw.data === 'string');
    const {format, data} = raw;
    need(IMAGE_FORMATS.includes(format) || SOUND_FORMATS.includes(format));
    // Before decoding it, which takes a while for something huge.
    need(data.length <= Math.ceil(LIMITS.assetBytes / 3) * 4, 'A costume or sound in this sprite is too big. ' +
        `Together they can be at most ${LIMITS.assetBytes / MB} MB`);
    const bytes = fromBase64(data);
    const measured = {asset: {format, data}, bytes: bytes.length, pixels: 0, seconds: 0, channels: 0};
    if (format === 'svg') measured.pixels = svgPixels(bytes);
    else if (format === 'wav') Object.assign(measured, wavLength(bytes));
    else if (format === 'mp3') Object.assign(measured, mp3Length(bytes));
    else measured.pixels = bitmapPixels(bytes);
    need(Number.isFinite(measured.pixels) && Number.isFinite(measured.seconds), BROKEN_ASSET);
    return measured;
};

const cleanSprite = (raw, rawAssets) => {
    need(isObject(raw));
    const files = cleanList(rawAssets, LIMITS.costumes + LIMITS.sounds).map(cleanAsset);
    const used = new Set();
    const total = {bytes: 0, pixels: 0, seconds: 0};
    const useFile = (number, formats) => {
        need(Number.isInteger(number) && number >= 0 && number < files.length);
        const file = files[number];
        need(formats.includes(file.asset.format));
        used.add(number);
        total.bytes += file.bytes;
        total.pixels += file.pixels;
        total.seconds += file.seconds * file.channels;
        return file;
    };
    const costumes = cleanList(raw.costumes, LIMITS.costumes, 'This sprite has too many costumes').map(costume => {
        need(isObject(costume));
        const name = cleanName(costume.name);
        const {pixels} = useFile(costume.asset, IMAGE_FORMATS);
        need(pixels <= LIMITS.costumePixels,
            `The costume "${name}" is too big. It can have at most 4096 x 4096 pixels`);
        return {
            name,
            asset: costume.asset,
            centerX: cleanNumber(costume.centerX, -1e5, 1e5, 0),
            centerY: cleanNumber(costume.centerY, -1e5, 1e5, 0),
            resolution: costume.resolution === 2 ? 2 : 1
        };
    });
    need(costumes.length > 0, 'This sprite has no costume');
    const sounds = cleanList(raw.sounds, LIMITS.sounds, 'This sprite has too many sounds').map(sound => {
        need(isObject(sound));
        const name = cleanName(sound.name);
        const {seconds} = useFile(sound.asset, SOUND_FORMATS);
        need(seconds <= LIMITS.soundSeconds,
            `The sound "${name}" is too long. It can be at most ${LIMITS.soundSeconds / 60} minutes`);
        return {
            name,
            asset: sound.asset,
            rate: Math.round(cleanNumber(sound.rate, 0, 1e6, 48000)),
            sampleCount: Math.round(cleanNumber(sound.sampleCount, 0, 1e9, 0))
        };
    });
    need(used.size === files.length);
    need(total.bytes <= LIMITS.assetBytes, 'The costumes and sounds of this sprite are too big. ' +
        `Together they can be at most ${LIMITS.assetBytes / MB} MB`);
    need(total.pixels <= LIMITS.allCostumePixels, 'The costumes of this sprite have too many pixels together. ' +
        'Make them smaller or share fewer');
    need(total.seconds <= LIMITS.allSoundSeconds, 'The sounds of this sprite are too long together. ' +
        'Make them shorter or share fewer');
    return {
        sprite: {
            name: cleanName(raw.name),
            costumes,
            sounds,
            costume: Math.round(cleanNumber(raw.costume, 0, costumes.length - 1, 0)),
            x: cleanNumber(raw.x, -1e5, 1e5, 0),
            y: cleanNumber(raw.y, -1e5, 1e5, 0),
            size: cleanNumber(raw.size, 0, 1e4, 100),
            direction: cleanNumber(raw.direction, -180, 180, 90),
            rotationStyle: ROTATION_STYLES.includes(raw.rotationStyle) ? raw.rotationStyle : ROTATION_STYLES[0],
            volume: cleanNumber(raw.volume, 0, 100, 100),
            visible: raw.visible !== false,
            draggable: raw.draggable === true
        },
        assets: files.map(file => file.asset)
    };
};

// ---- all of it -----------------------------------------------------------------------

/**
 * Checks shared code and rebuilds it from only the parts we know.
 * @param {*} raw what someone sent (see code-share.js in the editor for how it looks)
 * @returns {object} clean code that's safe to keep, show and add
 * @throws {CodeError} with a message for the person, if something is wrong with it
 */
const checkCode = raw => {
    need(isObject(raw) && (raw.kind === 'script' || raw.kind === 'sprite'));
    need(raw.version === 1, 'This code was made with a different version of TurboScratch. ' +
        'Reload the page to get the newest editor');
    const isSprite = raw.kind === 'sprite';
    const variables = cleanVariables(raw.variables);
    const maxBlocks = isSprite ? LIMITS.spriteBlocks : LIMITS.scriptBlocks;
    const list = cleanList(raw.blocks, maxBlocks, `That's too much code. It can have at most ${maxBlocks} blocks`);
    const blocks = new Map();
    for (const rawBlock of list) {
        const block = cleanBlock(rawBlock, variables);
        need(!blocks.has(block.id));
        blocks.set(block.id, block);
    }
    const tops = checkBlockTree(blocks);
    need(isSprite || tops.size > 0, 'There are no blocks in this code');
    for (const rawBlock of list) {
        if (!tops.has(rawBlock.id)) continue;
        const block = blocks.get(rawBlock.id);
        block.x = cleanNumber(rawBlock.x, -1e6, 1e6, 0);
        block.y = cleanNumber(rawBlock.y, -1e6, 1e6, 0);
    }
    const code = {
        version: 1,
        kind: raw.kind,
        blocks: Array.from(blocks.values()),
        variables: Array.from(variables.values()),
        comments: cleanComments(raw.comments, blocks, isSprite)
    };
    const {sprite, assets} = isSprite ? cleanSprite(raw.sprite, raw.assets) : {};
    if (isSprite) code.sprite = sprite;
    const bytes = new TextEncoder().encode(JSON.stringify(code)).length;
    need(bytes <= (isSprite ? LIMITS.spriteBytes : LIMITS.scriptBytes), 'That\'s too much code to share at once');
    if (isSprite) code.assets = assets;
    return code;
};

/** The blocks that start a script, in the order they were shared. */
const topBlocks = code => {
    const inside = new Set();
    for (const block of code.blocks) {
        if (block.next) inside.add(block.next);
        for (const input of Object.values(block.inputs)) input.forEach(id => inside.add(id));
    }
    return code.blocks.filter(block => !inside.has(block.id));
};

export {
    BLOCK_SHAPES,
    CORE_PREFIXES,
    CodeError,
    EXTENSION_IDS,
    LIMITS,
    VARIABLE_TYPES,
    checkCode,
    cleanString,
    findParents,
    inputKinds,
    prefixOf,
    topBlocks
};
