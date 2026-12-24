/**
 * @fileoverview
 * Tests for code-check.js, which decides what shared code may contain. The server and the
 * editor have the same file, and every crafted piece of code here has to be refused by both.
 * How shared code is made and added is tested in tsc-code-share.test.mjs.
 */

import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import VM from 'scratch-vm';
import vmLog from 'scratch-vm/src/util/log.js';
import {EXTENSIONS, makeFiles} from '../scripts/make-code-check.mjs';
import {OUR_OPCODES, installOurBlocks} from '../src/lib/tsc-blocks/index.js';
import * as editor from '../src/lib/tsc-community/code-check.js';
import {addScripts, packScripts} from '../src/lib/tsc-community/code-share.js';

const server = createRequire(import.meta.url)('../../collab-server/community/code-check.js');
const {BLOCK_SHAPES, LIMITS, VARIABLE_TYPES, inputKinds} = editor;

const realWarn = vmLog.warn;
vmLog.warn = (...args) => {
    if (/^(No (storage|rendering) module|Central dispatch)/.test(args[0])) return;
    realWarn(...args);
};

// Two of the extensions have a clock that never stops. It would keep the tests open.
for (const name of ['setTimeout', 'setInterval']) {
    const realTimer = globalThis[name];
    globalThis[name] = (...args) => {
        const timer = realTimer(...args);
        if (/[\\/]extensions[\\/]/.test(new Error().stack)) timer.unref();
        return timer;
    };
}

const clone = value => JSON.parse(JSON.stringify(value));

const refused = (code, message) => {
    assert.throws(() => editor.checkCode(clone(code)), error => {
        assert.ok(error instanceof editor.CodeError, `a message for people, not: ${error.stack}`);
        if (message) assert.match(error.message, message);
        return true;
    });
    assert.throws(() => server.checkCode(clone(code)), server.CodeError);
};

const accepted = code => {
    const clean = editor.checkCode(clone(code));
    assert.deepEqual(server.checkCode(clone(code)), clean);
    return clean;
};

// ---- the files that a script makes ---------------------------------------------------

test('the block table and the editor\'s copy of the checker are up to date', async () => {
    for (const [file, text] of await makeFiles()) {
        assert.ok(fs.readFileSync(file, 'utf8') === text, `${path.basename(file)} is old. In the editor folder, run: ` +
            'node --import ./test/register-hooks.mjs scripts/make-code-check.mjs');
    }
});

test('the block table has everything a project can use', () => {
    assert.deepEqual(EXTENSIONS, editor.EXTENSION_IDS);
    for (const opcode of OUR_OPCODES) assert.ok(BLOCK_SHAPES[opcode], opcode);
    // Some known ones, to notice if reading the definitions ever goes wrong.
    assert.deepEqual(BLOCK_SHAPES.event_broadcast, {
        shape: 'stack', fields: [], inputs: {BROADCAST_INPUT: 'event_broadcast_menu'}
    });
    assert.deepEqual(BLOCK_SHAPES.event_whenkeypressed, {shape: 'hat', fields: ['KEY_OPTION'], inputs: {}});
    assert.deepEqual(BLOCK_SHAPES.control_if.inputs, {CONDITION: 'boolean', SUBSTACK: 'blocks'});
    assert.equal(BLOCK_SHAPES.control_forever.shape, 'cap');
    assert.equal(BLOCK_SHAPES.operator_equals.shape, 'boolean');
    assert.equal(BLOCK_SHAPES.pen_setPenColorParamTo.inputs.COLOR_PARAM, 'pen_menu_colorParam');
});

// ---- blocks ----------------------------------------------------------------------------

const script = (blocks, more = {}) => Object.assign({version: 1, kind: 'script', blocks}, more);
const block = (id, opcode, more = {}) => Object.assign({id, opcode, fields: {}, inputs: {}}, more);
const text = (id, value = '') => block(id, 'text', {shadow: true, fields: {TEXT: [value]}});
const flag = next => block('b99', 'event_whenflagclicked', {next});

/** Code with one block that has all its fields and menus, all with this value. */
const wholeBlock = (opcode, value = 'x') => {
    const blocks = [];
    const variables = [];
    const add = (what, shadow) => {
        const made = block(`b${blocks.length + 1}`, what);
        if (shadow) made.shadow = true;
        if (what === 'procedures_call') made.mutation = {proccode: 'nothing', ids: []};
        blocks.push(made);
        for (const name of BLOCK_SHAPES[what].fields) {
            made.fields[name] = [value];
            if (!VARIABLE_TYPES[name]) continue;
            const type = VARIABLE_TYPES[name];
            variables.push({id: `v${variables.length + 1}`, name: type, type, value: type === 'list' ? [] : 0});
            made.fields[name] = [type, `v${variables.length}`];
        }
        const kinds = inputKinds(made);
        for (const name of Object.keys(kinds)) {
            if (!BLOCK_SHAPES[kinds[name]]) continue;
            const menu = add(kinds[name], true);
            made.inputs[name] = [menu, menu];
        }
        return made.id;
    };
    add(opcode, false);
    return script(blocks, {variables});
};

const normalOpcodes = Object.keys(BLOCK_SHAPES)
    .filter(opcode => opcode !== 'procedures_definition' && opcode !== 'procedures_prototype');

test('every block is accepted when it\'s whole, and refused when a field or menu is missing', () => {
    let missing = 0;
    for (const opcode of normalOpcodes) {
        const code = wholeBlock(opcode);
        accepted(code);
        for (const name of Object.keys(code.blocks[0].fields)) {
            const broken = clone(code);
            delete broken.blocks[0].fields[name];
            refused(broken, new RegExp(`"${opcode}" block is missing`));
            missing++;
        }
        for (const name of Object.keys(code.blocks[0].inputs)) {
            const [menu] = code.blocks[0].inputs[name];
            const empty = clone(code);
            delete empty.blocks[0].inputs[name];
            empty.blocks = empty.blocks.filter(({id}) => id !== menu);
            refused(empty, new RegExp(`"${opcode}" block is missing`));

            // Text typed where a menu belongs.
            const wrong = clone(code);
            Object.assign(wrong.blocks.find(({id}) => id === menu), text(menu, 'x'));
            refused(wrong);

            // But a block may be dropped on the menu.
            const dropped = clone(code);
            dropped.blocks.push(block('b50', 'sensing_answer'));
            dropped.blocks[0].inputs[name] = ['b50', menu];
            accepted(dropped);
            missing++;
        }
    }
    assert.ok(missing > 100);
});

test('blocks only go where Blockly lets you drop them', () => {
    const say = inner => [block('b1', 'looks_say', {inputs: {MESSAGE: inner}})];
    accepted(script(say(['b2', 'b2']).concat(text('b2'))));
    accepted(script(say(['b3', 'b2']).concat(text('b2'), block('b3', 'operator_equals'))));
    // A hat, a normal block or a loop as a value.
    for (const opcode of ['event_whenflagclicked', 'looks_show', 'control_forever']) {
        refused(script(say(['b2', null]).concat(block('b2', opcode))));
        refused(script(say(['b2', 'b2']).concat(block('b2', opcode, {shadow: true}))));
    }
    const wait = opcode => script([
        block('b1', 'control_wait_until', {inputs: {CONDITION: ['b2', null]}}), block('b2', opcode)
    ]);
    accepted(wait('sensing_mousedown'));
    refused(wait('sensing_mousex'));
    const loop = opcode => script([
        block('b1', 'control_repeat', {inputs: {SUBSTACK: ['b2', null]}}), block('b2', opcode)
    ]);
    accepted(loop('looks_show'));
    accepted(loop('control_forever'));
    refused(loop('sensing_mousex'));
    refused(loop('event_whenflagclicked'));
    const under = (first, second, more) => script([block('b1', first, Object.assign({next: 'b2'}, more)), block('b2', second)]);
    accepted(under('event_whenflagclicked', 'looks_show'));
    refused(under('looks_show', 'event_whenflagclicked'));
    refused(under('control_forever', 'looks_show'));
    refused(under('sensing_mousex', 'looks_show'));
    const stop = {fields: {STOP_OPTION: ['other scripts in sprite']}};
    refused(under('control_stop', 'looks_show', stop));
    accepted(under('control_stop', 'looks_show', Object.assign({mutation: {hasnext: true}}, stop)));
    // Slots and fields the block doesn't have.
    refused(script([block('b1', 'looks_show', {inputs: {X: ['b2', 'b2']}}), text('b2')]));
    refused(script([block('b1', 'looks_show', {fields: {X: ['x']}})]));
});

const custom = (proccode, more = {}) => script([
    block('b1', 'procedures_definition', {inputs: {custom_block: ['b2', 'b2']}}),
    block('b2', 'procedures_prototype', {
        shadow: true, mutation: Object.assign({proccode, ids: [], names: [], defaults: [], warp: false}, more)
    }),
    block('b3', 'procedures_call', {mutation: {proccode, ids: more.ids || [], warp: false}})
]);

test('custom blocks can\'t have a name that means something in JavaScript', () => {
    accepted(custom('jump'));
    for (const name of Object.getOwnPropertyNames(Object.prototype)) refused(custom(name), /can't be called/);
    // Also when it's only called and not defined.
    refused(script([block('b1', 'procedures_call', {mutation: {proccode: 'constructor', ids: []}})]));
    accepted(custom('constructor 2'));
    refused(custom('jump %s', {ids: ['a', 'a'], names: ['x', 'y'], defaults: ['', '']}));
});

test('the crafted scripts of the review are refused', () => {
    refused(script([flag('b1'), block('b1', 'data_setvariableto')]));
    refused(script([flag('b1'), block('b1', 'data_deletealloflist')]));
    refused(custom('constructor'));
    refused(custom('toString'));
    refused(custom('__proto__'));
    refused(script([flag('b1'), block('b1', 'event_broadcast', {inputs: {BROADCAST_INPUT: ['b2', 'b2']}}), text('b2', 'go')]));
    refused(script([flag('b1'), block('b1', 'looks_switchcostumeto')]));
    refused(script([block('b1', 'event_whenkeypressed')]));
});

test('no accepted block crashes the VM, compiled or not', async () => {
    const target = (name, isStage) => ({
        isStage,
        name,
        variables: {},
        lists: {},
        broadcasts: {},
        blocks: {},
        comments: {},
        currentCostume: 0,
        costumes: [{
            name: 'one',
            assetId: 'cd21514d0531fdffb22204e0ec5ed84a',
            md5ext: 'cd21514d0531fdffb22204e0ec5ed84a.svg',
            dataFormat: 'svg'
        }],
        sounds: []
    });
    const realError = vmLog.error;
    vmLog.error = () => {};
    try {
        for (const compiler of [true, false]) {
            for (const opcode of normalOpcodes) {
                // These need a browser: they speak, ask a website, or look at the camera's picture.
                if (/^(text2speech|translate|videoSensing)_/.test(opcode)) continue;
                const code = wholeBlock(opcode, 'constructor');
                const {shape} = BLOCK_SHAPES[opcode];
                if (shape === 'reporter' || shape === 'boolean') {
                    code.blocks.push(flag('b98'), block('b98', 'looks_say', {inputs: {MESSAGE: ['b1', null]}}));
                } else if (shape !== 'hat') {
                    code.blocks.push(flag('b1'));
                }
                const vm = new VM();
                installOurBlocks(vm);
                vm.setCompilerOptions({enabled: compiler});
                await vm.loadProject({
                    targets: [target('Stage', true), target('Cat', false)],
                    monitors: [],
                    extensions: [],
                    meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}
                });
                try {
                    await addScripts(vm, code);
                    vm.greenFlag();
                    vm.postIOData('keyboard', {key: 'a', isDown: true});
                    vm.runtime.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: 'message'});
                    vm.runtime.startHats('event_whenbackdropswitchesto', {BACKDROP: 'one'});
                    for (let i = 0; i < 3; i++) vm.runtime._step();
                } catch (e) {
                    assert.fail(`${opcode} (${compiler ? 'compiled' : 'interpreted'}): ${e && e.stack}`);
                }
                vm.quit();
            }
        }
    } finally {
        vmLog.error = realError;
    }
});

test('leftovers in a project that Blockly doesn\'t show aren\'t shared', async () => {
    const vm = new VM();
    await vm.loadProject({
        targets: [{
            isStage: true,
            name: 'Stage',
            variables: {},
            lists: {},
            broadcasts: {},
            comments: {},
            costumes: [{
                name: 'one', assetId: 'cd21514d0531fdffb22204e0ec5ed84a', dataFormat: 'svg'
            }],
            sounds: [],
            blocks: {
                // The custom block had a second slot before it was edited.
                call: {
                    opcode: 'procedures_call',
                    next: null,
                    parent: null,
                    topLevel: true,
                    x: 0,
                    y: 0,
                    fields: {},
                    inputs: {now: [1, [10, 'a']], before: [1, [10, 'b']]},
                    mutation: {
                        tagName: 'mutation', children: [], proccode: 'do %s', argumentids: '["now"]', warp: 'false'
                    }
                }
            }
        }],
        monitors: [],
        extensions: [],
        meta: {semver: '3.0.0'}
    });
    const stage = vm.runtime.getTargetForStage();
    const code = packScripts(vm, stage, stage.blocks.getScripts());
    assert.equal(code.blocks.length, 2);
    assert.deepEqual(Object.keys(code.blocks[0].inputs), ['now']);
    vm.quit();
});

// ---- comments, and how much of everything ------------------------------------------------

test('comments that change settings are left out, others stay', () => {
    const comments = {
        'Hello tw nocompile': true,
        'twist and shout': true,
        'tw stuck': true,
        'tw nocompile': false,
        'tw stuck nocompile': false,
        'My script\ntw nocompile': false,
        'tw something-new': false,
        '\u0001tw nocompile': false,
        '{"framerate":250} // _twconfig_': false
    };
    for (const [words, stays] of Object.entries(comments)) {
        const code = accepted(script([block('b1', 'looks_show')], {comments: [{block: 'b1', text: words}]}));
        assert.equal(code.comments.length, stays ? 1 : 0, words);
    }
});

test('scripts can be 500 blocks long', () => {
    const long = length => script(Array.from({length}, (_, i) => (
        block(`b${i + 1}`, 'looks_show', i + 1 < length ? {next: `b${i + 2}`} : {})
    )));
    accepted(long(LIMITS.scriptLength));
    refused(long(LIMITS.scriptLength + 1), /at most 500 blocks under each other/);
});

// ---- pictures and sounds ---------------------------------------------------------------------

const bytes = (...parts) => Buffer.concat(parts.map(part => (
    typeof part === 'string' ? Buffer.from(part, 'latin1') : Buffer.from(part)
)));
const u16 = (...numbers) => numbers.flatMap(n => [n & 255, n >> 8]);
const u32 = n => [n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24];
const big = list => list.slice().reverse();

const png = (width, height) => bytes('\x89PNG\r\n\x1a\n', [0, 0, 0, 13], 'IHDR', big(u32(width)), big(u32(height)), [8, 6, 0, 0, 0]);
const jpg = (width, height) => bytes(
    [0xff, 0xd8, 0xff, 0xe0, 0, 16], 'JFIF', new Array(10).fill(0),
    [0xff, 0xc4, 0, 4, 0xff, 0xc0],
    [0xff, 0xc0, 0, 17, 8], big(u16(height)), big(u16(width)), new Array(12).fill(0)
);
const gif = (width, height) => bytes('GIF89a', u16(width, height), new Array(20).fill(0));
const bmp = (width, height) => bytes('BM', new Array(12).fill(0), u32(40), u32(width), u32(height >>> 0), new Array(20).fill(0));
const svg = (attributes, inside = '') => Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${inside}</svg>`
);

const wav = ({seconds, rate = 22050, channels = 1, bits = 16, code = 1, block: size = channels * bits / 8, perBlock = 0}, data) => {
    const body = data || Buffer.alloc(Math.round(seconds * rate) * channels * bits / 8);
    return bytes('RIFF', u32(body.length + 38), 'WAVEfmt ', u32(20), u16(code, channels), u32(rate), u32(rate * size),
        u16(size, bits, 2, perBlock), 'data', u32(body.length), body);
};
/** Silence as MP3 with 8000 bits a second: 24 bytes for 0.024 seconds. */
const mp3 = seconds => bytes('ID3', [4, 0, 0, 0, 0, 0, 5], new Array(5).fill(1), ...Array.from(
    {length: Math.ceil(seconds / 0.024)}, () => [0xff, 0xf3, 0x14, 0xc0].concat(new Array(20).fill(0))
));

/** A sprite with these files. Each is [format, bytes, how often it's used]. */
const sprite = (...files) => {
    const code = script([], {
        kind: 'sprite',
        sprite: {name: 'Cat', costumes: [], sounds: []},
        assets: files.map(([format, data]) => ({format, data: data.toString('base64')}))
    });
    files.forEach(([format, , times = 1], asset) => {
        const list = format === 'wav' || format === 'mp3' ? code.sprite.sounds : code.sprite.costumes;
        for (let i = 0; i < times; i++) list.push({name: `${format} ${i + 1}`, asset});
    });
    return code;
};
const small = ['png', png(48, 48)];

test('normal costumes and sounds are fine', () => {
    accepted(sprite(['png', png(960, 720)], ['jpg', jpg(960, 720)], ['jpeg', jpg(1, 1)], ['gif', gif(480, 360)],
        ['bmp', bmp(480, -360)], ['svg', svg('width="480" height="360" viewBox="0,0,480,360"')], ['svg', svg('')]));
    accepted(sprite(['png', png(4096, 4096)]));
    // The same picture in some costumes.
    accepted(sprite(['png', png(960, 720), 20]));
    accepted(sprite(small, ['wav', wav({seconds: 2})], ['wav', wav({seconds: 1, channels: 2})], ['mp3', mp3(200)]));
    // Scratch's own kind of small sounds.
    accepted(sprite(small, ['wav', wav({code: 17, bits: 4, block: 256, perBlock: 505}, Buffer.alloc(2560))]));
});

test('small files that turn into something huge are refused', () => {
    const kinds = {png, jpg, gif, bmp};
    for (const format of Object.keys(kinds)) {
        refused(sprite([format, kinds[format](30000, 30000)]), /at most 4096 x 4096 pixels/);
        // Not too big on its own, but it's loaded once for every costume.
        refused(sprite([format, kinds[format](4000, 4000), 5]), /too many pixels together/);
        refused(sprite([format, kinds[format](1000, 1000).subarray(0, 20)]), /broken/);
        // The name of the file doesn't matter, what's in it does.
        refused(sprite(['png', kinds[format](30000, 30000)]), /pixels/);
    }
    for (const attributes of [
        'width="30000" height="30000"', 'viewBox="0 0 30000 30000"', 'width=\'9000px\' height=\'9000px\'',
        'width="400in" height="400in"', 'viewBox="0,0,3e4,3e4"', 'width="&#51;0000" height="&#x33;0000"',
        'a=">" width="30000" height="30000"',
        // An encoded quote isn't the end of a value, and an encoded < isn't a tag.
        'width="30000" height="30000" a="&#34; width=&#34;1&#34; height=&#34;1"',
        'a="&#34; b=" width="30000" height="30000"', 'a="&#60;!--" width="30000" height="30000"',
        // Other attributes that look like the size.
        'width="30000" height="30000" \u00e9width="1" \u00e9height="1"',
        `width="30000" height="30000" ${'a'.repeat(60)}="  width='1' height='1'"`
    ]) refused(sprite(['svg', svg(attributes)]), /pixels/);
    refused(sprite(['svg', bytes('<!-- <svg> --><svg:svg width="30000" height="30000"/>')]), /pixels/);
    const inside = data => svg('width="1" height="1"', `<image href="data:image/png;base64,${data}"/>`);
    accepted(sprite(['svg', inside(png(100, 100).toString('base64'))]));
    refused(sprite(['svg', inside(png(30000, 30000).toString('base64'))]), /pixels/);
    refused(sprite(['svg', inside('AAAA')]), /broken/);
    refused(sprite(['svg', svg('', '<image href="data:image/svg+xml,%3Csvg/%3E"/>')]), /broken/);
    // All the ways to say the same, and things that only say that they're something else.
    const giant = png(30000, 30000).toString('base64');
    for (const hidden of [
        `<image href=" data:image/png;base64,${giant}"/>`,
        `<image href='&#100;ata:image/png;base64,${giant}'/>`,
        `<image href="da&#10;ta:image/png;base64,${giant}"/>`,
        `<image href="DATA:image/PNG;x=1;base64,${giant.slice(0, 9)} ${giant.slice(9)}"/>`,
        `<image href="data:text/plain;base64,${giant}"/>`,
        `<image href="data:;base64,${giant}"/>`,
        `<image href="data:;${'x'.repeat(300)};base64,${giant}"/>`,
        `<image href="data:,%89PNG"/>`,
        `<image href="data:image/png;base64,%69${giant.slice(1)}"/>`,
        `<animate attributeName="href" values="a;data:image/png;base64,${giant}"/>`,
        `<rect style="mask:url(&quot;data:image/png;base64,${giant}&quot;)"/>`,
        `<style>rect {mask: url(\\64 ata:image/png;base64,${giant})}</style>`,
        `<style>rect {mask: url(da\\ta:image/png;base64,${giant})}</style>`,
        `<style>rect {mask: url(da<!-- -->ta:image/png;base64,${giant})}</style>`,
        `<style><![CDATA[rect {mask: url(da]]><![CDATA[ta:image/png;base64,${giant})}]]></style>`
    ]) refused(sprite(['svg', svg('', hidden)]), /pixels|broken/);
    accepted(sprite(['svg', svg('', '<text>My data: 5, 6</text><!-- metadata:x --><style>a{b:url(#c)}</style>')]));
    refused(sprite(['svg', bytes('<!DOCTYPE svg [<!ENTITY a "b">]>', svg(''))]), /broken/);
    refused(sprite(['svg', bytes('<!DOCTYPE svg [<!ATTLIST svg width CDATA "30000">]>', svg(''))]), /broken/);
    refused(sprite(['svg', svg('', '<use href="#a"/>'.repeat(21))]), /too complicated/);
    refused(sprite(['svg', bytes('<html></html>')]), /broken/);
});

test('files count for every costume and sound that uses them', () => {
    const big1 = bytes(png(100, 100), Buffer.alloc(1024 * 1024));
    accepted(sprite(['png', big1, 3]));
    refused(sprite(['png', big1, 4]), /too big/);
    refused(sprite(['png', bytes(png(10, 10), Buffer.alloc(LIMITS.assetBytes))]), /too big/);
    // A file nobody uses would be left out of the count.
    const unused = sprite(small, ['png', png(5, 5)]);
    unused.sprite.costumes.pop();
    refused(unused);
});

test('sounds that are too long are refused, however small they are', () => {
    refused(sprite(small, ['mp3', mp3(301)]), /at most 5 minutes/);
    refused(sprite(small, ['mp3', mp3(200), 5]), /too long together/);
    refused(sprite(small, ['wav', wav({seconds: 301, rate: 4000, bits: 8})]), /at most 5 minutes/);
    // Says it has one sample a second.
    refused(sprite(small, ['wav', wav({rate: 1, bits: 8}, Buffer.alloc(1000))]), /at most 5 minutes/);
    refused(sprite(small, ['wav', wav({code: 17, bits: 4, block: 1, perBlock: 65535}, Buffer.alloc(1000))]), /at most 5 minutes/);
    // Stereo takes twice as much.
    accepted(sprite(small, ['wav', wav({seconds: 250, rate: 2000, bits: 8}), 3]));
    refused(sprite(small, ['wav', wav({seconds: 250, rate: 2000, bits: 8, channels: 2}), 3]), /too long together/);
    for (const other of ['OggS', 'fLaC', '\xff\xf1\x50\x80', 'RIFF']) {
        refused(sprite(small, ['mp3', bytes(other, Buffer.alloc(200))]), /broken/);
        refused(sprite(small, ['wav', bytes(other, Buffer.alloc(200))]), /broken/);
    }
    // MP3 inside a WAV: how long that is can't be seen from the outside.
    refused(sprite(small, ['wav', wav({code: 0x55}, Buffer.alloc(1000))]), /broken/);
});

test('files made to take forever to check don\'t', () => {
    const size = 3 * 1024 * 1024;
    const fill = piece => piece.repeat(Math.floor(size / piece.length));
    const nasty = {
        svg: [
            fill('data:'), fill('<svg "'), fill('<!--'), fill('&#'), fill('<'), fill('a '), `<svg ${fill('a')}>`,
            `<svg ${fill('a="b" ')}>`, `<svg width="${fill(' ')}x" height="1">`, fill('<svg a=\'"\'>'),
            `<svg viewBox="${fill('1 ')}">`, fill('<svg width="1" height="1">'), fill('data:image/png;base64,'),
            fill('"data:image/png;base64,'), fill('"  '), `"${fill(' ')}`, fill('\\64 '), fill('<?'), fill('<!--">'),
            `<svg ${fill('a = ')}>`, `<svg ${fill('a ')}>`,
            `<svg ${fill('\' "')}>`
        ],
        jpg: [`\xff\xd8${fill('\xff')}`, `\xff\xd8${fill('\xff\xe0\0\x02')}`, `\xff\xd8${fill('\0')}`],
        mp3: [`\xff\xf3\x14\xc0${fill('\xff')}`, fill('\xff\xf3\x14\xc0'), fill('ID3\x04\0\0\0\0\0\0'), fill('\0')],
        wav: [`RIFF    WAVE${fill('abcd\0\0\0\0')}`]
    };
    for (const format of Object.keys(nasty)) {
        nasty[format].forEach((data, i) => {
            const files = [[format, bytes(data)]];
            if (format === 'mp3' || format === 'wav') files.push(small);
            const code = sprite(...files);
            // Not the clock on the wall: test computers can be busy with other things.
            const start = process.cpuUsage();
            try {
                editor.checkCode(code);
            } catch (e) {
                assert.ok(e instanceof editor.CodeError, `${format} ${i}: ${e.stack}`);
            }
            const took = process.cpuUsage(start).user / 1000;
            assert.ok(took < 5000, `${format} ${i} took ${Math.round(took)} ms`);
        });
    }
});
