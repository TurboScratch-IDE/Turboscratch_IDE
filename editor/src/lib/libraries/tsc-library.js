/**
 * @fileoverview
 * TurboScratch IDE's own library items: the platypus sprite, its two costumes and its sound.
 *
 * tw-async-libraries.js puts these in front of Scratch's big lists, so they are shown first.
 * Their files live in src/lib/default-project/ and are bundled with the editor
 * (tsc-library-assets.js puts them in storage's built-in cache), so they work offline and in
 * the desktop app, and never need Scratch's asset server.
 *
 * This file is plain data (no webpack-only imports) so the unit tests can read it.
 * Every assetId is the MD5 of its file: test/tsc-library.test.mjs checks that they still match,
 * so if you change a file, put its new MD5 here (and sampleCount for the sound).
 */

/**
 * Costume a: the platypus every new project starts with (pixel art from branding/platypus.svg,
 * scaled 2.5x). Its assetId must never change, or projects made with it would lose their costume.
 */
export const platypusCostumeA = {
    assetId: 'f03cceae15b2cff8e23a7da15918f906',
    name: 'platypus-a',
    bitmapResolution: 1,
    md5ext: 'f03cceae15b2cff8e23a7da15918f906.svg',
    dataFormat: 'svg',
    rotationCenterX: 62.5,
    rotationCenterY: 30
};

/**
 * Costume b: mouth open and tail up (branding/platypus-b.svg). Same size and rotation centre as
 * costume a, so "next costume" makes the platypus look like it's growling and wagging.
 */
export const platypusCostumeB = {
    assetId: 'da44c259f28f6fc5f8500ba4d7c74efc',
    name: 'platypus-b',
    bitmapResolution: 1,
    md5ext: 'da44c259f28f6fc5f8500ba4d7c74efc.svg',
    dataFormat: 'svg',
    rotationCenterX: 62.5,
    rotationCenterY: 30
};

/**
 * A short friendly growl and a little squeak, made by scripts/make-platypus-sound.js
 * (16-bit mono WAV). Written the way sprites and projects list their sounds.
 */
export const platypusSound = {
    assetId: 'a3bea3f8bd13a71a90fe65ac8bffdd28',
    name: 'Platypus',
    dataFormat: 'wav',
    format: '',
    rate: 22050,
    sampleCount: 18522,
    md5ext: 'a3bea3f8bd13a71a90fe65ac8bffdd28.wav'
};

// "turboscratch" lets people find all of our own items by searching for it
const PLATYPUS_TAGS = ['animals', 'mammals', 'turboscratch'];

/**
 * A costume in the shape the costume library uses (named like Scratch's, e.g. "Abby-a").
 * @param {object} costume One of the costumes above.
 * @param {string} name Name shown in the costume library.
 * @returns {object} Costume library item.
 */
const costumeLibraryItem = (costume, name) => ({
    name,
    tags: PLATYPUS_TAGS,
    assetId: costume.assetId,
    bitmapResolution: costume.bitmapResolution,
    dataFormat: costume.dataFormat,
    md5ext: costume.md5ext,
    rotationCenterX: costume.rotationCenterX,
    rotationCenterY: costume.rotationCenterY
});

// Same shape as the items in sprites.json
export const tscSprites = [
    {
        name: 'Platypus',
        tags: PLATYPUS_TAGS,
        isStage: false,
        variables: {},
        costumes: [platypusCostumeA, platypusCostumeB],
        sounds: [platypusSound],
        blocks: {}
    }
];

// Same shape as the items in costumes.json
export const tscCostumes = [
    costumeLibraryItem(platypusCostumeA, 'Platypus-a'),
    costumeLibraryItem(platypusCostumeB, 'Platypus-b')
];

// Same shape as the items in sounds.json (where "dataFormat" holds what sprites call "format")
export const tscSounds = [
    {
        name: platypusSound.name,
        tags: PLATYPUS_TAGS,
        assetId: platypusSound.assetId,
        dataFormat: platypusSound.format,
        md5ext: platypusSound.md5ext,
        sampleCount: platypusSound.sampleCount,
        rate: platypusSound.rate
    }
];
