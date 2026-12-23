/**
 * @fileoverview
 * The files behind TurboScratch IDE's own library items (see tsc-library.js), bundled into the
 * editor by webpack. Scratch's library items are downloaded from Scratch's asset server; ours
 * are not on that server at all, so:
 * - storage.js puts these files in its built-in cache, so adding the items, playing the sound
 *   preview and loading projects that use them works offline and in the desktop app;
 * - library-item.jsx shows their thumbnails from the bundled copies.
 */

/* eslint-disable import/no-unresolved */
import platypusCostumeAText from '!raw-loader!../default-project/platypus.svg';
import platypusCostumeBText from '!raw-loader!../default-project/platypus-b.svg';
import platypusSoundData from '!arraybuffer-loader!../default-project/platypus.wav';
/* eslint-enable import/no-unresolved */
import platypusCostumeAURL from '../default-project/platypus.svg';
import platypusCostumeBURL from '../default-project/platypus-b.svg';
import {TextEncoder} from '../tw-text-encoder';
import {platypusCostumeA, platypusCostumeB, platypusSound} from './tsc-library';

// "<md5>.<ext>" -> URL of the bundled file, for library thumbnails
const iconURLs = {
    [platypusCostumeA.md5ext]: platypusCostumeAURL,
    [platypusCostumeB.md5ext]: platypusCostumeBURL
};

/**
 * @param {string} md5ext An asset's "<md5>.<ext>" name, as library items list it.
 * @returns {?string} URL of our bundled copy, or null if it's not one of our own assets.
 */
export const getTscLibraryIconURL = md5ext => (
    Object.prototype.hasOwnProperty.call(iconURLs, md5ext) ? iconURLs[md5ext] : null
);

/**
 * @returns {Array<object>} Our library's assets, in the same shape default-project/index.js uses
 * (assetType and dataFormat are names of storage's AssetType and DataFormat).
 */
export const getTscLibraryAssets = () => {
    const encoder = new TextEncoder();
    return [{
        id: platypusCostumeA.assetId,
        assetType: 'ImageVector',
        dataFormat: 'SVG',
        data: encoder.encode(platypusCostumeAText)
    }, {
        id: platypusCostumeB.assetId,
        assetType: 'ImageVector',
        dataFormat: 'SVG',
        data: encoder.encode(platypusCostumeBText)
    }, {
        id: platypusSound.assetId,
        assetType: 'Sound',
        dataFormat: 'WAV',
        data: new Uint8Array(platypusSoundData)
    }];
};
