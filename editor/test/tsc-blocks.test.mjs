/**
 * @fileoverview
 * Tests for TurboScratch's own Control, Operators and Looks blocks, and Scratch's "for each",
 * which the palette shows now. Each block runs in a real scratch-vm with TurboWarp's compiler
 * on and off, also inside "run without screen refresh". The clone block has its own tests.
 */

import {mock, test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import VM from 'scratch-vm';
import vmLog from 'scratch-vm/src/util/log.js';
import {OUR_OPCODES, installOurBlocks, usesOurBlocks} from '../src/lib/tsc-blocks/index.js';
import {saveFullProject} from '../src/lib/tsc-collab/full-sb3.js';
import VMSync from '../src/lib/tsc-collab/vm-sync.js';
import {
    MODES, Scripts, VARIABLE_ID, clonesOf, flagAndRun, inside, makeVM, number, project, readLog,
    runFrames, sprite, text
} from './tsc-blocks-helper.mjs';

/** Runs these tests in every mode. */
const testInAllModes = (name, fn) => {
    for (const mode of MODES) {
        test(`${name} (${mode.name})`, () => fn(mode));
    }
};

/** Puts blocks straight under the flag, or in a "run without screen refresh" block. */
const ways = [
    ['normal', (scripts, ...ids) => scripts.whenFlagClicked(...ids)],
    ['without screen refresh', (scripts, ...ids) => scripts.whenFlagClicked(scripts.withoutRefresh(...ids))]
];

/** Runs one sprite with the given blocks, in both ways, and checks what it wrote in the log. */
const expectLog = async (mode, build, expected, frames = 10) => {
    for (const [way, put] of ways) {
        const scripts = new Scripts();
        put(scripts, ...build(scripts));
        const vm = await makeVM(project([sprite('Hero', scripts)]), mode);
        flagAndRun(vm, frames);
        assert.deepEqual(readLog(vm), expected, way);
        assert.equal(vm.runtime.threads.length, 0, `the script finished (${way})`);
        vm.quit();
    }
};

/** A clock that only goes on when a test or the VM looks at it, so waiting takes no real time. */
const withFakeClock = async fn => {
    const realNow = Date.now;
    let now = 1000000;
    // The VM keeps scripts going until most of a frame's time is over, so time has to pass.
    Date.now = () => (now += 0.02);
    try {
        await fn({
            now: () => now,
            nextFrame: vm => {
                now += 33;
                runFrames(vm, 1);
            }
        });
    } finally {
        Date.now = realNow;
    }
};

// ---- if / else if / else ----------------------------------------------------------

const ifElseIfElse = (scripts, first, second, branches) => {
    const inputs = {};
    if (first !== null) inputs.CONDITION = inside(first);
    if (second !== null) inputs.CONDITION2 = inside(second);
    ['SUBSTACK', 'SUBSTACK2', 'SUBSTACK3'].forEach((name, i) => {
        if (branches[i]) inputs[name] = inside(branches[i]);
    });
    return scripts.block('control_if_else_if_else', inputs);
};

testInAllModes('if / else if / else runs exactly one branch', mode => expectLog(mode, s => {
    const all = [];
    for (const first of [true, false]) {
        for (const second of [true, false]) {
            all.push(
                ifElseIfElse(s, s.question(first), s.question(second), [s.log('first'), s.log('second'), s.log('third')]),
                s.log('next')
            );
        }
    }
    // Empty slots count as "no", and empty branches do nothing.
    all.push(
        ifElseIfElse(s, null, null, [s.log('first'), s.log('second'), s.log('empty')]),
        ifElseIfElse(s, null, s.question(true), [s.log('first'), null, s.log('third')]),
        ifElseIfElse(s, s.question(false), s.question(false), [s.log('first'), s.log('second'), null]),
        ifElseIfElse(s, null, null, []),
        s.log('end')
    );
    return all;
}, [
    'first', 'next', 'first', 'next', 'second', 'next', 'third', 'next', 'empty', 'end'
]));

testInAllModes('if / else if / else works inside itself and in loops', mode => expectLog(mode, s => [
    s.setVariable(0),
    s.repeat(4,
        s.changeVariable(1),
        ifElseIfElse(s, s.variableIs(1), s.variableIs(2), [
            s.log('one'),
            s.log('two'),
            ifElseIfElse(s, s.variableIs(3), null, [
                s.stack(s.log('three'), s.log('still three')),
                null,
                s.log('other')
            ])
        ])
    ),
    s.log('end')
], ['one', 'two', 'three', 'still three', 'other', 'end'], 20));

testInAllModes('blocks that wait can be in the branches', mode => withFakeClock(async clock => {
    for (const [way, put] of ways) {
        const s = new Scripts();
        put(s,
            s.repeat(2, ifElseIfElse(s, s.question(false), s.question(true), [
                s.log('first'),
                s.stack(s.log('before'), s.wait(0.5), s.log('after')),
                s.log('third')
            ])),
            s.log('end')
        );
        const vm = await makeVM(project([sprite('Hero', s)]), mode);
        flagAndRun(vm, 1);
        assert.deepEqual(readLog(vm), ['before'], way);
        for (let i = 0; i < 60; i++) clock.nextFrame(vm);
        assert.deepEqual(readLog(vm), ['before', 'after', 'before', 'after', 'end'], way);
        vm.quit();
    }
}));

testInAllModes('a branch that ends with "say for seconds" in a loop runs once each round', async mode => {
    // Blocks like this one wait for a promise. As the last block of a loop the compiler gives
    // them a shortcut to the next round, and that shortcut ends up in our block.
    for (const [way, put] of ways) {
        const s = new Scripts();
        const sayForSecs = () => s.block('looks_sayforsecs', {MESSAGE: text('hi'), SECS: number(0)});
        put(s,
            s.repeat(3, ifElseIfElse(s, s.question(true), null, [s.stack(s.log('round'), sayForSecs())])),
            s.repeat(2, ifElseIfElse(s, null, null, [null, null, s.stack(s.log('else'), sayForSecs())])),
            s.log('end')
        );
        const vm = await makeVM(project([sprite('Hero', s)]), mode);
        flagAndRun(vm, 1);
        for (let i = 0; i < 200 && vm.runtime.threads.length > 0; i++) {
            await new Promise(resolve => setTimeout(resolve, 1));
            runFrames(vm, 1);
        }
        assert.deepEqual(readLog(vm), ['round', 'round', 'round', 'else', 'else', 'end'], way);
        vm.quit();
    }
});

testInAllModes('"stop this script" works in a branch', mode => expectLog(mode, s => [
    s.log('start'),
    ifElseIfElse(s, null, s.question(true), [
        null,
        s.stack(s.log('stopping'), s.block('control_stop', {}, {STOP_OPTION: ['this script', null]}))
    ]),
    s.log('never')
], ['start', 'stopping']));

// ---- while and for each --------------------------------------------------------------

testInAllModes('while and for each repeat like they should', mode => expectLog(mode, s => {
    const forEach = value => s.block('control_for_each', {
        VALUE: number(value),
        SUBSTACK: inside(s.log({reporter: s.variable()}))
    }, {VARIABLE: ['n', VARIABLE_ID]});
    return [
        s.setVariable(0),
        s.block('control_while', {
            CONDITION: inside(s.block('operator_lt', {
                OPERAND1: [3, s.variable(), [10, '']],
                OPERAND2: text(3)
            })),
            SUBSTACK: inside(s.stack(s.changeVariable(1), s.log('while')))
        }),
        forEach(3),
        forEach(0),
        forEach(-5),
        forEach('NaN'),
        forEach(''),
        forEach(1.5)
    ];
}, ['while', 'while', 'while', 1, 2, 3, 1, 2], 30));

test('trying out "for each" in the palette makes no variable, other blocks there still run', async () => {
    const vm = await makeVM(project([sprite('Hero')]));
    vm.setEditingTarget(vm.runtime.getSpriteTargetByName('Hero').id);
    const add = (id, opcode, fields) => vm.runtime.flyoutBlocks.createBlock({
        id, opcode, fields, inputs: {}, next: null, parent: null, topLevel: true, shadow: false, x: 0, y: 0
    });
    add('each', 'control_for_each', {VARIABLE: {name: 'VARIABLE', id: 'not-yet', value: 'i', variableType: ''}});
    add('next', 'looks_nextcostume', {});
    const click = blockId => vm.flyoutBlockListener({type: 'ui', element: 'stackclick', blockId});
    click('each');
    runFrames(vm, 2);
    for (const target of vm.runtime.targets) {
        assert.equal(target.lookupVariableByNameAndType('i', ''), null);
    }
    click('next');
    runFrames(vm, 2);
    assert.equal(vm.runtime.getSpriteTargetByName('Hero').currentCostume, 1);
    vm.quit();
});

// ---- wait until or seconds ---------------------------------------------------------

const waitUntilOr = (s, question, seconds) => s.block('control_wait_until_or_seconds', {
    ...(question ? {CONDITION: inside(question)} : {}),
    DURATION: number(seconds)
});

testInAllModes('"wait until or seconds" goes on when the time is up', mode => withFakeClock(async clock => {
    for (const [way, put] of ways) {
        const s = new Scripts();
        put(s, waitUntilOr(s, s.question(false), 2), s.log('done'));
        const vm = await makeVM(project([sprite('Hero', s)]), mode);
        const start = clock.now();
        flagAndRun(vm, 1);
        while (readLog(vm).length === 0 && clock.now() - start < 10000) clock.nextFrame(vm);
        const waited = clock.now() - start;
        assert.deepEqual(readLog(vm), ['done'], way);
        // Without screen refresh a script takes a break only every half second, like with "wait".
        assert.ok(waited >= 2000 && waited < 2700, `waited ${waited} ms (${way})`);
        vm.quit();
    }
}));

testInAllModes('"wait until or seconds" goes on when the answer is yes', mode => withFakeClock(async clock => {
    for (const [way, put] of ways) {
        const s = new Scripts();
        put(s, waitUntilOr(s, s.variableIs(1), 'Infinity'), s.log('done'));
        // Another script says when.
        s.whenFlagClicked(s.wait(1), s.setVariable(1));
        const vm = await makeVM(project([sprite('Hero', s)]), mode);
        const start = clock.now();
        flagAndRun(vm, 1);
        while (readLog(vm).length === 0 && clock.now() - start < 10000) clock.nextFrame(vm);
        const waited = clock.now() - start;
        assert.deepEqual(readLog(vm), ['done'], way);
        assert.ok(waited >= 1000 && waited < 2200, `waited ${waited} ms (${way})`);
        vm.quit();
    }
}));

testInAllModes('"wait until or seconds" doesn\'t wait when it doesn\'t have to', mode => expectLog(mode, s => [
    waitUntilOr(s, s.question(true), 100),
    s.log('yes'),
    ...[0, -5, 'NaN', '', 'hello', '-Infinity'].map(seconds => waitUntilOr(s, null, seconds)),
    s.log('no time')
], ['yes', 'no time'], 1));

testInAllModes('"wait until or seconds" starts counting again every time', mode => withFakeClock(async clock => {
    const s = new Scripts();
    s.whenFlagClicked(s.repeat(3, waitUntilOr(s, null, 1), s.log('tick')));
    const vm = await makeVM(project([sprite('Hero', s)]), mode);
    const start = clock.now();
    flagAndRun(vm, 1);
    while (readLog(vm).length < 3 && clock.now() - start < 10000) clock.nextFrame(vm);
    const waited = clock.now() - start;
    assert.ok(waited >= 3000 && waited < 3400, `waited ${waited} ms`);
    vm.quit();
}));

testInAllModes('other scripts get their turn during "wait until or seconds"', mode => withFakeClock(async clock => {
    const s = new Scripts();
    s.whenFlagClicked(waitUntilOr(s, null, 1), s.log('done'));
    s.whenFlagClicked(s.repeat(5, s.block('motion_changexby', {DX: number(1)})), s.log('moved'));
    const vm = await makeVM(project([sprite('Hero', s)]), mode);
    flagAndRun(vm, 1);
    for (let i = 0; i < 40; i++) clock.nextFrame(vm);
    assert.deepEqual(readLog(vm), ['moved', 'done']);
    vm.quit();
}));

// ---- clones -------------------------------------------------------------------------

const deleteClones = (s, of) => s.block('control_delete_clones_of', {CLONE_OPTION: s.cloneMenu(of)});
const countClones = (s, of) => ({
    reporter: s.block('control_number_of_clones_of', {CLONE_OPTION: s.cloneMenu(of)})
});

testInAllModes('clones can be counted and deleted by sprite', async mode => {
    for (const [way, put] of ways) {
        const s = new Scripts();
        put(s,
            s.log(countClones(s, 'Ghost')),
            s.repeat(4, s.createClone('Ghost')),
            s.repeat(2, s.createClone()),
            s.log(countClones(s, 'Ghost')),
            s.log(countClones(s, '_myself_')),
            s.log(countClones(s, 'Nobody')),
            deleteClones(s, 'Nobody'),
            deleteClones(s, 'Ghost'),
            s.log(countClones(s, 'Ghost')),
            s.log(countClones(s, '_myself_')),
            s.createClone('Ghost'),
            s.log(countClones(s, 'Ghost')),
            deleteClones(s, '_myself_'),
            s.log(countClones(s, '_myself_'))
        );
        const vm = await makeVM(project([sprite('Hero', s), sprite('Ghost')]), mode);
        flagAndRun(vm, 20);
        assert.deepEqual(readLog(vm), [0, 4, 2, 0, 0, 2, 1, 0], way);
        assert.equal(vm.runtime._cloneCounter, 1, 'the clone limit knows about it');
        assert.ok(vm.runtime.getSpriteTargetByName('Hero') && vm.runtime.getSpriteTargetByName('Ghost'));
        vm.quit();
    }
});

testInAllModes('the scripts of deleted clones stop, the others go on', async mode => {
    const hero = new Scripts();
    hero.whenFlagClicked(
        hero.repeat(3, hero.createClone('Ghost')),
        hero.wait(0),
        deleteClones(hero, 'Ghost'),
        hero.setVariable('deleted'),
        hero.log('hero goes on')
    );
    const ghost = new Scripts();
    ghost.script(
        ghost.block('control_start_as_clone'),
        ghost.block('control_wait_until', {CONDITION: inside(ghost.variableIs('deleted'))}),
        ghost.log('a deleted clone is still running')
    );
    ghost.whenFlagClicked(
        ghost.block('control_wait_until', {CONDITION: inside(ghost.variableIs('deleted'))}),
        ghost.log('ghost goes on')
    );
    const vm = await makeVM(project([sprite('Hero', hero), sprite('Ghost', ghost)]), mode);
    flagAndRun(vm, 20);
    assert.deepEqual([...readLog(vm)].sort(), ['ghost goes on', 'hero goes on']);
    vm.quit();
});

testInAllModes('a clone that deletes all clones is gone too', async mode => {
    for (const [way, put] of [
        ['normal', (s, ...ids) => ids],
        ['without screen refresh', (s, ...ids) => [s.withoutRefresh(...ids)]]
    ]) {
        const s = new Scripts();
        s.whenFlagClicked(s.repeat(3, s.createClone()));
        s.script(
            s.block('control_start_as_clone'),
            s.block('control_wait_until', {
                CONDITION: inside(s.block('operator_equals', {
                    OPERAND1: [3, countClones(s, '_myself_').reporter, [10, '']],
                    OPERAND2: text(3)
                }))
            }),
            ...put(s, s.log('deleting'), deleteClones(s, '_myself_'), s.log('never'))
        );
        const vm = await makeVM(project([sprite('Hero', s)]), mode);
        flagAndRun(vm, 20);
        assert.deepEqual(readLog(vm), ['deleting'], way);
        assert.equal(clonesOf(vm, 'Hero').length, 0, way);
        assert.equal(vm.runtime.threads.length, 0, way);
        vm.quit();
    }
});

testInAllModes('the stage can use the clone blocks', async mode => {
    const stage = new Scripts();
    stage.whenFlagClicked(
        stage.createClone('Ghost'),
        stage.log(countClones(stage, 'Ghost')),
        stage.log(countClones(stage, '_myself_')),
        deleteClones(stage, '_myself_'),
        deleteClones(stage, 'Ghost'),
        stage.log(countClones(stage, 'Ghost'))
    );
    const vm = await makeVM(project([sprite('Ghost')], stage), mode);
    flagAndRun(vm);
    assert.deepEqual(readLog(vm), [1, 0, 0]);
    assert.ok(vm.runtime.getTargetForStage());
    vm.quit();
});

test('renaming a sprite updates the sprite menus', async () => {
    const s = new Scripts();
    s.whenFlagClicked(
        s.createClone('Ghost'),
        s.log(countClones(s, 'Ghost')),
        s.block('looks_go_in_front_of', {TO: s.menu('looks_go_in_front_of_menu', 'TO', 'Ghost')}),
        deleteClones(s, 'Ghost')
    );
    const vm = await makeVM(project([sprite('Hero', s), sprite('Ghost')]));
    vm.renameSprite(vm.runtime.getSpriteTargetByName('Ghost').id, 'Spook');
    const saved = JSON.stringify(vm.runtime.getSpriteTargetByName('Hero').blocks._blocks);
    assert.doesNotMatch(saved, /Ghost/);
    flagAndRun(vm);
    assert.deepEqual(readLog(vm), [1]);
    assert.equal(clonesOf(vm, 'Spook').length, 0);
    vm.quit();
});

// ---- operators ------------------------------------------------------------------------

/** Values that are easy to get wrong. */
const ODD_VALUES = [
    '', ' ', '0', '-0', '1', '10', '9', '1.0', '1e3', '1000', '-5', '0.1', 'apple', 'APPLE', 'banana', 'true',
    'false', 'NaN', 'Infinity', '-Infinity', '1e999', '0x10', '99999999999999999999'
];

/** Checks what reporters give: a list of [the block's inputs, expected value]. */
const expectValues = (mode, opcode, inputNames, cases, input = text) => expectLog(mode, s => (
    cases.map(([values]) => s.log({
        reporter: s.block(opcode, Object.fromEntries(values.map((value, i) => [inputNames[i], input(value)])))
    }))
), cases.map(([, expected]) => expected));

testInAllModes('<=, >= and != agree with Scratch\'s own <, > and =', async mode => {
    const s = new Scripts();
    const ids = [];
    for (const a of ODD_VALUES) {
        for (const b of ODD_VALUES) {
            for (const opcode of ['operator_lt', 'operator_equals', 'operator_gt',
                'operator_less_or_equal', 'operator_greater_or_equal', 'operator_not_equal']) {
                ids.push(s.log({reporter: s.block(opcode, {OPERAND1: text(a), OPERAND2: text(b)})}));
            }
        }
    }
    s.whenFlagClicked(...ids);
    const vm = await makeVM(project([sprite('Hero', s)]), mode);
    flagAndRun(vm);
    const log = readLog(vm);
    assert.equal(log.length, ids.length);
    for (let i = 0; i < log.length; i += 6) {
        const [less, equal, greater, lessOrEqual, greaterOrEqual, notEqual] = log.slice(i, i + 6);
        const n = i / 6;
        const which = `"${ODD_VALUES[Math.floor(n / ODD_VALUES.length)]}" and "${ODD_VALUES[n % ODD_VALUES.length]}"`;
        assert.equal(lessOrEqual, less || equal, `<= with ${which}`);
        assert.equal(greaterOrEqual, greater || equal, `>= with ${which}`);
        assert.equal(notEqual, !equal, `!= with ${which}`);
    }
    vm.quit();
});

testInAllModes('keep between', mode => expectValues(mode, 'operator_keep_between', ['NUM', 'FROM', 'TO'], [
    [[50, 0, 100], 50],
    [[-3, 0, 100], 0],
    [[250, 0, 100], 100],
    [[0.5, 0, 1], 0.5],
    // The two ends the other way around.
    [[250, 100, 0], 100],
    [[-3, 100, 0], 0],
    [[7, 5, 5], 5],
    [['Infinity', 0, 100], 100],
    [['-Infinity', 0, 100], 0],
    [[1e300, '-Infinity', 'Infinity'], 1e300],
    // Text that isn't a number is 0, like in "+".
    [['hello', 5, 10], 5],
    [['NaN', -1, 1], 0],
    [['', '', ''], 0]
]));

testInAllModes('to the power of', mode => expectValues(mode, 'operator_power', ['NUM1', 'NUM2'], [
    [[2, 3], 8],
    [[5, 0], 1],
    [[0, 0], 1],
    [[2, -1], 0.5],
    [[9, 0.5], 3],
    [[-2, 3], -8],
    [[10, 1000], Infinity],
    [[0, -1], Infinity],
    // Like "sqrt of -1".
    [[-1, 0.5], NaN],
    [['apple', 2], 0],
    [['', ''], 1]
]));

testInAllModes('replace text', mode => expectValues(mode, 'operator_replace_text', ['FIND', 'REPLACEMENT', 'TEXT'], [
    [['a', 'o', 'banana'], 'bonono'],
    [['an', '', 'banana'], 'ba'],
    // Big and small letters are the same, like in "contains".
    [['A', 'o', 'banAna'], 'bonono'],
    [['aa', 'b', 'aaaaa'], 'bba'],
    // The new text can have the old text in it.
    [['a', 'aa', 'aba'], 'aabaa'],
    [['x', 'o', 'banana'], 'banana'],
    // Nothing to look for: nothing changes.
    [['', 'o', 'banana'], 'banana'],
    [['a', 'o', ''], ''],
    [['banana split', 'o', 'banana'], 'banana'],
    // Only letters, no secret meanings.
    [['.', '$&', 'a.b'], 'a$&b'],
    [['(', '\\', '(('], '\\\\'],
    [[1, 2, 101], '202'],
    [['0', '', '1.50'], '1.5'],
    [['i', 'x', 'İi'], 'İx'],
    [['😀', '🐘', 'a😀b'], 'a🐘b']
]));

testInAllModes('letters from to', mode => expectValues(mode, 'operator_letters_of', ['FROM', 'TO', 'STRING'], [
    [[1, 3, 'apple'], 'app'],
    [[2, 2, 'apple'], 'p'],
    [[1, 5, 'apple'], 'apple'],
    [[4, 99, 'apple'], 'le'],
    [[0, 2, 'apple'], 'ap'],
    [[-4, -1, 'apple'], ''],
    [[-4, 0, 'apple'], ''],
    [[3, 1, 'apple'], ''],
    [[6, 9, 'apple'], ''],
    [[1.9, 2.9, 'apple'], 'ap'],
    [[1, 'Infinity', 'apple'], 'apple'],
    [['-Infinity', 'Infinity', 'apple'], 'apple'],
    [['Infinity', 'Infinity', 'apple'], ''],
    [['NaN', 2, 'apple'], 'ap'],
    [[1, 'hello', 'apple'], ''],
    [['', '', 'apple'], ''],
    [[1, 2, ''], ''],
    [[2, 3, 12345], '23'],
    [[1, 1e300, 'apple'], 'apple']
]));

testInAllModes('if then else gives one of the two values', mode => expectLog(mode, s => {
    const choose = (question, yes, no) => s.log({
        reporter: s.block('operator_if_then_else', {
            ...(question ? {CONDITION: inside(question)} : {}),
            THEN: yes,
            ELSE: no
        })
    });
    const reporter = id => [3, id, [10, '']];
    return [
        choose(s.question(true), text('yes'), text('no')),
        choose(s.question(false), text('yes'), text('no')),
        choose(null, text('yes'), text('')),
        // A number stays a number and yes/no stays yes/no.
        choose(s.question(true), reporter(s.block('operator_add', {NUM1: number(1), NUM2: number(2)})), text('')),
        choose(s.question(false), text(''), reporter(s.question(true))),
        choose(s.question(true), reporter(s.block('operator_if_then_else', {
            CONDITION: inside(s.question(false)), THEN: text('a'), ELSE: text('b')
        })), text('c'))
    ];
}, ['yes', 'no', '', 3, true, 'b']));

testInAllModes('if then else can pick a costume whose name is a number', async mode => {
    // The compiler turns "2" into the number 2 where it can, but costume "2" isn't costume #2.
    const s = new Scripts();
    s.whenFlagClicked(s.block('looks_switchcostumeto', {
        COSTUME: inside(s.block('operator_if_then_else', {
            CONDITION: inside(s.question(true)), THEN: text('2'), ELSE: text('x')
        }))
    }));
    const vm = await makeVM(project([sprite('Hero', s, {costumes: ['x', 'y', '2']})]), mode);
    flagAndRun(vm);
    assert.equal(vm.runtime.getSpriteTargetByName('Hero').currentCostume, 2);
    vm.quit();
});

test('very long texts are fine', async () => {
    for (const compiler of [true, false]) {
        const s = new Scripts();
        const long = 'aB.'.repeat(100000);
        s.whenFlagClicked(
            s.log({reporter: s.block('operator_replace_text', {
                FIND: text(long), REPLACEMENT: text('x'), TEXT: text(`${long}${long}`)
            })}),
            s.log({reporter: s.block('operator_length', {
                STRING: [3, s.block('operator_replace_text', {
                    FIND: text('b'), REPLACEMENT: text('cc'), TEXT: text(long)
                }), [10, '']]
            })})
        );
        const vm = await makeVM(project([sprite('Hero', s)]), {compiler});
        flagAndRun(vm);
        assert.deepEqual(readLog(vm), ['xx', 400000]);
        vm.quit();
    }
});

testInAllModes('the pointy blocks fit in questions, and all of them in loops that wait', mode => expectLog(mode, s => [
    s.setVariable(0),
    s.changeVariable(1),
    s.block('control_repeat_until', {
        CONDITION: inside(s.block('operator_greater_or_equal', {
            OPERAND1: [3, s.variable(), [10, '']],
            OPERAND2: [3, s.block('operator_power', {NUM1: number(2), NUM2: number(2)}), [10, '']]
        })),
        SUBSTACK: inside(s.stack(s.log({reporter: s.variable()}), s.changeVariable(1)))
    }),
    s.block('control_if', {
        CONDITION: inside(s.block('operator_and', {
            OPERAND1: inside(s.block('operator_less_or_equal', {OPERAND1: text(4), OPERAND2: text(4)})),
            OPERAND2: inside(s.block('operator_not', {
                OPERAND: inside(s.block('operator_not_equal', {OPERAND1: text('a'), OPERAND2: text('A')}))
            }))
        })),
        SUBSTACK: inside(s.log('yes'))
    })
], [1, 2, 3, 'yes'], 20));

// ---- layers ---------------------------------------------------------------------------

testInAllModes('go in front of, and layer', async mode => {
    const names = ['A', 'B', 'C', 'D'];
    const order = vm => vm.runtime.executableTargets.map(target => target.getName()).join(' ');
    for (const [mover, other, expected] of [
        ['A', 'C', 'Stage B C A D'],
        ['A', 'B', 'Stage B A C D'],
        ['D', 'A', 'Stage A D B C'],
        ['B', 'A', 'Stage A B C D'],
        ['A', 'D', 'Stage B C D A'],
        ['D', 'C', 'Stage A B C D'],
        // Nothing happens with itself, the stage or nobody.
        ['B', 'B', 'Stage A B C D'],
        ['B', 'Stage', 'Stage A B C D'],
        ['B', '', 'Stage A B C D']
    ]) {
        const s = new Scripts();
        s.whenFlagClicked(
            s.block('looks_go_in_front_of', {TO: s.menu('looks_go_in_front_of_menu', 'TO', other)}),
            s.log({reporter: s.block('looks_layer')})
        );
        const vm = await makeVM(project(names.map((name, i) => (
            sprite(name, name === mover ? s : new Scripts(), {layerOrder: i + 1})
        ))), mode);
        flagAndRun(vm);
        assert.equal(order(vm), expected, `${mover} goes in front of ${other}`);
        assert.deepEqual(readLog(vm), [expected.split(' ').indexOf(mover)]);
        vm.quit();
    }
});

testInAllModes('go in front of also passes the clones, and the stage can\'t use it', async mode => {
    const hero = new Scripts();
    const goInFrontOf = s => s.block('looks_go_in_front_of', {
        TO: s.menu('looks_go_in_front_of_menu', 'TO', 'Tree')
    });
    hero.whenFlagClicked(hero.wait(0), goInFrontOf(hero), hero.log({reporter: hero.block('looks_layer')}));
    const tree = new Scripts();
    tree.whenFlagClicked(tree.createClone(), tree.createClone());
    // A clone can go in front of its own sprite.
    tree.script(tree.block('control_start_as_clone'), goInFrontOf(tree));
    const stage = new Scripts();
    stage.whenFlagClicked(goInFrontOf(stage), stage.log({reporter: stage.block('looks_layer')}));
    const vm = await makeVM(project([
        sprite('Hero', hero, {layerOrder: 1}),
        sprite('Tree', tree, {layerOrder: 2}),
        sprite('Bird', new Scripts(), {layerOrder: 3})
    ], stage), mode);
    flagAndRun(vm, 10);
    const layers = vm.runtime.executableTargets.map(target => target.getName());
    assert.deepEqual(layers, ['Stage', 'Tree', 'Tree', 'Tree', 'Hero', 'Bird']);
    assert.deepEqual(readLog(vm), [0, 4]);
    vm.quit();
});

// ---- saving, copying, and the editor ----------------------------------------------------

/** A sprite that uses all blocks. What it writes in the log shows that they all worked. */
const everything = () => {
    const s = new Scripts();
    const compare = (opcode, a, b) => s.log({reporter: s.block(opcode, {OPERAND1: text(a), OPERAND2: text(b)})});
    s.whenFlagClicked(
        s.block('control_create_clone_with', {
            CLONE_OPTION: s.cloneMenu('_myself_'),
            COSTUME: s.menu('looks_costume', 'COSTUME', 'b'),
            X: number(1),
            Y: number(2)
        }),
        s.log(countClones(s, '_myself_')),
        deleteClones(s, '_myself_'),
        s.log(countClones(s, '_myself_')),
        ifElseIfElse(s, s.question(false), s.question(true), [s.log('first'), s.log('second'), s.log('third')]),
        waitUntilOr(s, s.question(true), 5),
        s.block('looks_go_in_front_of', {TO: s.menu('looks_go_in_front_of_menu', 'TO', 'Ghost')}),
        s.log({reporter: s.block('operator_greater_or_equal', {
            OPERAND1: [3, s.block('looks_layer'), [10, '']], OPERAND2: text(1)
        })}),
        compare('operator_less_or_equal', 3, 2),
        compare('operator_not_equal', 3, 2),
        s.log({reporter: s.block('operator_keep_between', {NUM: number(7), FROM: number(1), TO: number(5)})}),
        s.log({reporter: s.block('operator_power', {NUM1: number(2), NUM2: number(3)})}),
        s.log({reporter: s.block('operator_replace_text', {
            FIND: text('a'), REPLACEMENT: text('o'), TEXT: text('banana')
        })}),
        s.log({reporter: s.block('operator_letters_of', {FROM: number(1), TO: number(3), STRING: text('apple')})}),
        s.log({reporter: s.block('operator_if_then_else', {
            CONDITION: inside(s.question(true)), THEN: text('yes'), ELSE: text('no')
        })})
    );
    return s;
};
const EVERYTHING_LOG = [1, 0, 'second', true, false, true, 5, 8, 'bonono', 'app', 'yes'];

const opcodesIn = target => new Set(Object.values(target.blocks._blocks).map(block => block.opcode));

test('the sprite in the tests below uses every block of ours', async () => {
    const vm = await makeVM(project([sprite('Hero', everything()), sprite('Ghost')]));
    const used = opcodesIn(vm.runtime.getSpriteTargetByName('Hero'));
    assert.deepEqual(OUR_OPCODES.filter(opcode => !used.has(opcode)), []);
    assert.ok(usesOurBlocks(vm));
    vm.deleteSprite(vm.runtime.getSpriteTargetByName('Hero').id);
    assert.ok(!usesOurBlocks(vm));
    vm.quit();
});

test('all blocks survive saving and loading, also the way a collaboration room does it', async () => {
    const vm = await makeVM(project([sprite('Hero', everything()), sprite('Ghost')]));
    // Without this the VM can't put the costumes in the file.
    vm.serializeAssets = () => [];
    const files = {
        'project.json': vm.toJSON(),
        '.sb3 file': await vm.saveProjectSb3('arraybuffer'),
        'collaboration': await saveFullProject(vm)
    };
    // "control_" and the others mean built-in blocks, not extensions the loader would look for.
    assert.deepEqual(JSON.parse(files['project.json']).extensions, []);
    vm.quit();

    for (const [name, file] of Object.entries(files)) {
        for (const mode of MODES) {
            const loaded = await makeVM(file, mode);
            flagAndRun(loaded, 10);
            assert.deepEqual(readLog(loaded), EVERYTHING_LOG, `${name}, ${mode.name}`);
            loaded.quit();
        }
    }
});

test('all blocks work in a duplicated sprite and after dragging a script to another sprite', async () => {
    const vm = await makeVM(project([sprite('Hero', everything()), sprite('Ghost'), sprite('Other')]));
    const hero = vm.runtime.getSpriteTargetByName('Hero');
    for (const heroCostume of hero.getCostumes()) heroCostume.asset = {assetId: heroCostume.assetId};
    await vm.duplicateSprite(hero.id);
    const other = vm.runtime.getSpriteTargetByName('Other');
    await vm.shareBlocksToTarget(JSON.parse(JSON.stringify(Object.values(hero.blocks._blocks))), other.id, hero.id);

    for (const name of ['Hero2', 'Other']) {
        assert.deepEqual(
            [...opcodesIn(vm.runtime.getSpriteTargetByName(name))].sort(),
            [...opcodesIn(hero)].sort()
        );
    }
    vm.deleteSprite(hero.id);
    flagAndRun(vm, 10);
    const count = value => readLog(vm).filter(item => item === value).length;
    assert.equal(readLog(vm).length, 2 * EVERYTHING_LOG.length);
    for (const value of EVERYTHING_LOG) {
        assert.equal(count(value), 2 * EVERYTHING_LOG.filter(item => item === value).length, String(value));
    }
    vm.quit();
});

test('blocks that someone adds arrive in a collaboration room', async () => {
    const makeRoomVM = () => makeVM(project([sprite('Hero'), sprite('Ghost')]));
    const [mine, theirs, source] = [
        await makeRoomVM(), await makeRoomVM(), await makeVM(project([sprite('Hero', everything())]))
    ];
    const ops = [];
    const sender = new VMSync(mine, op => ops.push(JSON.parse(JSON.stringify(op))));
    const receiver = new VMSync(theirs, () => {});
    mine.setEditingTarget(mine.runtime.getSpriteTargetByName('Hero').id);
    theirs.setEditingTarget(theirs.runtime.getSpriteTargetByName('Ghost').id);

    // What the workspace says when a script is put down. This is also the text form the VM
    // gives the workspace when you switch to another sprite.
    const {blocks} = source.runtime.getSpriteTargetByName('Hero');
    const [blockId] = blocks.getScripts();
    sender.install();
    sender.setCapturing(true);
    try {
        mine.blockListener({type: 'create', blockId, xml: {outerHTML: blocks.blockToXML(blockId)}});
        await sender.outgoing;
    } finally {
        sender.setCapturing(false);
        sender.uninstall();
    }
    assert.equal(ops.length, 1);
    await receiver.applyRemote(ops[0], 'Friend');

    assert.equal(sender.fingerprintText(), receiver.fingerprintText());
    for (const vm of [mine, theirs]) {
        flagAndRun(vm, 10);
        assert.deepEqual(readLog(vm), EVERYTHING_LOG);
    }
    for (const vm of [mine, theirs, source]) vm.quit();
});

test('our opcodes are new, and look like built-in blocks', () => {
    const plain = new VM();
    assert.equal(new Set(OUR_OPCODES).size, OUR_OPCODES.length);
    for (const opcode of OUR_OPCODES) {
        assert.match(opcode, /^(control|operator|looks)_/);
        assert.equal(plain.runtime.getOpcodeFunction(opcode), undefined, `${opcode} isn't Scratch's or TurboWarp's`);
    }
    plain.quit();
});

test('installing changes nothing in the palette\'s extension categories, also when done twice', async () => {
    const vm = await makeVM(project([sprite('Hero', everything()), sprite('Ghost')]));
    installOurBlocks(vm);
    const error = mock.method(vmLog, 'error');
    // A category called "control" here would replace the whole Control category.
    assert.deepEqual(vm.runtime.getBlocksXML(), []);
    assert.equal(error.mock.callCount(), 0);
    error.mock.restore();
    assert.equal(vm.runtime._blockInfo.length, 1);
    await vm.extensionManager.loadExtensionURL('pen');
    assert.deepEqual(vm.runtime.getBlocksXML().map(category => category.id), ['pen']);
    flagAndRun(vm, 10);
    assert.deepEqual(readLog(vm), EVERYTHING_LOG);
    vm.quit();
});

test('every block of ours is in the palette', () => {
    const palette = readFileSync(new URL('../src/lib/make-toolbox-xml.js', import.meta.url), 'utf8');
    for (const opcode of OUR_OPCODES) {
        const places = palette.split(`type="${opcode}"`).length + palette.split(`compare('${opcode}')`).length - 2;
        assert.equal(places, 1, `${opcode} is there once`);
    }
});
