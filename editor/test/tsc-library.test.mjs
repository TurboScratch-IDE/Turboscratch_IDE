import {test} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import {
    platypusCostumeA,
    platypusCostumeB,
    platypusSound,
    tscCostumes,
    tscSounds,
    tscSprites
} from '../src/lib/libraries/tsc-library.js';
import {getCostumeLibrary, getSoundLibrary, getSpriteLibrary} from '../src/lib/libraries/tw-async-libraries.js';
import projectData from '../src/lib/default-project/project-data.js';
import scratchSprites from '../src/lib/libraries/sprites.json' with {type: 'json'};
import scratchCostumes from '../src/lib/libraries/costumes.json' with {type: 'json'};
import scratchSounds from '../src/lib/libraries/sounds.json' with {type: 'json'};

const assetDir = new URL('../src/lib/default-project/', import.meta.url);
const readAsset = name => fs.readFileSync(new URL(name, assetDir));
const md5 = data => crypto.createHash('md5').update(data)
    .digest('hex');

// Every bundled asset file, by "<md5>.<ext>", so entries can be matched to the real files
const bundledFiles = new Map();
for (const name of fs.readdirSync(assetDir)) {
    if (/\.(svg|wav)$/.test(name)) {
        bundledFiles.set(`${md5(readAsset(name))}.${name.split('.').pop()}`, name);
    }
}

/**
 * Reads the parts of a WAV file's header we care about (walking the chunks, not assuming offsets).
 * @param {Buffer} wav The file.
 * @returns {object} format, channels, rate, bits, sampleCount and the samples (scaled to -1..1).
 */
const readWav = wav => {
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
    assert.equal(wav.readUInt32LE(4), wav.length - 8, 'RIFF size should match the file size');
    const info = {};
    let offset = 12;
    while (offset + 8 <= wav.length) {
        const id = wav.toString('ascii', offset, offset + 4);
        const size = wav.readUInt32LE(offset + 4);
        const body = offset + 8;
        if (id === 'fmt ') {
            info.format = wav.readUInt16LE(body);
            info.channels = wav.readUInt16LE(body + 2);
            info.rate = wav.readUInt32LE(body + 4);
            info.byteRate = wav.readUInt32LE(body + 8);
            info.blockAlign = wav.readUInt16LE(body + 12);
            info.bits = wav.readUInt16LE(body + 14);
        } else if (id === 'data') {
            assert.ok(body + size <= wav.length, 'data chunk should fit in the file');
            info.sampleCount = size / info.blockAlign;
            info.samples = [];
            for (let i = 0; i < size; i += 2) info.samples.push(wav.readInt16LE(body + i) / 32768);
        }
        offset = body + size + (size % 2);
    }
    return info;
};

const allEntries = () => [
    ...tscSprites.flatMap(sprite => [...sprite.costumes, ...sprite.sounds]),
    ...tscCostumes,
    ...tscSounds
];

test('every TurboScratch library asset is the MD5 of a bundled file', () => {
    assert.ok(allEntries().length > 0);
    for (const entry of allEntries()) {
        assert.ok(bundledFiles.has(entry.md5ext), `${entry.name}: no bundled file has MD5 ${entry.md5ext}`);
        assert.equal(entry.md5ext, `${entry.assetId}.${entry.md5ext.split('.').pop()}`, entry.name);
    }
    // And the right file for each
    assert.equal(platypusCostumeA.md5ext, `${md5(readAsset('platypus.svg'))}.svg`);
    assert.equal(platypusCostumeB.md5ext, `${md5(readAsset('platypus-b.svg'))}.svg`);
    assert.equal(platypusSound.md5ext, `${md5(readAsset('platypus.wav'))}.wav`);
});

test('costume a keeps the asset ID that existing projects use', () => {
    assert.equal(platypusCostumeA.assetId, 'f03cceae15b2cff8e23a7da15918f906');
});

test('both costumes have the same size and rotation centre', () => {
    const size = svg => svg.match(/<svg [^>]*>/)[0].match(/(viewBox|width|height)="[^"]*"/g);
    assert.deepEqual(
        size(readAsset('platypus-b.svg').toString()),
        size(readAsset('platypus.svg').toString())
    );
    for (const costume of [platypusCostumeB, ...tscCostumes]) {
        assert.equal(costume.rotationCenterX, platypusCostumeA.rotationCenterX);
        assert.equal(costume.rotationCenterY, platypusCostumeA.rotationCenterY);
    }
});

test('the WAV header matches the sound entries', () => {
    const wav = readWav(readAsset('platypus.wav'));
    assert.equal(wav.format, 1, 'plain PCM');
    assert.equal(wav.channels, 1, 'mono');
    assert.equal(wav.bits, 16);
    assert.equal(wav.blockAlign, 2);
    assert.equal(wav.byteRate, wav.rate * 2);
    for (const entry of [platypusSound, ...tscSounds, ...tscSprites.flatMap(sprite => sprite.sounds)]) {
        assert.equal(entry.rate, wav.rate, entry.name);
        assert.equal(entry.sampleCount, wav.sampleCount, entry.name);
    }
});

test('the sound is a sensible length and level, centred, without clicks at the ends', () => {
    const {samples, rate} = readWav(readAsset('platypus.wav'));
    const seconds = samples.length / rate;
    assert.ok(seconds >= 0.6 && seconds <= 1.2, `length ${seconds} s`);
    const peak = Math.max(...samples.map(Math.abs));
    const peakDbfs = 20 * Math.log10(peak);
    assert.ok(peakDbfs > -1.5 && peakDbfs < -0.5, `peak ${peakDbfs} dBFS`);
    const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
    assert.ok(Math.abs(mean) < 0.001, `DC offset ${mean}`);
    assert.ok(Math.abs(samples[0]) < 0.001 && Math.abs(samples[samples.length - 1]) < 0.001, 'fades in and out');
});

test('library items have the same shape as Scratch\'s', () => {
    const keys = item => Object.keys(item).sort();
    for (const sprite of tscSprites) {
        assert.deepEqual(keys(sprite), keys(scratchSprites[0]));
        for (const costume of sprite.costumes) assert.deepEqual(keys(costume), keys(scratchSprites[0].costumes[0]));
        for (const sound of sprite.sounds) assert.deepEqual(keys(sound), keys(scratchSprites[0].sounds[0]));
        assert.ok(sprite.tags.includes('animals'));
    }
    for (const costume of tscCostumes) {
        assert.deepEqual(keys(costume), keys(scratchCostumes[0]));
        assert.ok(costume.tags.includes('animals'));
    }
    for (const sound of tscSounds) {
        assert.deepEqual(keys(sound), keys(scratchSounds[0]));
        assert.ok(sound.tags.includes('animals'));
    }
    assert.deepEqual(tscSprites[0].costumes.map(c => c.name), ['platypus-a', 'platypus-b']);
    assert.deepEqual(tscSprites[0].sounds.map(s => s.name), ['Platypus']);
});

test('our items come first in the libraries, and their names are not taken', async () => {
    const lists = [
        [await getSpriteLibrary(), tscSprites, scratchSprites],
        [await getCostumeLibrary(), tscCostumes, scratchCostumes],
        [await getSoundLibrary(), tscSounds, scratchSounds]
    ];
    for (const [library, ours, scratch] of lists) {
        assert.deepEqual(library.slice(0, ours.length), ours);
        assert.equal(library.length, ours.length + scratch.length);
        // The library uses names as React keys and to remember favourites
        const names = library.map(item => item.name);
        assert.equal(new Set(names).size, names.length, 'names should be unique');
    }
    assert.equal((await getSpriteLibrary())[0].name, 'Platypus');
});

test('new projects start with both platypus costumes and the platypus sound', () => {
    const project = projectData();
    const platypus = project.targets.find(target => target.name === 'Platypus');
    assert.ok(platypus && !platypus.isStage);
    assert.deepEqual(platypus.costumes, [platypusCostumeA, platypusCostumeB]);
    assert.equal(platypus.currentCostume, 0, 'costume a is shown first');
    assert.equal(platypus.costumes[0].assetId, 'f03cceae15b2cff8e23a7da15918f906');
    assert.deepEqual(platypus.sounds, [platypusSound]);
    // Copies, so loading a project can never change the library's items
    assert.notEqual(platypus.costumes[0], platypusCostumeA);
    assert.notEqual(platypus.sounds[0], platypusSound);
});

test('every asset of the default project is bundled and listed in default-project/index.js', () => {
    const indexSource = fs.readFileSync(new URL('index.js', assetDir), 'utf8');
    for (const target of projectData().targets) {
        for (const asset of [...target.costumes, ...target.sounds]) {
            const file = bundledFiles.get(asset.md5ext);
            assert.ok(file, `${target.name}/${asset.name}: no bundled file has MD5 ${asset.md5ext}`);
            assert.ok(indexSource.includes(`!./${file}'`), `index.js should import ${file}`);
            assert.equal(asset.dataFormat, file.split('.').pop());
        }
    }
});
