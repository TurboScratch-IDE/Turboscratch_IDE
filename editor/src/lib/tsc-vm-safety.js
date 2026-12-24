/* eslint-disable valid-jsdoc */
/**
 * One broken script must not stop all the others.
 *
 * When a block crashes inside the VM (for example because a project file is
 * missing part of it), the error goes through the VM's main loop. The broken
 * script stays in the list, crashes again the next frame before the scripts
 * after it get a turn, and so the whole project stands still until it's
 * reloaded. In a collaboration room that happens to everybody.
 *
 * This stops only the script that crashed, and writes the error to the console.
 */

import compilerExecute from 'scratch-vm/src/compiler/jsexecute.js';
import log from './log';

// A hat like "when timer > 10" can crash 30 times a second. Once is enough to know.
const MAX_REPORTS = 100;
const reported = new Set();
const report = (error, what) => {
    const key = `${what} ${error && error.message}`;
    if (reported.has(key) || reported.size >= MAX_REPORTS) return;
    reported.add(key);
    log.error(`Stopped a script because it crashed (${what})`, error);
};

// The compiler remembers which script is running. To check a hat block it puts
// that aside for a moment, and a crash in between would leave the wrong one
// there. So count how many are put aside.
let putAside = 0;
const {saveGlobalState, restoreGlobalState} = compilerExecute;
compilerExecute.saveGlobalState = () => {
    putAside++;
    saveGlobalState();
};
compilerExecute.restoreGlobalState = () => {
    putAside--;
    restoreGlobalState();
};
const getRunningThread = compilerExecute.scopedEval('() => globalState.thread');

const protectedVMs = new WeakSet();

/**
 * @param {VirtualMachine} vm the VM to protect. Safe to call more than once.
 */
const installVMSafety = vm => {
    if (protectedVMs.has(vm)) return;
    protectedVMs.add(vm);
    const {runtime} = vm;
    const {sequencer} = runtime;

    // Only errors in the VM's own loop are caught. The debugger addon calls
    // stepThread() itself and uses an error to stop after a single block.
    let inLoop = false;
    const stepThreads = sequencer.stepThreads;
    sequencer.stepThreads = function () {
        inLoop = true;
        try {
            return stepThreads.call(this);
        } finally {
            inLoop = false;
        }
    };

    const stepThread = sequencer.stepThread;
    sequencer.stepThread = function (thread) {
        try {
            stepThread.call(this, thread);
        } catch (e) {
            if (!inLoop) throw e;
            report(e, `script ${thread.topBlock}`);
            this.retireThread(thread);
        }
    };

    // Starting scripts looks at the menu of every hat ("when [space] key
    // pressed"). Skip a hat that has none, so the others still start.
    const allScriptsByOpcodeDo = runtime.allScriptsByOpcodeDo;
    runtime.allScriptsByOpcodeDo = function (opcode, callback, optTarget) {
        return allScriptsByOpcodeDo.call(this, opcode, (script, target) => {
            try {
                callback(script, target);
            } catch (e) {
                report(e, `${opcode} ${script && script.blockId}`);
            }
        }, optTarget);
    };

    // Some hats ("when timer > 10") also run when they're started, which
    // happens in every frame before all other scripts.
    const startHats = runtime.startHats;
    runtime.startHats = function (opcode, optMatchFields, optTarget) {
        const before = putAside;
        try {
            return startHats.call(this, opcode, optMatchFields, optTarget);
        } catch (e) {
            report(e, opcode);
            if (putAside > before) {
                const crashed = getRunningThread();
                if (crashed) sequencer.retireThread(crashed);
                for (let left = putAside - before; left > 0; left--) compilerExecute.restoreGlobalState();
            }
            // The scripts that did start are in the VM's list and will run.
            return [];
        }
    };
};

export default installVMSafety;
