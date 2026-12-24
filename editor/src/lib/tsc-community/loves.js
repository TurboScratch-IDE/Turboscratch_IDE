/* eslint-disable valid-jsdoc */
/**
 * Which posted projects you love, to fill in the hearts in the community
 * dialog. Asked once per sign-in, and kept up to date after that.
 */
import {useEffect, useState} from 'react';
import {api} from './api';

// {nickname, ids: Set} of the signed-in person, or null when not asked yet.
let mine = null;
let loading = null;
// How many loves a project has after you clicked its heart, by project number.
const counts = new Map();
const listeners = new Set();
const changed = () => listeners.forEach(listener => listener());

const load = nickname => {
    if ((mine && mine.nickname === nickname) || loading === nickname) return;
    loading = nickname;
    api.loves().then(({projects}) => {
        if (loading !== nickname) return;
        mine = {nickname, ids: new Set(projects)};
        loading = null;
        changed();
    }, () => {
        // An older server (404), or no connection: hearts stay empty.
        if (loading === nickname) loading = null;
    });
};

/**
 * @param {?{nickname: string}} me the signed-in person
 * @param {{id: number, loves: ?number}} project a posted project
 * @returns {{supported: boolean, loved: boolean, count: number, toggle: function(): Promise<void>}}
 *     `supported` is false on older servers, which don't count loves
 */
const useLove = (me, project) => {
    const [, redraw] = useState(0);
    useEffect(() => {
        const listener = () => redraw(n => n + 1);
        listeners.add(listener);
        if (me) load(me.nickname);
        return () => listeners.delete(listener);
    }, [me && me.nickname]);
    const loved = !!(me && mine && mine.nickname === me.nickname && mine.ids.has(project.id));
    const toggle = async () => {
        const {loves} = loved ? await api.unlove(project.id) : await api.love(project.id);
        counts.set(project.id, loves);
        if (mine) mine.ids[loved ? 'delete' : 'add'](project.id);
        changed();
    };
    return {
        supported: Number.isFinite(project.loves),
        loved,
        count: counts.has(project.id) ? counts.get(project.id) : project.loves,
        toggle
    };
};

export {useLove};
