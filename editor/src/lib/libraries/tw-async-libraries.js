import {tscCostumes, tscSounds, tscSprites} from './tsc-library';

// TurboScratch IDE: ownItems are our own library items (tsc-library.js). They go in front of
// Scratch's list so they are the first thing people see in the library.
const asyncLibrary = (callback, ownItems = []) => {
    let data = null;
    return () => {
        if (data) return data;
        return callback()
            .then(mod => (data = ownItems.concat(mod.default)));
    };
};

export const getBackdropLibrary = asyncLibrary(
    () => import(/* webpackChunkName: "library-backdrops" */ './backdrops.json')
);
export const getCostumeLibrary = asyncLibrary(
    () => import(/* webpackChunkName: "library-costumes" */ './costumes.json'),
    tscCostumes
);
export const getSoundLibrary = asyncLibrary(
    () => import(/* webpackChunkName: "library-sounds" */ './sounds.json'),
    tscSounds
);
export const getSpriteLibrary = asyncLibrary(
    () => import(/* webpackChunkName: "library-sprites" */ './sprites.json'),
    tscSprites
);
