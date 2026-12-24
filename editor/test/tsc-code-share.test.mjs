/**
 * @fileoverview
 * Tests for the code library's editor side: sharing scripts and sprites of one project and
 * adding them to another. Uses a real scratch-vm, and really runs the added code.
 * Also checks that broken or nasty shared code is refused, both here and on the server.
 */

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import ScratchStorage from '@turbowarp/scratch-storage';
import VM from 'scratch-vm';
import vmLog from 'scratch-vm/src/util/log.js';
import {installOurBlocks, OUR_OPCODES} from '../src/lib/tsc-blocks/index.js';
import VMSync from '../src/lib/tsc-collab/vm-sync.js';
import {codeToText} from '../src/lib/tsc-community/code-preview.js';
import {BLOCK_SHAPES, VARIABLE_TYPES, inputKinds} from '../src/lib/tsc-community/code-check.js';
import {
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
} from '../src/lib/tsc-community/code-share.js';

const server = createRequire(import.meta.url)('../../collab-server/community/code-check.js');

// The test projects have no image files and nothing to draw with, and the VM warns about that.
const realWarn = vmLog.warn;
vmLog.warn = (...args) => {
    if (typeof args[0] === 'string' && /^No (storage|rendering|audio) (module|engine) present/.test(args[0])) return;
    realWarn(...args);
};

const clone = value => JSON.parse(JSON.stringify(value));

// ---- making projects -----------------------------------------------------------

const costume = name => ({
    name,
    assetId: 'cd21514d0531fdffb22204e0ec5ed84a',
    md5ext: 'cd21514d0531fdffb22204e0ec5ed84a.svg',
    dataFormat: 'svg',
    rotationCenterX: 3,
    rotationCenterY: 4
});

const target = (name, parts = {}) => Object.assign({
    isStage: name === 'Stage',
    name,
    variables: {},
    lists: {},
    broadcasts: {},
    blocks: {},
    comments: {},
    currentCostume: 0,
    costumes: [costume('one')],
    sounds: [],
    volume: 100,
    layerOrder: name === 'Stage' ? 0 : 1
}, name === 'Stage' ? {} : {
    visible: true, x: 0, y: 0, size: 100, direction: 90, draggable: false, rotationStyle: 'all around'
}, parts);

const makeVM = async (stage, ...sprites) => {
    const vm = new VM();
    installOurBlocks(vm);
    await vm.loadProject({
        targets: [stage, ...sprites],
        monitors: [],
        extensions: [],
        meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}
    });
    return vm;
};

const block = (opcode, parts = {}) => Object.assign({
    opcode, next: null, parent: null, inputs: {}, fields: {}, shadow: false, topLevel: false
}, parts);
const top = (opcode, parts = {}) => block(opcode, Object.assign({topLevel: true, x: 10, y: 20}, parts));

const run = (vm, frames = 10) => {
    vm.greenFlag();
    for (let i = 0; i < frames; i++) vm.runtime._step();
};

const spriteOf = (vm, name) => vm.runtime.getSpriteTargetByName(name);
const stageOf = vm => vm.runtime.getTargetForStage();
const findVariable = (owner, name, type = '') => Object.values(owner.variables)
    .find(variable => variable.name === name && variable.type === type);
const scriptsOf = owner => owner.blocks.getScripts().map(id => owner.blocks.getBlock(id));
const hatsOf = (owner, opcode) => scriptsOf(owner).filter(script => script.opcode === opcode);

/**
 * Hero, whose script uses everything a script can need:
 *   when flag clicked                    // Starts the game
 *   add twice (5)          (a custom block that adds its number to "score" two times)
 *   add (score) to [words v]
 *   broadcast [go v]
 * and
 *   when I receive [go v]
 *   set [speed v] to (length of [words v])       ("speed" is for this sprite only)
 */
const gameProject = () => makeVM(
    target('Stage', {
        variables: {'score-id': ['score', 100]},
        lists: {'words-id': ['words', ['a', 'b']]},
        broadcasts: {'go-id': 'go'}
    }),
    target('Hero', {
        variables: {'speed-id': ['speed', 7]},
        blocks: {
            flag: top('event_whenflagclicked', {next: 'call', comment: 'note'}),
            call: block('procedures_call', {
                next: 'add',
                parent: 'flag',
                inputs: {'arg!1': [1, [4, '5']]},
                mutation: {
                    tagName: 'mutation', children: [], proccode: 'add twice %s', argumentids: '["arg!1"]', warp: 'false'
                }
            }),
            add: block('data_addtolist', {
                next: 'send',
                parent: 'call',
                inputs: {ITEM: [3, [12, 'score', 'score-id'], [10, 'thing']]},
                fields: {LIST: ['words', 'words-id']}
            }),
            send: block('event_broadcast', {parent: 'add', inputs: {BROADCAST_INPUT: [1, [11, 'go', 'go-id']]}}),

            receive: top('event_whenbroadcastreceived', {
                next: 'set', y: 500, fields: {BROADCAST_OPTION: ['go', 'go-id']}
            }),
            set: block('data_setvariableto', {
                parent: 'receive',
                inputs: {VALUE: [3, 'length', [10, '0']]},
                fields: {VARIABLE: ['speed', 'speed-id']}
            }),
            length: block('data_lengthoflist', {parent: 'set', fields: {LIST: ['words', 'words-id']}}),

            define: top('procedures_definition', {next: 'repeat', y: 900, inputs: {custom_block: [1, 'proto']}}),
            proto: block('procedures_prototype', {
                parent: 'define',
                shadow: true,
                inputs: {'arg!1': [1, 'param']},
                mutation: {
                    tagName: 'mutation',
                    children: [],
                    proccode: 'add twice %s',
                    argumentids: '["arg!1"]',
                    argumentnames: '["how much"]',
                    argumentdefaults: '[""]',
                    warp: 'true'
                }
            }),
            param: block('argument_reporter_string_number', {
                parent: 'proto', shadow: true, fields: {VALUE: ['how much', null]}
            }),
            repeat: block('control_repeat', {
                parent: 'define', inputs: {TIMES: [1, [6, '2']], SUBSTACK: [2, 'change']}
            }),
            change: block('data_changevariableby', {
                parent: 'repeat',
                inputs: {VALUE: [3, 'use', [4, '1']]},
                fields: {VARIABLE: ['score', 'score-id']}
            }),
            use: block('argument_reporter_string_number', {parent: 'change', fields: {VALUE: ['how much', null]}})
        },
        comments: {
            note: {blockId: 'flag', x: 200, y: 20, width: 150, height: 80, minimized: false, text: 'Starts the game'}
        }
    })
);

const hatIds = (owner, ...opcodes) => opcodes.map(opcode => hatsOf(owner, opcode)[0].id);

const shareGame = async () => {
    const vm = await gameProject();
    const hero = spriteOf(vm, 'Hero');
    // What the server sends back is text that went through JSON.
    const code = clone(packScripts(vm, hero, hatIds(hero, 'event_whenflagclicked', 'event_whenbroadcastreceived')));
    vm.quit();
    return code;
};

const emptyProject = (stage = {}, sprite = {}) => makeVM(target('Stage', stage), target('Cat', sprite));

// ---- sharing -------------------------------------------------------------------

test('shared scripts bring the custom blocks, variables, lists, messages and comments they need', async () => {
    const code = await shareGame();
    assert.equal(code.kind, 'script');
    assert.deepEqual(code.variables.map(v => [v.name, v.type, v.local, v.value]).sort(), [
        ['go', 'message', undefined, undefined],
        ['score', 'variable', false, 100],
        ['speed', 'variable', true, 7],
        ['words', 'list', false, ['a', 'b']]
    ]);
    assert.deepEqual(code.comments.map(comment => comment.text), ['Starts the game']);
    // No ids of the project they came from.
    assert.doesNotMatch(JSON.stringify(code), /score-id|words-id|go-id|speed-id/);
    // Checking clean code again changes nothing, here and on the server.
    assert.deepEqual(checkCode(clone(code)), code);
    assert.deepEqual(server.checkCode(clone(code)), code);
    assert.equal(server.topBlocks(code).length, 3);
});

test('the preview reads like Scratch blocks', async () => {
    assert.equal(codeToText(await shareGame()), [
        'when flag clicked // Starts the game',
        'add twice (5)',
        'add (score) to [words v]',
        'broadcast [go v]',
        '',
        'when I receive [go v]',
        'set [speed v] to (length of [words v])',
        '',
        'define add twice (how much)',
        'repeat (2)',
        '  change [score v] by (how much)'
    ].join('\n'));
});

test('the preview shows menus, conditions, else and unknown extension blocks', () => {
    const shadow = (id, opcode, field, value) => ({id, opcode, shadow: true, inputs: {}, fields: {[field]: [value]}});
    const code = checkCode({
        version: 1,
        kind: 'script',
        blocks: [
            {id: 'b1', opcode: 'control_if_else', fields: {}, inputs: {CONDITION: ['b2', null], SUBSTACK2: ['b4', null]}},
            {id: 'b2', opcode: 'sensing_touchingobject', fields: {}, inputs: {TOUCHINGOBJECTMENU: ['b3', 'b3']}},
            shadow('b3', 'sensing_touchingobjectmenu', 'TOUCHINGOBJECTMENU', '_mouse_'),
            {id: 'b4', opcode: 'looks_seteffectto', fields: {EFFECT: ['GHOST']}, inputs: {VALUE: ['b5', 'b5']}, next: 'b6'},
            shadow('b5', 'math_number', 'NUM', '50'),
            {id: 'b6', opcode: 'control_if_else_if_else', fields: {}, inputs: {SUBSTACK3: ['b7', null]}, next: 'b9'},
            {id: 'b7', opcode: 'pen_setPenColorToColor', fields: {}, inputs: {COLOR: ['b8', 'b8']}},
            shadow('b8', 'colour_picker', 'COLOUR', '#ff0000'),
            {
                id: 'b9',
                opcode: 'wedo2_startMotorPower',
                fields: {},
                inputs: {MOTOR_ID: ['b11', 'b11'], POWER: ['b10', 'b10']}
            },
            shadow('b10', 'math_number', 'NUM', 3),
            shadow('b11', 'wedo2_menu_MOTOR_ID', 'MOTOR_ID', 'motor A')
        ]
    });
    assert.equal(codeToText(code), [
        'if <touching [mouse-pointer v] ?> then',
        'else',
        '  set [ghost v] effect to (50)',
        '  if <> then',
        '  else if <> then',
        '  else',
        '    set pen color to [#ff0000]',
        '  wedo2: start motor power [motor A v] (3)'
    ].join('\n'));
    assert.deepEqual(extensionNames(code), ['Pen', 'LEGO WeDo 2.0']);
});

/** A block with all its menus, the way it comes out of the palette. */
const wholeBlock = opcode => {
    const blocks = [];
    const variables = [];
    const add = (what, shadow) => {
        const made = {id: `b${blocks.length + 1}`, opcode: what, fields: {}, inputs: {}};
        if (shadow) made.shadow = true;
        blocks.push(made);
        for (const name of BLOCK_SHAPES[what].fields) {
            made.fields[name] = ['x'];
            if (!VARIABLE_TYPES[name]) continue;
            const type = VARIABLE_TYPES[name];
            const id = `v${variables.length + 1}`;
            variables.push({id, name: `my ${type}`, type, value: type === 'list' ? [] : 0});
            made.fields[name] = ['x', id];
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
    return {version: 1, kind: 'script', blocks, variables};
};

test('every one of our own blocks can be shared', () => {
    for (const opcode of OUR_OPCODES) {
        const code = checkCode(wholeBlock(opcode));
        assert.deepEqual(server.checkCode(wholeBlock(opcode)), code, opcode);
        // Written with real words. (A menu never stands on its own.)
        if (opcode.endsWith('_menu')) continue;
        assert.doesNotMatch(codeToText(code), /operator|control|looks/, opcode);
    }
});

test('listing scripts goes from top to bottom and says why one can\'t be shared', async () => {
    const vm = await gameProject();
    const hero = spriteOf(vm, 'Hero');
    hero.blocks.createBlock({
        id: 'strange', opcode: 'someoneselse_block', fields: {}, inputs: {}, next: null, parent: null,
        shadow: false, topLevel: true, x: 0, y: 5000
    });
    const scripts = listScripts(vm, hero);
    assert.deepEqual(scripts.map(script => !!script.rows), [true, true, true, false]);
    assert.match(scripts[3].problem, /uses the extension "someoneselse", which comes from another website/);
    assert.throws(() => packScripts(vm, hero, ['strange']), /another website/);
    assert.throws(() => packSprite(vm, stageOf(vm)), /stage can't be shared as a sprite/);
    vm.quit();
});

// ---- adding scripts ------------------------------------------------------------

test('added scripts run in another project', async () => {
    const vm = await emptyProject();
    const cat = spriteOf(vm, 'Cat');
    assert.deepEqual(await addCode(vm, await shareGame()), {name: 'Cat', added: 3});

    const [score, words] = [findVariable(stageOf(vm), 'score'), findVariable(stageOf(vm), 'words', 'list')];
    const speed = findVariable(cat, 'speed');
    assert.equal(score.value, 100);
    assert.deepEqual(words.value, ['a', 'b']);
    assert.equal(speed.value, 7, '"for this sprite only" stays that way');
    run(vm);
    assert.equal(Number(score.value), 110, 'the custom block ran two times with 5');
    assert.deepEqual(words.value.map(String), ['a', 'b', '110']);
    assert.equal(Number(speed.value), 3, 'the message arrived');

    const [comment] = Object.values(cat.comments);
    assert.equal(comment.text, 'Starts the game');
    assert.equal(comment.blockId, hatsOf(cat, 'event_whenflagclicked')[0].id);
    vm.quit();
});

test('names the project already has: use them, or make new ones', async () => {
    const own = {
        variables: {mine: ['score', 1]},
        lists: {myList: ['words', ['x']]},
        // Messages with other capitals are the same message.
        broadcasts: {myGo: 'GO'}
    };
    const code = await shareGame();

    const same = await emptyProject(own);
    assert.deepEqual(findSameNames(same, spriteOf(same, 'Cat'), code).map(v => v.name).sort(), ['go', 'score', 'words']);
    await addScripts(same, code, {separate: false});
    assert.equal(stageOf(same).variables.mine.value, 1, 'adding code doesn\'t change your values');
    run(same);
    assert.equal(Number(stageOf(same).variables.mine.value), 11);
    assert.deepEqual(stageOf(same).variables.myList.value.map(String), ['x', '11']);
    assert.equal(Object.keys(stageOf(same).variables).length, 3, 'nothing new for all sprites');
    same.quit();

    const separate = await emptyProject(own);
    await addScripts(separate, code, {separate: true});
    run(separate);
    assert.equal(stageOf(separate).variables.mine.value, 1);
    assert.deepEqual(stageOf(separate).variables.myList.value, ['x']);
    assert.equal(Number(findVariable(stageOf(separate), 'score2').value), 110);
    assert.equal(findVariable(stageOf(separate), 'words2', 'list').value.length, 3);
    assert.ok(findVariable(stageOf(separate), 'go2', 'broadcast_msg'));
    assert.equal(Number(findVariable(spriteOf(separate, 'Cat'), 'speed').value), 3);
    separate.quit();
});

/** A project where "for each [i]" was dragged out of the palette: its variable has the same id everywhere. */
const FOR_EACH_ID = 'tsc-for-each-i';
const forEachProject = (stage, name = 'i') => makeVM(target('Stage', stage), target('Hero', {
    blocks: {
        flag: top('event_whenflagclicked', {next: 'loop'}),
        loop: block('control_for_each', {
            parent: 'flag',
            fields: {VARIABLE: [name, FOR_EACH_ID]},
            inputs: {VALUE: [1, [6, '3']], SUBSTACK: [2, 'say']}
        }),
        say: block('looks_say', {
            parent: 'loop', inputs: {MESSAGE: [3, [12, name, FOR_EACH_ID], [10, '']]}
        })
    }
}));

test('a variable isn\'t the same one because it has the same id', async () => {
    const source = await forEachProject({variables: {[FOR_EACH_ID]: ['i', 0]}});
    const hero = spriteOf(source, 'Hero');
    hero.getCostumes()[0].asset = {assetId: 'x', dataFormat: 'svg', data: SVG};
    const script = clone(packScripts(source, hero, hatIds(hero, 'event_whenflagclicked')));
    const sprite = clone(packSprite(source, hero));
    source.quit();
    assert.doesNotMatch(JSON.stringify([script, sprite]), /tsc-for-each/);

    const projects = {
        // The project's "i" got another name.
        'renamed': {variables: {[FOR_EACH_ID]: ['counter', 77]}},
        // The same id for something else, also with the same name.
        'list': {lists: {[FOR_EACH_ID]: ['i', ['keep']]}},
        'message': {broadcasts: {[FOR_EACH_ID]: 'i'}},
        // There's an "i" too, with an id of its own.
        'renamed and new': {variables: {[FOR_EACH_ID]: ['counter', 77], other: ['i', 5]}}
    };
    for (const code of [script, sprite]) {
        for (const [what, stage] of Object.entries(projects)) {
            for (const separate of [false, true]) {
                const vm = await emptyProject(clone(stage));
                const message = `${code.kind}, ${what}${separate ? ', separate' : ''}`;
                const has = findVariable(stageOf(vm), 'i');
                assert.deepEqual(findSameNames(vm, spriteOf(vm, 'Cat'), code),
                    has ? [{name: 'i', type: 'variable'}] : [], message);
                const {name} = await addCode(vm, code, {separate}) || {};
                const owner = spriteOf(vm, code.kind === 'sprite' ? name : 'Cat');

                const loop = Object.values(owner.blocks._blocks).find(b => b.opcode === 'control_for_each');
                const {id, value} = loop.fields.VARIABLE;
                assert.notEqual(id, FOR_EACH_ID, message);
                assert.equal(value, has && separate ? 'i2' : 'i', message);
                assert.equal(id === 'other', Boolean(has) && !separate, message);
                run(vm);
                assert.equal(Number(findVariable(stageOf(vm), value).value), 3, message);
                assert.equal(stageOf(vm).variables[id].type, '', message);
                // What had that id is still the same.
                const old = stageOf(vm).variables[FOR_EACH_ID];
                if (what.startsWith('renamed')) assert.deepEqual([old.name, old.value], ['counter', 77], message);
                if (what === 'list') assert.deepEqual([old.type, old.value], ['list', ['keep']], message);
                if (what === 'message') assert.equal(old.type, 'broadcast_msg', message);
                vm.quit();
            }
        }
    }

    // The same "i" in both projects: that's a match by name, and it may be used.
    const vm = await emptyProject({variables: {[FOR_EACH_ID]: ['i', 0]}});
    await addScripts(vm, script);
    assert.equal(Object.keys(stageOf(vm).variables).length, 1);
    vm.quit();
});

test('sharing looks at the type too when a block points at an id', async () => {
    // The id belongs to a list here, and the "i" of the loop is another variable.
    const vm = await forEachProject({lists: {[FOR_EACH_ID]: ['things', ['secret']]}, variables: {real: ['i', 4]}});
    const hero = spriteOf(vm, 'Hero');
    const code = packScripts(vm, hero, hatIds(hero, 'event_whenflagclicked'));
    assert.deepEqual(code.variables.map(({name, type, value}) => [name, type, value]), [['i', 'variable', 4]]);
    vm.quit();
});

test('adding the same script again uses the custom block that\'s there', async () => {
    const vm = await emptyProject();
    const cat = spriteOf(vm, 'Cat');
    const code = await shareGame();
    await addScripts(vm, code);
    // The project's own block has other ids for its slots.
    for (const own of Object.values(cat.blocks._blocks)) {
        if (own.mutation && own.mutation.argumentids) {
            own.mutation.argumentids = '["other"]';
            own.inputs.other = Object.assign({}, own.inputs['arg!1'], {name: 'other'});
            delete own.inputs['arg!1'];
        }
    }
    cat.blocks.resetCache();
    await addScripts(vm, code);
    assert.equal(hatsOf(cat, 'procedures_definition').length, 1);
    assert.equal(hatsOf(cat, 'event_whenflagclicked').length, 2);
    run(vm);
    assert.equal(Number(findVariable(stageOf(vm), 'score').value), 120, 'both scripts passed on their 5');
    vm.quit();
});

test('a different custom block with the same text keeps working', async () => {
    const vm = await emptyProject();
    const cat = spriteOf(vm, 'Cat');
    const code = await shareGame();
    await addScripts(vm, code);
    const changed = clone(code);
    changed.blocks.find(b => b.opcode === 'math_whole_number').fields.NUM = ['3'];
    await addScripts(vm, changed);
    const texts = Object.values(cat.blocks._blocks).filter(b => b.opcode === 'procedures_prototype')
        .map(b => b.mutation.proccode);
    assert.deepEqual(texts, ['add twice %s', 'add twice %s 2']);
    run(vm);
    // 2 times 5 from the first, 3 times 5 from the second
    assert.equal(Number(findVariable(stageOf(vm), 'score').value), 125);
    vm.quit();
});

test('new scripts go below the ones that are there, and the stage gets its own variables', async () => {
    const vm = await emptyProject();
    const code = await shareGame();
    await addScripts(vm, code);
    await addScripts(vm, code);
    const cat = spriteOf(vm, 'Cat');
    // The comment was 190 to the right of its script, at the same height.
    for (const comment of Object.values(cat.comments)) {
        const script = cat.blocks.getBlock(comment.blockId);
        assert.deepEqual([comment.x - script.x, comment.y - script.y], [190, 0]);
    }
    const ys = scriptsOf(cat).map(script => script.y);
    assert.equal(new Set(ys).size, 5);
    assert.deepEqual(ys, ys.slice().sort((a, b) => a - b));

    vm.setEditingTarget(stageOf(vm).id);
    assert.deepEqual(await addScripts(vm, code, {separate: true}), {name: 'Stage', added: 3});
    assert.ok(findVariable(stageOf(vm), 'speed2'), 'Cat has a "speed" already, so the stage\'s one gets a number');
    vm.quit();
});

test('"[score] of [Stage]" follows the variable to its new name', async () => {
    const source = await makeVM(target('Stage', {variables: {s: ['score', 42]}}), target('Hero', {
        variables: {r: ['result', 0]},
        blocks: {
            flag: top('event_whenflagclicked', {next: 'set'}),
            set: block('data_setvariableto', {
                parent: 'flag', inputs: {VALUE: [3, 'of', [10, '']]}, fields: {VARIABLE: ['result', 'r']}
            }),
            of: block('sensing_of', {parent: 'set', inputs: {OBJECT: [1, 'menu']}, fields: {PROPERTY: ['score', null]}}),
            menu: block('sensing_of_object_menu', {parent: 'of', shadow: true, fields: {OBJECT: ['_stage_', null]}})
        }
    }));
    const hero = spriteOf(source, 'Hero');
    const code = clone(packScripts(source, hero, hatIds(hero, 'event_whenflagclicked')));
    source.quit();
    const vm = await emptyProject({variables: {mine: ['score', 5]}});
    await addScripts(vm, code, {separate: true});
    run(vm);
    assert.equal(findVariable(spriteOf(vm, 'Cat'), 'result').value, 42);
    vm.quit();
});

test('scripts that use a built-in extension load it, and nothing else', async () => {
    const vm = await emptyProject();
    const asked = [];
    vm.securityManager.canLoadExtensionFromProject = url => {
        asked.push(url);
        return true;
    };
    const one = opcode => ({version: 1, kind: 'script', blocks: [{id: 'b1', opcode, fields: {}, inputs: {}}]});
    await addScripts(vm, one('pen_clear'));
    assert.ok(vm.extensionManager.isExtensionLoaded('pen'));
    // "text" has a web address built into the VM (Animated Text): never load it from here.
    await assert.rejects(addScripts(vm, one('text_setText')), /another website \(text\)/);
    await assert.rejects(addScripts(vm, one('evil_run')), /another website \(evil\)/);
    await assert.rejects(addScripts(vm, one('pen_madeUp')), /isn't known here \(pen_madeUp\)/);
    await assert.rejects(addScripts(vm, one('motion_madeUp')), /isn't known here/);
    await assert.rejects(addScripts(vm, Object.assign(one('evil_run'), {extensionURLs: {evil: 'https://evil.example'}})));
    assert.deepEqual(asked, []);
    assert.equal(scriptsOf(spriteOf(vm, 'Cat')).length, 1, 'refused code leaves nothing behind');
    vm.quit();
});

test('says which costumes, sounds and sprites a script expects', async () => {
    const shadow = (id, opcode, field, value) => ({id, opcode, shadow: true, inputs: {}, fields: {[field]: [value]}});
    const code = checkCode({
        version: 1,
        kind: 'script',
        blocks: [
            {id: 'b1', opcode: 'looks_switchcostumeto', fields: {}, inputs: {COSTUME: ['b2', 'b2']}, next: 'b3'},
            shadow('b2', 'looks_costume', 'COSTUME', 'walk'),
            {id: 'b3', opcode: 'motion_goto', fields: {}, inputs: {TO: ['b4', 'b4']}, next: 'b5'},
            shadow('b4', 'motion_goto_menu', 'TO', '_random_'),
            {id: 'b5', opcode: 'looks_switchcostumeto', fields: {}, inputs: {COSTUME: ['b6', 'b6']}},
            shadow('b6', 'looks_costume', 'COSTUME', 'one')
        ]
    });
    const vm = await emptyProject();
    assert.deepEqual(findMissing(vm, spriteOf(vm, 'Cat'), code), ['a costume called "walk"']);
    vm.quit();
});

// ---- sprites -------------------------------------------------------------------

const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"></svg>');

test('a whole sprite can be shared and added', async () => {
    const source = await gameProject();
    const hero = spriteOf(source, 'Hero');
    // These VMs have no storage, so put the picture there by hand.
    hero.getCostumes()[0].asset = {assetId: 'x', dataFormat: 'svg', data: SVG};
    hero.setXY(12, 34);
    const code = clone(packSprite(source, hero));
    source.quit();
    assert.deepEqual(server.checkCode(clone(code)), code);
    assert.equal(code.assets.length, 1);

    for (const separate of [false, true]) {
        const vm = await emptyProject({variables: {mine: ['score', 1]}}, {name: 'Hero'});
        assert.deepEqual(findSameNames(vm, null, code).map(v => v.name), ['score']);
        assert.deepEqual(await addCode(vm, code, {separate}), {name: 'Hero2', added: 3});
        const added = spriteOf(vm, 'Hero2');
        assert.deepEqual([added.x, added.y], [12, 34]);
        assert.equal(added.getCostumes()[0].name, 'one');
        assert.equal(added.getCostumes()[0].rotationCenterX, 3);
        assert.equal(Object.values(added.comments)[0].text, 'Starts the game');
        assert.deepEqual(findVariable(stageOf(vm), 'words', 'list').value, ['a', 'b'], 'lists arrive filled');
        run(vm);
        assert.equal(Number(findVariable(stageOf(vm), 'score').value), separate ? 1 : 11);
        if (separate) assert.equal(Number(findVariable(stageOf(vm), 'score2').value), 110);
        assert.equal(Number(findVariable(added, 'speed').value), 3);
        // Again: a second copy with its own variables.
        await addSprite(vm, code);
        assert.ok(spriteOf(vm, 'Hero3'));
        vm.quit();
    }
});

test('sprites that are too big or have a broken costume can\'t be shared', async () => {
    const vm = await gameProject();
    const hero = spriteOf(vm, 'Hero');
    assert.throws(() => packSprite(vm, hero), /costume "one" didn't load/);
    hero.getCostumes()[0].asset = {assetId: 'x', dataFormat: 'svg', data: new Uint8Array(LIMITS.assetBytes + 1)};
    assert.throws(() => packSprite(vm, hero), /too big/);
    vm.quit();
});

// ---- collaboration rooms ---------------------------------------------------------

/** Two people in one room: what the first one does arrives at the second one. */
const makeRoom = async () => {
    const people = [];
    for (let i = 0; i < 2; i++) {
        const vm = await emptyProject({variables: {mine: ['score', 1]}});
        vm.attachStorage(new ScratchStorage());
        people.push(vm);
    }
    const ops = [];
    const [sender, receiver] = [new VMSync(people[0], op => ops.push(clone(op))), new VMSync(people[1], () => {})];
    sender.install();
    sender.setCapturing(true);
    return {
        people,
        ops,
        /** Sends everything that waits, and checks that both projects are the same after it. */
        deliver: async () => {
            await sender.outgoing;
            for (const op of ops.splice(0)) await receiver.applyRemote(op, 'Friend');
            assert.equal(receiver.fingerprintText(), sender.fingerprintText());
        },
        close: () => {
            sender.uninstall();
            clearTimeout(receiver.workspaceRefreshTimer);
            people.forEach(vm => vm.quit());
        }
    };
};

for (const separate of [false, true]) {
    const how = separate ? 'with new variables' : 'with the project\'s variables';

    test(`everybody in a room gets an added script (${how})`, async () => {
        const room = await makeRoom();
        await addScripts(room.people[0], await shareGame(), {separate});
        await room.deliver();
        const vm = room.people[1];
        const [comment] = Object.values(spriteOf(vm, 'Cat').comments);
        assert.equal(comment.text, 'Starts the game');
        run(vm);
        assert.equal(Number(findVariable(stageOf(vm), separate ? 'score2' : 'score').value), separate ? 110 : 11);
        assert.equal(findVariable(stageOf(vm), 'words', 'list').value.length, 3, 'with what was in the list');
        assert.equal(Number(findVariable(spriteOf(vm, 'Cat'), 'speed').value), 3);
        room.close();
    });

    test(`everybody in a room gets an added sprite (${how})`, async () => {
        const source = await gameProject();
        const hero = spriteOf(source, 'Hero');
        hero.getCostumes()[0].asset = {assetId: 'x', dataFormat: 'svg', data: SVG};
        const code = clone(packSprite(source, hero));
        source.quit();

        const room = await makeRoom();
        await addSprite(room.people[0], code, {separate});
        await room.deliver();
        const vm = room.people[1];
        run(vm);
        assert.equal(Number(findVariable(stageOf(vm), separate ? 'score2' : 'score').value), separate ? 110 : 11);
        assert.equal(findVariable(stageOf(vm), 'words', 'list').value.length, 3, 'with what was in the list');
        assert.equal(Number(findVariable(spriteOf(vm, 'Hero'), 'speed').value), 3, 'the message arrived');
        room.close();
    });
}

// ---- broken and nasty code -------------------------------------------------------

const simple = () => ({
    version: 1,
    kind: 'script',
    blocks: [
        {id: 'b1', opcode: 'event_whenflagclicked', fields: {}, inputs: {}, next: 'b2', x: 0, y: 0},
        {id: 'b2', opcode: 'data_setvariableto', fields: {VARIABLE: ['a', 'v1']}, inputs: {VALUE: ['b3', 'b3']}},
        {id: 'b3', opcode: 'text', shadow: true, fields: {TEXT: ['hi']}, inputs: {}}
    ],
    variables: [{id: 'v1', name: 'a', type: 'variable', local: false, value: 0}],
    comments: []
});

const define = mutation => ({
    version: 1,
    kind: 'script',
    blocks: [
        {id: 'b1', opcode: 'procedures_definition', fields: {}, inputs: {custom_block: ['b2', 'b2']}},
        {id: 'b2', opcode: 'procedures_prototype', shadow: true, fields: {}, inputs: {}, mutation}
    ]
});

// The server and the editor both have to refuse these.
const NASTY = {
    'nothing': () => null,
    'a list': () => [],
    'another version': code => Object.assign(code, {version: 2}),
    'another kind': code => Object.assign(code, {kind: '__proto__'}),
    'no blocks': code => Object.assign(code, {blocks: []}),
    'blocks in a circle': code => {
        code.blocks[1].next = 'b1';
    },
    'blocks in a circle next to a good script': code => {
        code.blocks.push(
            {id: 'b4', opcode: 'looks_show', fields: {}, inputs: {}, next: 'b5'},
            {id: 'b5', opcode: 'looks_hide', fields: {}, inputs: {}, next: 'b4'}
        );
    },
    'a block in two places': code => {
        code.blocks[0].inputs.X = ['b3', null];
    },
    'a block inside itself': code => {
        code.blocks[1].inputs.VALUE = ['b2', null];
    },
    'the same id twice': code => {
        code.blocks.push(clone(code.blocks[0]));
    },
    'a block that isn\'t there': code => {
        code.blocks[1].next = 'b9';
    },
    'a shadow that isn\'t one': code => {
        delete code.blocks[2].shadow;
    },
    'a shadow on its own': code => {
        code.blocks.push({id: 'b4', opcode: 'text', shadow: true, fields: {TEXT: ['']}, inputs: {}});
    },
    'ids that mean something in JavaScript': code => {
        code.blocks[0].id = '__proto__';
    },
    'inputs that mean something in JavaScript': code => {
        code.blocks[1].inputs = JSON.parse('{"__proto__": ["b3", "b3"]}');
    },
    'fields that mean something in JavaScript': code => {
        code.blocks[2].fields = JSON.parse('{"constructor": ["x"]}');
    },
    'a field with an object': code => {
        code.blocks[2].fields.TEXT = [{toString: 'x'}];
    },
    'a variable that isn\'t there': code => {
        code.variables = [];
    },
    'a list used as a variable': code => {
        Object.assign(code.variables[0], {type: 'list', value: []});
    },
    'a variable with an object in it': code => {
        code.variables[0].value = {};
    },
    'a list with a list in it': code => {
        code.variables.push({id: 'v2', name: 'l', type: 'list', value: [[1]]});
    },
    'a list that\'s too long': code => {
        code.variables.push({id: 'v2', name: 'l', type: 'list', value: new Array(LIMITS.listItems + 1).fill(0)});
    },
    'a very long name': code => {
        code.variables[0].name = 'x'.repeat(LIMITS.name + 1);
    },
    'an opcode that isn\'t text': code => {
        code.blocks[0].opcode = ['looks_show'];
    },
    'an opcode with markup in it': code => {
        code.blocks[0].opcode = 'looks_show"/><block type="x';
    },
    'an extension from a website': code => {
        code.blocks[0].opcode = 'evil_run';
    },
    'an extra setting on a normal block': code => {
        code.blocks[0].mutation = {blockInfo: '{}'};
    },
    'a comment on a block that isn\'t there': code => {
        code.comments = [{block: 'b9', text: 'x'}];
    },
    'too many blocks': code => {
        for (let i = 4; i < LIMITS.scriptBlocks + 5; i++) {
            code.blocks.push({id: `b${i}`, opcode: 'looks_show', fields: {}, inputs: {}});
        }
    },
    'a script that\'s too long': code => {
        for (let i = 4; i < LIMITS.scriptLength + 5; i++) {
            code.blocks.push({id: `b${i}`, opcode: 'looks_show', fields: {}, inputs: {}, next: `b${i + 1}`});
        }
        delete code.blocks[code.blocks.length - 1].next;
    },
    'blocks nested too deep': code => {
        const last = LIMITS.nesting + 10;
        for (let i = 4; i <= last; i++) {
            const inputs = i === last ? {} : {OPERAND: [`b${i + 1}`, null]};
            code.blocks.push({id: `b${i}`, opcode: 'operator_not', fields: {}, inputs});
        }
    },
    'too much text': code => {
        code.blocks[2].fields.TEXT = ['x'.repeat(LIMITS.scriptBytes)];
    },
    'half a "define"': () => ({
        version: 1, kind: 'script', blocks: [{id: 'b1', opcode: 'procedures_definition', fields: {}, inputs: {}}]
    }),
    '"define" without its text': () => define(),
    '"define" with a nasty slot name': () => define({
        proccode: 'x %s', ids: ['__proto__'], names: ['a'], defaults: [''], warp: false
    }),
    '"define" with too few names': () => define({proccode: 'x %s', ids: ['a'], names: [], defaults: [''], warp: false}),
    'a sprite without a sprite': code => Object.assign(code, {kind: 'sprite'}),
    'a sprite without costumes': code => Object.assign(code, {kind: 'sprite', sprite: {name: 'x', costumes: []}}),
    'a sprite with a sound as costume': code => Object.assign(code, {
        kind: 'sprite',
        sprite: {name: 'x', costumes: [{name: 'x', asset: 0}]},
        assets: [{format: 'wav', data: 'UklGRg=='}]
    }),
    'a sprite with a file that isn\'t base64': code => Object.assign(code, {
        kind: 'sprite',
        sprite: {name: 'x', costumes: [{name: 'x', asset: 0}]},
        assets: [{format: 'svg', data: '<svg'}]
    }),
    'a sprite with a path as file type': code => Object.assign(code, {
        kind: 'sprite',
        sprite: {name: 'x', costumes: [{name: 'x', asset: 0}]},
        assets: [{format: '../../svg', data: 'PHN2Zz4='}]
    })
};

for (const [name, change] of Object.entries(NASTY)) {
    test(`refused: ${name}`, () => {
        const code = simple();
        const changed = change(code);
        const nasty = typeof changed === 'undefined' ? code : changed;
        assert.throws(() => checkCode(nasty), Error);
        // An error made for people, not a crash.
        assert.throws(() => server.checkCode(nasty), server.CodeError);
    });
}

test('good code passes, and what isn\'t known is left out', () => {
    const code = simple();
    Object.assign(code, {extensionURLs: {pen: 'https://evil.example'}, surprise: 1});
    code.blocks[0].surprise = '<script>';
    code.blocks[0].parent = 'b2';
    // Characters that would stop the editor from showing the sprite's blocks.
    code.blocks[2].fields.TEXT = ['a\u0000b\u001bc\uffff'];
    code.variables[0].name = 'n\u0007ame';
    for (const clean of [checkCode(clone(code)), server.checkCode(clone(code))]) {
        assert.doesNotMatch(JSON.stringify(clean), /evil|surprise|script>|parent/);
        assert.deepEqual(clean.blocks[2].fields.TEXT, ['abc']);
        assert.deepEqual(clean.blocks[1].fields.VARIABLE, ['name', 'v1'], 'the block shows the variable\'s real name');
    }
    assert.equal({}.surprise, undefined);
});

test('half an emoji doesn\'t break the editor', () => {
    const code = simple();
    code.blocks[2].fields.TEXT = ['ok \ud83d\ude00 half \ud83d'];
    assert.deepEqual(checkCode(clone(code)).blocks[2].fields.TEXT, ['ok \ud83d\ude00 half \ufffd']);
    assert.deepEqual(server.checkCode(clone(code)).blocks[2].fields.TEXT, ['ok \ud83d\ude00 half \ufffd']);
});
