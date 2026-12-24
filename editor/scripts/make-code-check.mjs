/* eslint-disable valid-jsdoc */
/**
 * @fileoverview
 * Makes the files that the code library uses to check shared code (see
 * collab-server/community/code-check.js). Run it after changing that file, or
 * after adding or changing a block (in the editor folder):
 *
 *   node --import ./test/register-hooks.mjs scripts/make-code-check.mjs
 *
 *  - block-shapes.json: for every block that shared code may use, its shape and
 *    which fields and inputs it has. Read from the real block definitions, in a
 *    real Blockly, so nobody has to keep a list by hand.
 *  - the editor's copy of code-check.js. The server is put online without the
 *    editor's files, so both need their own.
 *
 * test/tsc-code-check.test.mjs fails when one of them isn't up to date.
 */

import fs from 'node:fs';
import {registerHooks} from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import VM from 'scratch-vm';
import defineEditorBlocks from '../src/lib/blocks.js';
import {installOurBlocks} from '../src/lib/tsc-blocks/index.js';
import LazyScratchBlocks from '../src/lib/tw-lazy-scratch-blocks.js';

const editorFolder = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverFolder = path.join(editorFolder, '..', 'collab-server', 'community');
const libFolder = path.join(editorFolder, 'src', 'lib', 'tsc-community');

/** The extensions that are built into the editor (shared code may use no others). */
const EXTENSIONS = [
    'pen', 'music', 'videoSensing', 'text2speech', 'translate', 'makeymakey',
    'microbit', 'ev3', 'boost', 'wedo2', 'gdxfor', 'tw'
];

// Blocks that only the editor's own dialogs use, and Blockly's examples.
const NOT_FOR_PROJECTS = /^(extension_|argument_editor_|procedures_declaration$)/;

// Menus of blocks that aren't in the palette, which is where the others come from.
const MENUS_OF_HIDDEN_BLOCKS = {
    event_whentouchingobject: {TOUCHINGOBJECTMENU: 'event_touchingobjectmenu'}
};

// Little blocks for typing a value. Any other shadow block is a menu.
const VALUE_SHADOWS = /^(math_|text$|note$|matrix$|colour_picker$)/;

// The palette imports the editor's themes for its colours, with pictures and all.
// Colours don't matter here, so it gets this instead.
const NO_COLORS = `data:text/javascript,${encodeURIComponent(
    'export const defaultBlockColors = new Proxy({}, {get: () => ({})});'
)}`;
const loadPalette = async () => {
    const hooks = registerHooks({
        resolve: (specifier, context, nextResolve) => (
            specifier === './themes' ? {url: NO_COLORS, shortCircuit: true} : nextResolve(specifier, context)
        )
    });
    try {
        return (await import('../src/lib/make-toolbox-xml.js')).default;
    } finally {
        hooks.deregister();
    }
};

/** Loads the real scratch-blocks. It only needs to think there's a page around it. */
const loadScratchBlocks = () => {
    const element = () => ({
        style: {}, setAttribute () {}, getAttribute () {}, appendChild () {}
    });
    const page = {
        navigator: {userAgent: '', platform: '', appVersion: '', product: ''},
        location: {href: '', protocol: '', search: ''},
        document: {
            documentElement: element(),
            head: element(),
            body: element(),
            createElement: element,
            createElementNS: element,
            createTextNode: element,
            getElementsByTagName: () => [],
            addEventListener () {}
        },
        console,
        setTimeout,
        clearTimeout,
        addEventListener () {},
        Element: class {},
        HTMLElement: class {},
        Node: class {}
    };
    page.window = page;
    page.self = page;
    vm.createContext(page);
    // In the order of scratch-blocks/shim/vertical.js
    for (const file of [
        'blockly_compressed_vertical.js',
        'blocks_compressed.js',
        'blocks_compressed_vertical.js',
        'msg/messages.js',
        'msg/scratch_msgs.js'
    ]) {
        const code = fs.readFileSync(path.join(editorFolder, 'node_modules', 'scratch-blocks', file), 'utf8');
        vm.runInContext(code, page, {filename: file});
    }
    // Blocks with a picture in them ask this for the pictures' folder.
    page.Blockly.mainWorkspace = {options: {pathToMedia: ''}};
    return page.Blockly;
};

/** Which menu is in which slot, from the palette's XML: {opcode: {INPUT: menuOpcode}}. */
const readMenus = xml => {
    const menus = {};
    const open = [];
    for (const [, close, tag, attributes, empty] of xml.matchAll(/<(\/?)([a-z]+)([^>]*?)(\/?)>/g)) {
        if (close) {
            open.pop();
            continue;
        }
        const attribute = name => (new RegExp(`\\b${name}="([^"]*)"`).exec(attributes) || [])[1];
        if (tag === 'shadow' && !VALUE_SHADOWS.test(attribute('type'))) {
            const [block, value] = open.slice(-2);
            menus[block.type] = Object.assign({}, menus[block.type], {[value.name]: attribute('type')});
        }
        if (!empty) open.push({type: attribute('type'), name: attribute('name')});
    }
    return menus;
};

/**
 * @returns {Promise<object>} for each opcode:
 *   shape: 'hat', 'stack', 'cap' (nothing fits under it), 'reporter' or 'boolean'
 *   fields: names of the fields that a saved block always has
 *   inputs: per input 'value', 'boolean', 'blocks' (blocks go inside), or the
 *     opcode of the menu that's in it when nothing else is
 */
const makeBlockShapes = async () => {
    const makeToolboxXML = await loadPalette();
    const Blockly = loadScratchBlocks();
    const scratchVM = new VM();
    installOurBlocks(scratchVM);
    await scratchVM.loadProject({
        targets: [{
            isStage: true,
            name: 'Stage',
            variables: {},
            lists: {},
            broadcasts: {},
            blocks: {},
            comments: {},
            costumes: [{
                name: 'backdrop1',
                assetId: 'cd21514d0531fdffb22204e0ec5ed84a',
                md5ext: 'cd21514d0531fdffb22204e0ec5ed84a.svg',
                dataFormat: 'svg'
            }],
            sounds: []
        }],
        monitors: [],
        extensions: [],
        meta: {semver: '3.0.0'}
    });
    const realLazy = Object.assign({}, LazyScratchBlocks);
    Object.assign(LazyScratchBlocks, {get: () => Blockly, isLoaded: () => true});
    try {
        defineEditorBlocks(scratchVM);
        for (const id of EXTENSIONS) scratchVM.extensionManager.loadExtensionIdSync(id);
        for (const category of scratchVM.runtime._blockInfo) {
            const custom = Object.values(category.customFieldTypes).map(type => type.scratchBlocksDefinition);
            for (const list of [custom, category.menus, category.blocks]) {
                Blockly.defineBlocksWithJsonArray(list.map(block => block.json).filter(Boolean));
            }
        }

        const menus = Object.assign({}, MENUS_OF_HIDDEN_BLOCKS);
        for (const isStage of [true, false]) {
            // Some blocks are only for sprites, or only for the stage.
            const extensionsXML = scratchVM.runtime.getBlocksXML({isStage});
            Object.assign(menus, readMenus(makeToolboxXML(false, isStage, 'id', extensionsXML)));
        }

        const workspace = new Blockly.Workspace();
        workspace.enableProcedureReturns = () => {};
        Blockly.Events.disable();
        const shapes = {};
        for (const opcode of Object.keys(Blockly.Blocks).sort()) {
            // Without init() it's a folder of Blockly's code and not a block.
            if (NOT_FOR_PROJECTS.test(opcode) || typeof Blockly.Blocks[opcode].init !== 'function') continue;
            const block = workspace.newBlock(opcode);
            let shape = null;
            if (block.outputConnection) {
                const type = block.outputConnection.check_;
                // Without a type it fits everywhere, also in a < > slot.
                shape = type === null || type.includes('Boolean') ? 'boolean' : 'reporter';
            } else if (block.previousConnection) {
                shape = block.nextConnection ? 'stack' : 'cap';
            } else {
                shape = 'hat';
            }
            const fields = block.inputList.flatMap(input => input.fieldRow)
                .filter(field => field.name && field.SERIALIZABLE)
                .map(field => field.name);
            const inputs = {};
            for (const input of block.inputList) {
                if (!input.connection) continue;
                const type = input.connection.check_;
                if (type !== null && !type.includes('Boolean')) throw new Error(`Unknown slot type in ${opcode}`);
                let kind = type === null ? 'value' : 'boolean';
                if (input.type === Blockly.NEXT_STATEMENT) kind = 'blocks';
                inputs[input.name] = (menus[opcode] && menus[opcode][input.name]) || kind;
            }
            shapes[opcode] = {shape, fields, inputs};
        }
        for (const opcode of Object.keys(menus)) {
            for (const name of Object.keys(menus[opcode])) {
                if (!shapes[opcode] || shapes[opcode].inputs[name] !== menus[opcode][name]) {
                    throw new Error(`The palette has a menu in ${opcode}, ${name}, but the block doesn't`);
                }
            }
        }
        return shapes;
    } finally {
        Blockly.Events.enable();
        Object.assign(LazyScratchBlocks, realLazy);
        scratchVM.quit();
    }
};

/** One block per line, so a change is easy to see. */
const shapesToText = shapes => `{\n${Object.keys(shapes)
    .map(opcode => `  ${JSON.stringify(opcode)}: ${JSON.stringify(shapes[opcode])}`)
    .join(',\n')}\n}\n`;

/** The server's code-check.js with the editor's kind of import and export. */
const toEditorModule = source => {
    const swap = (text, from, to) => {
        if (text.split(from).length !== 2) throw new Error(`code-check.js should have this once: ${from}`);
        return text.replace(from, () => to);
    };
    let text = swap(source, '\'use strict\';\n\n',
        '/* eslint-disable valid-jsdoc */\n' +
        '// Made by scripts/make-code-check.mjs from collab-server/community/code-check.js.\n' +
        '// Change that file and run the script again.\n\n');
    text = swap(text, 'const BLOCK_SHAPES = require(\'./block-shapes.json\');',
        'import BLOCK_SHAPES from \'./block-shapes.json\';');
    return swap(text, 'module.exports = {', 'export {');
};

/** Everything this script makes: [file, text] pairs. */
const makeFiles = async () => {
    const shapes = shapesToText(await makeBlockShapes());
    const source = fs.readFileSync(path.join(serverFolder, 'code-check.js'), 'utf8');
    return [
        [path.join(serverFolder, 'block-shapes.json'), shapes],
        [path.join(libFolder, 'block-shapes.json'), shapes],
        [path.join(libFolder, 'code-check.js'), toEditorModule(source)]
    ];
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    for (const [file, text] of await makeFiles()) {
        fs.writeFileSync(file, text);
        console.log(`Wrote ${path.relative(path.join(editorFolder, '..'), file)}`);
    }
    process.exit(0);
}

export {EXTENSIONS, makeBlockShapes, makeFiles};
