/**
 * @fileoverview
 * Tests for the version saver's decisions: numbers, which versions belong to the
 * same project, what changed, and which old versions are thrown away.
 */

import {test} from 'node:test';
import assert from 'node:assert/strict';
import VM from 'scratch-vm';
import vmLog from 'scratch-vm/src/util/log.js';
import {
    versionName, comparedWith, findMatchingProject
} from '../src/lib/tsc-versions/numbering.js';
import {digestProject, isSameProject} from '../src/lib/tsc-versions/digest.js';
import {describeChanges, listNames} from '../src/lib/tsc-versions/changes.js';
import {describeReason, describeTime, mergeReason} from '../src/lib/tsc-versions/wording.js';
import {
    chooseVersionsToDelete, getRoomLimit, measureVersions, MAX_COPIED
} from '../src/lib/tsc-versions/thinning.js';
import {chooseOldVersionsToCopy} from '../src/lib/tsc-versions/old-restore-points.js';
import {BlockDeleteWatcher, MANY_BLOCKS} from '../src/lib/tsc-versions/block-deletes.js';

// The test projects have no image files and nothing to draw with, and the VM warns
// about that for every costume.
const realWarn = vmLog.warn;
vmLog.warn = (...args) => {
    if (typeof args[0] === 'string' && /^No (storage|rendering) module present/.test(args[0])) return;
    realWarn(...args);
};

// ---- small projects to test with -----------------------------------------------

const costume = (name, letter = 'a') => {
    const assetId = letter.repeat(32);
    return {
        name, assetId, md5ext: `${assetId}.svg`, dataFormat: 'svg', rotationCenterX: 0, rotationCenterY: 0
    };
};

const sound = (name, letter = 's') => {
    const assetId = letter.repeat(32);
    return {name, assetId, md5ext: `${assetId}.wav`, dataFormat: 'wav', format: '', rate: 48000, sampleCount: 10};
};

/** A script of "move 10 steps" blocks under a green flag; count includes the flag. */
const script = (prefix, count, {x = 0, y = 0, steps = 10} = {}) => {
    const blocks = {};
    for (let i = 0; i < count; i++) {
        blocks[`${prefix}${i}`] = {
            opcode: i === 0 ? 'event_whenflagclicked' : 'motion_movesteps',
            next: i + 1 < count ? `${prefix}${i + 1}` : null,
            parent: i > 0 ? `${prefix}${i - 1}` : null,
            inputs: i === 0 ? {} : {STEPS: [1, [4, String(steps)]]},
            fields: {},
            shadow: false,
            topLevel: i === 0
        };
    }
    Object.assign(blocks[`${prefix}0`], {x, y});
    return blocks;
};

const stage = (more = {}) => ({
    isStage: true,
    name: 'Stage',
    variables: {},
    lists: {},
    broadcasts: {},
    blocks: {},
    comments: {},
    currentCostume: 0,
    costumes: [costume('backdrop1', 'b')],
    sounds: [],
    volume: 100,
    layerOrder: 0,
    tempo: 60,
    videoTransparency: 50,
    videoState: 'on',
    textToSpeechLanguage: null,
    ...more
});

const sprite = (name, more = {}) => ({
    isStage: false,
    name,
    variables: {},
    lists: {},
    broadcasts: {},
    blocks: {},
    comments: {},
    currentCostume: 0,
    costumes: [costume('walk1')],
    sounds: [],
    volume: 100,
    layerOrder: 1,
    visible: true,
    x: 0,
    y: 0,
    size: 100,
    direction: 90,
    draggable: false,
    rotationStyle: 'all around',
    ...more
});

const project = (...targets) => ({
    targets,
    monitors: [],
    extensions: [],
    meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}
});

const changes = async (before, after, titles) => describeChanges(
    (await digestProject(before)).outline,
    (await digestProject(after)).outline,
    titles
);

// ---- numbers -------------------------------------------------------------------------

test('versions are called 1.1, 1.2 ... 1.12', () => {
    assert.equal(versionName(1), '1.1');
    assert.equal(versionName(12), '1.12');
});

test('a version is compared with the one it was made from', () => {
    const versions = [1, 2, 3, 5].map(number => ({number, after: number - 1}));
    assert.equal(comparedWith(versions[0], versions), null);
    assert.equal(comparedWith(versions[1], versions).number, 1);
    // 1.4 is gone, so 1.5 is compared with 1.3
    assert.equal(comparedWith(versions[3], versions).number, 3);
    // Made after going back to 1.2
    assert.equal(comparedWith({number: 6, after: 2}, versions).number, 2);
    // The very first version of this project was deleted
    assert.equal(comparedWith({number: 3, after: 2}, [{number: 3}, {number: 4}]), null);
    // What's open now isn't a version yet
    assert.equal(comparedWith({number: Infinity, after: 5}, versions).number, 5);
});

// ---- which project is it? -----------------------------------------------------------

const saved = more => ({
    title: 'Project', created: 100, number: 1, project: 'p1', hash: 'h1', shape: 's1', assets: {'a.svg': 1}, ...more
});
const opened = more => ({hash: 'x', shape: 'x', assetIds: ['a.svg'], title: null, room: null, ...more});

test('a file is recognised by what is in it, also after renaming it', () => {
    const versions = [saved(), saved({number: 2, hash: 'h2', shape: 's2', created: 200}), saved({project: 'p2', hash: 'z'})];
    assert.deepEqual(
        findMatchingProject(opened({hash: 'h1', title: 'Other name'}), versions, []),
        {version: versions[0], exact: true}
    );
    // Only positions or variable values are different
    assert.deepEqual(
        findMatchingProject(opened({shape: 's2'}), versions, []),
        {version: versions[1], exact: false}
    );
});

test('two projects that only have the same title are not mixed up', () => {
    const versions = [saved({title: 'Game', assets: {'cat.svg': 1, 'meow.wav': 1}})];
    assert.equal(findMatchingProject(opened({title: 'Game', assetIds: ['dog.svg', 'woof.wav']}), versions, []), null);
    // Same title and most of the same costumes: edited on another computer.
    assert.equal(
        findMatchingProject(opened({title: 'Game', assetIds: ['cat.svg', 'new.svg']}), versions, []).version,
        versions[0]
    );
    // A title that says nothing (like "Project") is passed as null and never matches.
    assert.equal(findMatchingProject(opened({assetIds: ['cat.svg']}), versions, []), null);
});

test('only the newest version of a project counts for matching by title', () => {
    const versions = [
        saved({title: 'Game', number: 1, created: 1, assets: {'cat.svg': 1}}),
        saved({title: 'Game', number: 2, created: 2, assets: {'dog.svg': 1}})
    ];
    assert.equal(findMatchingProject(opened({title: 'Game', assetIds: ['cat.svg']}), versions, []), null);
});

test('coming back to a room continues the list of that room', () => {
    const versions = [saved(), saved({project: 'p2', number: 7, hash: 'h7', created: 50})];
    const projects = [{key: 'p1', room: null}, {key: 'p2', room: 'ROOM1'}];
    const match = findMatchingProject(opened({room: 'ROOM1'}), versions, projects);
    assert.equal(match.version.number, 7);
    assert.equal(match.exact, false);
    assert.equal(findMatchingProject(opened({room: 'ROOM2'}), versions, projects), null);
});

// ---- hashes ----------------------------------------------------------------------------

test('block IDs and script order do not count as changes', async () => {
    const one = await digestProject(project(stage(), sprite('Cat', {
        blocks: {...script('a', 3), ...script('b', 2, {x: 200})}
    })));
    const other = await digestProject(project(stage(), sprite('Cat', {
        blocks: {...script('x', 2, {x: 200}), ...script('y', 3)}
    })));
    assert.equal(one.hash, other.hash);
    assert.equal(one.shape, other.shape);
});

test('things that change while a project runs are only in the full hash', async () => {
    const variables = value => ({variables: {id1: ['score', value]}});
    const before = await digestProject(project(stage(variables(0)), sprite('Cat')));
    const after = await digestProject(project(stage(variables(99)), sprite('Cat', {x: 50})));
    assert.notEqual(before.hash, after.hash);
    assert.equal(before.shape, after.shape);
});

test('every real edit is noticed', async () => {
    const base = await digestProject(project(stage(), sprite('Cat', {blocks: script('a', 3)})));
    const edits = [
        project(stage(), sprite('Dog', {blocks: script('a', 3)})),
        project(stage(), sprite('Cat', {blocks: script('a', 4)})),
        project(stage(), sprite('Cat', {blocks: script('a', 3, {steps: 11})})),
        project(stage(), sprite('Cat', {blocks: script('a', 3, {x: 99})})),
        project(stage(), sprite('Cat', {blocks: script('a', 3), costumes: [costume('walk1', 'z')]})),
        project(stage(), sprite('Cat', {blocks: script('a', 3), sounds: [sound('pop')]})),
        project(stage({lists: {l: ['names', []]}}), sprite('Cat', {blocks: script('a', 3)})),
        project(stage(), sprite('Cat', {blocks: script('a', 3)}), sprite('Cat2'))
    ];
    for (const edit of edits) {
        assert.equal(isSameProject(base, await digestProject(edit)), false);
    }
});

test('drawing scripts again moves them a pixel, and that is not an edit', async () => {
    const at = (x, y) => digestProject(project(stage(), sprite('Cat', {
        blocks: {...script('a', 3, {x, y}), ...script('b', 3, {x: 500})}
    })));
    const base = await at(205, 243);
    assert.equal(isSameProject(base, await at(204, 244)), true);
    assert.equal(isSameProject(base, await at(210, 243)), false);
});

test('deleting a sprite gives the others new layer numbers, and that is not an edit', async () => {
    const [cat, dog] = [sprite('Cat', {layerOrder: 1}), sprite('Dog', {layerOrder: 2, costumes: [costume('d', 'd')]})];
    assert.deepEqual(
        await changes(project(stage(), cat, dog), project(stage(), {...dog, layerOrder: 1})),
        ['Deleted sprite Cat']
    );
    assert.deepEqual(
        await changes(project(stage(), cat, dog), project(stage(), {...cat, layerOrder: 3}, dog)),
        ['Changed which sprite is in front']
    );
});

test('a project that was saved and opened again is the same', async () => {
    const vm = new VM();
    await vm.loadProject(project(
        stage({variables: {v: ['score', 5]}, lists: {l: ['names', ['a', 1]]}}),
        sprite('Cat', {
            blocks: {...script('a', 4), loose: [12, 'score', 'v', 30, 40]},
            comments: {c: {blockId: 'a0', x: 10, y: 20, width: 100, height: 100, minimized: false, text: 'hi'}},
            x: 12.5
        })
    ));
    const first = JSON.parse(vm.toJSON());
    await vm.loadProject(JSON.stringify(first));
    const second = JSON.parse(vm.toJSON());
    const digests = await Promise.all([first, second].map(i => digestProject(i)));
    assert.equal(isSameProject(digests[0], digests[1]), true);
    assert.equal(digests[0].shape, digests[1].shape);
    assert.deepEqual(digests[0].outline.targets[1].blocks, {
        event_whenflagclicked: 1, motion_movesteps: 3, data_variable: 1
    });
});

test('a very long script does not overflow', async () => {
    const {outline} = await digestProject(project(stage(), sprite('Cat', {blocks: script('a', 20000)})));
    assert.equal(outline.targets[1].blocks.motion_movesteps, 19999);
});

// ---- what changed ------------------------------------------------------------------------

test('nothing changed', async () => {
    const same = project(stage(), sprite('Cat'));
    assert.deepEqual(await changes(same, same), []);
});

test('sprites: deleted, new and renamed', async () => {
    const cat = sprite('Cat', {blocks: script('a', 3)});
    const dog = sprite('Dog', {costumes: [costume('sit', 'd')]});
    assert.deepEqual(await changes(project(stage(), cat, dog), project(stage(), dog)), ['Deleted sprite Cat']);
    assert.deepEqual(await changes(project(stage(), dog), project(stage(), dog, cat)), ['New sprite Cat']);
    assert.deepEqual(
        await changes(project(stage(), cat, dog), project(stage(), {...cat, name: 'Tiger'}, dog)),
        ['Renamed sprite Cat to Tiger']
    );
    // Two sprites with the same content: the one that stayed in its place was renamed.
    assert.deepEqual(
        await changes(
            project(stage(), sprite('Cat'), sprite('Cat2', {x: 80})),
            project(stage(), sprite('Hero', {x: 80}))
        ),
        ['Deleted sprite Cat', 'Renamed sprite Cat2 to Hero']
    );
    const five = ['A', 'B', 'C', 'D', 'E'].map(name => sprite(name));
    assert.deepEqual(
        await changes(project(stage(), ...five), project(stage())),
        ['Deleted 5 sprites: A, B, C and 2 more']
    );
});

test('blocks: added, deleted, changed and moved', async () => {
    const withBlocks = blocks => project(stage(), sprite('Dog', {blocks}));
    assert.deepEqual(await changes(withBlocks({}), withBlocks(script('a', 12))), ['Added 12 blocks in Dog']);
    assert.deepEqual(await changes(withBlocks(script('a', 3)), withBlocks(script('a', 2))), ['Deleted 1 block in Dog']);
    assert.deepEqual(
        await changes(withBlocks(script('a', 3)), withBlocks(script('a', 3, {steps: 99}))),
        ['Changed blocks in Dog']
    );
    assert.deepEqual(
        await changes(withBlocks(script('a', 3)), withBlocks(script('a', 3, {x: 300}))),
        ['Moved blocks around in Dog']
    );
    const turn = script('a', 3);
    turn.a2 = {...turn.a2, opcode: 'motion_turnright'};
    assert.deepEqual(
        await changes(withBlocks(script('a', 3)), withBlocks(turn)),
        ['Added 1 block and deleted 1 in Dog']
    );
});

test('costumes, backdrops and sounds', async () => {
    const dog = (costumes, sounds = []) => project(stage(), sprite('Dog', {costumes, sounds}));
    const [a, b, c] = [costume('one', '1'), costume('two', '2'), costume('three', '3')];
    assert.deepEqual(await changes(dog([a]), dog([a, b])), ['New costume in Dog: two']);
    assert.deepEqual(await changes(dog([a]), dog([a, b, c])), ['2 new costumes in Dog: two and three']);
    assert.deepEqual(await changes(dog([a, b]), dog([a])), ['Deleted costume in Dog: two']);
    assert.deepEqual(await changes(dog([a]), dog([costume('one', '9')])), ['Changed costume in Dog: one']);
    assert.deepEqual(await changes(dog([a]), dog([costume('uno', '1')])), ['Renamed costume in Dog: one is now uno']);
    assert.deepEqual(await changes(dog([a, b]), dog([b, a])), ['Changed the order of the costumes in Dog']);
    assert.deepEqual(await changes(dog([a]), dog([a], [sound('pop')])), ['New sound in Dog: pop']);
    assert.deepEqual(
        await changes(project(stage()), project(stage({costumes: [costume('backdrop1', 'b'), costume('night', 'n')]}))),
        ['New backdrop: night']
    );
});

test('variables are followed by ID, so renaming is not deleting', async () => {
    const withVariables = (variables, lists = {}) => project(stage({variables, lists}));
    assert.deepEqual(await changes(withVariables({}), withVariables({v: ['score', 0]})), ['New variable score']);
    assert.deepEqual(
        await changes(withVariables({v: ['score', 0]}), withVariables({v: ['points', 0]})),
        ['Renamed variable score to points']
    );
    assert.deepEqual(await changes(withVariables({}, {l: ['names', []]}), withVariables({})), ['Deleted list names']);
    assert.deepEqual(
        await changes(withVariables({v: ['score', 0]}), withVariables({v: ['score', 7]})),
        ['Variables have other values']
    );
});

test('the most important changes come first', async () => {
    const before = project(stage(), sprite('Cat'), sprite('Dog', {costumes: [costume('sit', 'd')]}));
    const after = project(stage(), sprite('Dog', {costumes: [costume('sit', 'd')], x: 5, blocks: script('a', 2)}));
    assert.deepEqual(await changes(before, after, {before: 'Project', after: 'My game'}), [
        'Deleted sprite Cat',
        'Added 2 blocks in Dog',
        'Moved or changed the look of Dog',
        'Renamed the project to My game'
    ]);
});

test('settings are only compared when both versions know them', async () => {
    const same = project(stage());
    const at = async framerate => (await digestProject(same, framerate ? {framerate} : null)).outline;
    assert.deepEqual(describeChanges(await at(30), await at(60)), ['Changed the settings (like FPS or stage size)']);
    assert.deepEqual(describeChanges(await at(null), await at(60)), []);
});

test('listNames', () => {
    assert.equal(listNames(['A']), 'A');
    assert.equal(listNames(['A', 'B']), 'A and B');
    assert.equal(listNames(['A', 'B', 'C', 'D']), 'A, B, C and D');
    assert.equal(listNames(['A', 'B', 'C', 'D', 'E']), 'A, B, C and 2 more');
});

// ---- why and when ------------------------------------------------------------------------

test('why a version was saved', () => {
    assert.deepEqual(describeReason({reason: 'automatic', type: 0}), ['Saved automatically']);
    assert.deepEqual(
        describeReason({reason: 'before', type: 0, before: {action: 'delete-sprite', name: 'Cat'}}),
        ['Right before sprite Cat was deleted']
    );
    assert.deepEqual(
        describeReason({reason: 'saved', type: 1, before: {action: 'open-version', number: 12}}),
        ['You saved the project', 'Right before going back to 1.12']
    );
    // Restore points from before the version saver
    assert.deepEqual(describeReason({type: 0}), ['Saved automatically']);
    assert.deepEqual(describeReason({type: 1}), ['You saved this version']);
});

test('saving twice without changes only adds the new reason and note', () => {
    const version = {reason: 'saved', note: ''};
    assert.equal(mergeReason(version, {reason: 'automatic'}), null);
    assert.deepEqual(mergeReason(version, {reason: 'made', note: 'jumping works'}), {
        reason: 'made', note: 'jumping works'
    });
    assert.deepEqual(mergeReason({reason: 'made', note: 'one'}, {reason: 'made', note: 'two'}), {note: 'one · two'});
    const before = {action: 'delete-sprite', name: 'Cat'};
    assert.deepEqual(mergeReason(version, {reason: 'before', before}), {before});
    const leaving = {action: 'open-version', number: 2};
    assert.deepEqual(mergeReason(version, {reason: 'before', before: leaving}), {before: leaving});
    // What was deleted stays, that's how people find the version back.
    assert.equal(mergeReason({reason: 'before', before}, {reason: 'before', before: leaving}), null);
});

test('times are easy to read', () => {
    const at = (...date) => new Date(...date).getTime() / 1000;
    const now = at(2026, 11, 23, 15, 0);
    assert.deepEqual(describeTime(at(2026, 11, 23, 14, 59, 30), now), {ago: 'just now', exact: 'today at 14:59'});
    assert.deepEqual(describeTime(at(2026, 11, 23, 14, 5), now), {ago: '55 minutes ago', exact: 'today at 14:05'});
    assert.deepEqual(describeTime(at(2026, 11, 22, 9, 0), now), {ago: '1 day ago', exact: 'yesterday at 9:00'});
    assert.deepEqual(describeTime(at(2025, 0, 2, 9, 30), now).exact, '2 January 2025 at 9:30');
});

// ---- throwing away old versions ------------------------------------------------------------

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = 2000000000;

let nextId = 1;
const stored = (age, more = {}) => ({
    id: nextId++,
    project: 'p',
    number: 1e6 - Math.round(age),
    created: NOW - age,
    type: 0,
    reason: 'automatic',
    note: '',
    before: null,
    projectSize: 1000,
    thumbnailSize: 100,
    assets: {},
    ...more
});
const keptOf = (versions, options) => {
    const deleted = new Set(chooseVersionsToDelete(versions, NOW, options));
    return versions.filter(version => !deleted.has(version.id));
};

test('everything from the last hour stays', () => {
    const versions = Array.from({length: 50}, (_, i) => stored(i * MINUTE));
    assert.equal(keptOf(versions).length, 50);
});

test('automatic versions get thinner with age', () => {
    // One every 5 minutes for 60 days
    const versions = Array.from({length: 60 * 24 * 12}, (_, i) => stored(i * 5 * MINUTE));
    const kept = keptOf(versions, {maxAutomatic: Infinity});
    const between = (from, to) => kept.filter(i => NOW - i.created >= from && NOW - i.created < to).length;
    assert.ok(between(0, HOUR) === 12);
    assert.ok(Math.abs(between(HOUR, DAY) - (23 * 6)) <= 2);
    assert.ok(Math.abs(between(DAY, 7 * DAY) - (6 * 24)) <= 2);
    assert.ok(Math.abs(between(7 * DAY, 30 * DAY) - 23) <= 2);
    assert.ok(Math.abs(between(30 * DAY, 60 * DAY) - 5) <= 2);
    // And never more than 100 per project
    assert.equal(keptOf(versions).length, 100);
});

test('thinning again right away deletes nothing more', () => {
    const versions = Array.from({length: 2000}, (_, i) => stored(i * 7 * MINUTE));
    const kept = keptOf(versions);
    assert.equal(keptOf(kept).length, kept.length);
});

test('versions from the person stay forever', () => {
    const versions = [
        stored(900 * DAY, {type: 1, reason: 'made'}),
        stored(900 * DAY + 1, {type: 1, reason: 'posted'}),
        stored(900 * DAY + 2, {note: 'important'}),
        // Manual restore point from TurboWarp
        stored(900 * DAY + 3, {type: 1, reason: undefined}), // eslint-disable-line no-undefined
        stored(1)
    ];
    assert.equal(keptOf(versions, {maxBytes: 0, maxAutomatic: 0}).length, versions.length);
});

test('saves stay for 30 days, then the last one of each day', () => {
    const recent = Array.from({length: 40}, (_, i) => stored(i * HOUR, {type: 1, reason: 'saved'}));
    assert.equal(keptOf(recent).length, 40);
    const midnight = NOW - (NOW % DAY) - (40 * DAY);
    const old = [1, 2, 3].map(hour => stored(NOW - (midnight + (hour * HOUR)), {type: 1, reason: 'saved'}));
    assert.deepEqual(keptOf(old), [old[2]]);
});

test('a version from right before a deletion is preferred', () => {
    const start = (NOW - (NOW % HOUR)) - (3 * DAY);
    const at = (minute, more) => stored(NOW - (start + (minute * MINUTE)), more);
    const versions = [
        at(5),
        at(20, {reason: 'before', before: {action: 'delete-sprite', name: 'Cat'}}),
        at(40),
        stored(1)
    ];
    assert.deepEqual(keptOf(versions), [versions[1], versions[3]]);
});

test('the newest automatic version of every project stays', () => {
    const versions = [stored(800 * DAY, {project: 'old'}), stored(801 * DAY, {project: 'old'}), stored(1)];
    const kept = keptOf(versions, {maxBytes: 0});
    assert.deepEqual(kept, [versions[0], versions[2]]);
});

test('over the space limit the oldest automatic versions go first', () => {
    const versions = Array.from({length: 10}, (_, i) => stored(i * MINUTE, {project: i % 2 ? 'p' : 'q'}));
    const kept = keptOf(versions, {maxBytes: 4 * 1100});
    assert.deepEqual(kept, versions.slice(0, 4));
    // The version that's open must stay
    assert.ok(keptOf(versions, {maxBytes: 0, keep: [versions[9].id]}).includes(versions[9]));
});

test('restore points copied from the old editor do not get thinner with age', () => {
    // 12 from one evening half a year ago, like the old editor kept them
    const old = Array.from({length: 12}, (_, i) => stored((180 * DAY) + (i * 5 * MINUTE), {copied: true}));
    const recent = Array.from({length: 5}, (_, i) => stored(i * MINUTE));
    assert.equal(keptOf(recent.concat(old)).length, 17);
    // The old editor goes on making them, so only the newest ones stay.
    const many = Array.from({length: 40}, (_, i) => stored(i * HOUR, {copied: true}));
    assert.deepEqual(keptOf(many), many.slice(0, MAX_COPIED));
});

test('copying old restore points: all when they fit, else the newest', () => {
    const old = (name, assets) => ({name, metadata: {projectSize: 90, thumbnailSize: 10, assets}});
    const versions = [old('a', {cat: 1000}), old('b', {cat: 1000, dog: 500}), old('c', {dog: 500})];
    const chosen = (room, saved = []) => chooseOldVersionsToCopy(versions, new Set(saved), room).map(i => i.name);
    // Oldest first, so the numbers go up with time. Pictures and sounds count once.
    assert.deepEqual(chosen(1800), ['a', 'b', 'c']);
    assert.deepEqual(chosen(1799), ['b', 'c']);
    assert.deepEqual(chosen(600), ['c']);
    assert.deepEqual(chosen(599), []);
    assert.deepEqual(chosen(-5), []);
    // What we already have doesn't need space.
    assert.deepEqual(chosen(300, ['cat', 'dog']), ['a', 'b', 'c']);
});

test('a full disk only costs old versions when that really helps', () => {
    const MB = 1000 * 1000;
    // Something else fills the disk: deleting a few small versions would only lose them.
    assert.equal(getRoomLimit(MB, MB), null);
    // Free 10 MB, or twice what the new version needs.
    assert.equal(getRoomLimit(200 * MB, MB), 190 * MB);
    assert.equal(getRoomLimit(200 * MB, 20 * MB), 160 * MB);
    assert.equal(getRoomLimit(60 * MB, 100 * MB), 0);
});

test('pictures and sounds shared by versions count once', () => {
    const versions = [
        stored(1, {assets: {a: 5000}}), stored(2, {assets: {a: 5000}}), stored(3, {assets: {a: 5000, b: 300}})
    ];
    const size = measureVersions(versions);
    assert.equal(size.total, (3 * 1100) + 5300);
    size.remove(versions[2]);
    assert.equal(size.total, (2 * 1100) + 5000);
});

// ---- deleting blocks --------------------------------------------------------------------------

/** Loads a sprite with a script, and sends Blockly events to it like the editor does. */
const openBlocks = async blocks => {
    const vm = new VM();
    await vm.loadProject(project(
        stage({variables: {v: ['score', 5]}}),
        sprite('Cat', {blocks})
    ));
    const target = vm.runtime.targets.find(i => !i.isStage);
    vm.setEditingTarget(target.id);
    const watcher = new BlockDeleteWatcher();
    const variables = vm.runtime.getTargetForStage().variables;
    return {
        vm,
        target,
        watcher,
        before: JSON.stringify(target.blocks._blocks),
        send: event => {
            const result = watcher.handle(target, event, id => variables[id] || null);
            target.blocks.blocklyListen(event);
            return result;
        }
    };
};

test('dragging a big script out and deleting it: the old place is remembered', async () => {
    const {target, before, send} = await openBlocks(script('a', 8));
    // Take block 2 and everything under it out of the script...
    assert.equal(send({type: 'move', group: 'g', blockId: 'a2', oldParentId: 'a1', newCoordinate: {x: 5, y: 5}}), null);
    assert.equal(target.blocks._blocks.a1.next, null);
    assert.equal(send({type: 'move', group: 'g', blockId: 'a2', newCoordinate: {x: -300, y: 5}}), null);
    // ...and drop it on the block list.
    const found = send({type: 'delete', group: 'g', blockId: 'a2'});
    assert.deepEqual(found.before, {action: 'delete-blocks', sprite: 'Cat'});
    assert.equal(JSON.stringify(found.blocks), before);
    // The deletion itself still happened
    assert.equal(Object.keys(target.blocks._blocks).filter(id => /^a/.test(id)).length, 2);
});

test('blocks and comments made or deleted in the same action are put back too', async () => {
    const {target, before, send, watcher} = await openBlocks(script('a', 8));
    target.comments.c = {id: 'c', blockId: 'a3', x: 1, y: 2, text: 'hi'};
    target.blocks._blocks.a3.comment = 'c';
    const withComment = JSON.stringify(target.blocks._blocks);
    assert.notEqual(withComment, before);
    // The VM needs a browser to read this event, so here the block is made directly.
    watcher.handle(target, {type: 'create', group: 'g', blockId: 'new', ids: ['new']});
    target.blocks.createBlock({
        id: 'new', opcode: 'motion_movesteps', next: null, parent: null, inputs: {}, fields: {}, topLevel: true
    });
    send({type: 'comment_delete', group: 'g', commentId: 'c', blockId: 'a3'});
    assert.equal(target.comments.c, undefined); // eslint-disable-line no-undefined
    const found = send({type: 'delete', group: 'g', blockId: 'a0'});
    assert.equal(JSON.stringify(found.blocks), withComment);
    assert.deepEqual(Object.keys(found.comments), ['c']);
});

test('"delete 40 blocks" one script at a time counts as one action', async () => {
    const blocks = Object.assign({}, ...Array.from({length: 10}, (_, i) => script(`s${i}-`, 1)));
    const {before, send} = await openBlocks(blocks);
    const results = Array.from({length: 10}, (_, i) => {
        const result = send({type: 'delete', group: 'g', blockId: `s${i}-0`});
        // The recorder reads the blocks right away too, before the next event.
        return result && JSON.stringify(result.blocks);
    });
    const found = results.filter(Boolean);
    assert.equal(found.length, 1);
    assert.equal(results.indexOf(found[0]), MANY_BLOCKS - 1);
    // Also the ones that were deleted before it was clear that it's many.
    assert.equal(found[0], before);
});

test('deleting a few blocks, or gray boxes, saves nothing', async () => {
    const {send, target} = await openBlocks(script('a', MANY_BLOCKS - 1));
    const shadow = Object.keys(target.blocks._blocks).find(id => target.blocks._blocks[id].shadow);
    assert.ok(shadow);
    assert.equal(send({type: 'delete', group: '1', blockId: shadow}), null);
    assert.equal(send({type: 'delete', group: '2', blockId: 'not-here'}), null);
    assert.equal(send({type: 'delete', group: '3', blockId: 'a0'}), null);
});

test('separate small deletes are separate actions', async () => {
    const {send} = await openBlocks({...script('a', 3), ...script('b', 3)});
    assert.equal(send({type: 'delete', group: '1', blockId: 'a0'}), null);
    assert.equal(send({type: 'delete', group: '2', blockId: 'b0'}), null);
});

test('deleting a variable is always saved first, with the blocks that use it', async () => {
    const {before, send} = await openBlocks({
        a: {
            opcode: 'data_setvariableto',
            next: null,
            parent: null,
            inputs: {VALUE: [1, [10, '0']]},
            fields: {VARIABLE: ['score', 'v']},
            shadow: false,
            topLevel: true,
            x: 0,
            y: 0
        }
    });
    assert.equal(send({type: 'delete', group: 'g', blockId: 'a'}), null);
    const found = send({type: 'var_delete', group: 'g', varId: 'v'});
    assert.deepEqual(found.before, {action: 'delete-variable', name: 'score', list: false});
    assert.equal(JSON.stringify(found.blocks), before);
});
