/* eslint-disable valid-jsdoc */
/**
 * Writes shared code (see code-share.js) the way Scratch blocks read, so
 * people can see what a script does before they add it:
 *
 *   when flag clicked
 *   forever
 *     move (10) steps
 *     if <touching [edge v]?> then
 *       turn right (15) degrees
 *
 * The result is plain data (rows of parts). The page draws it as coloured
 * blocks and only ever shows it as text, because strangers wrote it.
 */

import {clipText} from '../tsc-console/text-utils';
import {topBlocks} from './code-check';

// What every built-in block says. %NAME is a slot or menu of the block.
const LABELS = {
    motion_movesteps: 'move %STEPS steps',
    motion_turnright: 'turn right %DEGREES degrees',
    motion_turnleft: 'turn left %DEGREES degrees',
    motion_pointindirection: 'point in direction %DIRECTION',
    motion_pointtowards: 'point towards %TOWARDS',
    motion_gotoxy: 'go to x: %X y: %Y',
    motion_goto: 'go to %TO',
    motion_glidesecstoxy: 'glide %SECS secs to x: %X y: %Y',
    motion_glideto: 'glide %SECS secs to %TO',
    motion_changexby: 'change x by %DX',
    motion_setx: 'set x to %X',
    motion_changeyby: 'change y by %DY',
    motion_sety: 'set y to %Y',
    motion_ifonedgebounce: 'if on edge, bounce',
    motion_setrotationstyle: 'set rotation style %STYLE',
    motion_xposition: 'x position',
    motion_yposition: 'y position',
    motion_direction: 'direction',
    motion_scroll_right: 'scroll right %DISTANCE',
    motion_scroll_up: 'scroll up %DISTANCE',
    motion_align_scene: 'align scene %ALIGNMENT',
    motion_xscroll: 'x scroll',
    motion_yscroll: 'y scroll',

    looks_sayforsecs: 'say %MESSAGE for %SECS seconds',
    looks_say: 'say %MESSAGE',
    looks_thinkforsecs: 'think %MESSAGE for %SECS seconds',
    looks_think: 'think %MESSAGE',
    looks_show: 'show',
    looks_hide: 'hide',
    looks_hideallsprites: 'hide all sprites',
    looks_changeeffectby: 'change %EFFECT effect by %CHANGE',
    looks_seteffectto: 'set %EFFECT effect to %VALUE',
    looks_cleargraphiceffects: 'clear graphic effects',
    looks_changesizeby: 'change size by %CHANGE',
    looks_setsizeto: 'set size to %SIZE %',
    looks_size: 'size',
    looks_changestretchby: 'change stretch by %CHANGE',
    looks_setstretchto: 'set stretch to %STRETCH %',
    looks_switchcostumeto: 'switch costume to %COSTUME',
    looks_nextcostume: 'next costume',
    looks_switchbackdropto: 'switch backdrop to %BACKDROP',
    looks_switchbackdroptoandwait: 'switch backdrop to %BACKDROP and wait',
    looks_nextbackdrop: 'next backdrop',
    looks_gotofrontback: 'go to %FRONT_BACK layer',
    looks_goforwardbackwardlayers: 'go %FORWARD_BACKWARD %NUM layers',
    looks_backdropnumbername: 'backdrop %NUMBER_NAME',
    looks_costumenumbername: 'costume %NUMBER_NAME',
    looks_go_in_front_of: 'go in front of %TO',
    looks_layer: 'layer',

    sound_play: 'start sound %SOUND_MENU',
    sound_playuntildone: 'play sound %SOUND_MENU until done',
    sound_stopallsounds: 'stop all sounds',
    sound_seteffectto: 'set %EFFECT effect to %VALUE',
    sound_changeeffectby: 'change %EFFECT effect by %VALUE',
    sound_cleareffects: 'clear sound effects',
    sound_changevolumeby: 'change volume by %VOLUME',
    sound_setvolumeto: 'set volume to %VOLUME %',
    sound_volume: 'volume',

    event_whenflagclicked: 'when flag clicked',
    event_whenthisspriteclicked: 'when this sprite clicked',
    event_whenstageclicked: 'when stage clicked',
    event_whentouchingobject: 'when this sprite touches %TOUCHINGOBJECTMENU',
    event_whenbroadcastreceived: 'when I receive %BROADCAST_OPTION',
    event_whenbackdropswitchesto: 'when backdrop switches to %BACKDROP',
    event_whengreaterthan: 'when %WHENGREATERTHANMENU > %VALUE',
    event_whenkeypressed: 'when %KEY_OPTION key pressed',
    event_broadcast: 'broadcast %BROADCAST_INPUT',
    event_broadcastandwait: 'broadcast %BROADCAST_INPUT and wait',

    control_forever: 'forever',
    control_repeat: 'repeat %TIMES',
    control_if: 'if %CONDITION then',
    control_if_else: 'if %CONDITION then',
    control_if_else_if_else: 'if %CONDITION then',
    control_stop: 'stop %STOP_OPTION',
    control_wait: 'wait %DURATION seconds',
    control_wait_until: 'wait until %CONDITION',
    control_wait_until_or_seconds: 'wait until %CONDITION or %DURATION seconds',
    control_repeat_until: 'repeat until %CONDITION',
    control_while: 'while %CONDITION',
    control_for_each: 'for each %VARIABLE in %VALUE',
    control_start_as_clone: 'when I start as a clone',
    control_create_clone_of: 'create clone of %CLONE_OPTION',
    control_create_clone_with: 'create clone of %CLONE_OPTION with costume %COSTUME at x: %X y: %Y',
    control_delete_this_clone: 'delete this clone',
    control_delete_clones_of: 'delete all clones of %CLONE_OPTION',
    control_number_of_clones_of: 'number of clones of %CLONE_OPTION',
    control_get_counter: 'counter',
    control_incr_counter: 'increment counter',
    control_clear_counter: 'clear counter',
    control_all_at_once: 'all at once',

    sensing_touchingobject: 'touching %TOUCHINGOBJECTMENU ?',
    sensing_touchingcolor: 'touching color %COLOR ?',
    sensing_coloristouchingcolor: 'color %COLOR is touching %COLOR2 ?',
    sensing_distanceto: 'distance to %DISTANCETOMENU',
    sensing_askandwait: 'ask %QUESTION and wait',
    sensing_answer: 'answer',
    sensing_keypressed: 'key %KEY_OPTION pressed?',
    sensing_mousedown: 'mouse down?',
    sensing_mousex: 'mouse x',
    sensing_mousey: 'mouse y',
    sensing_setdragmode: 'set drag mode %DRAG_MODE',
    sensing_loudness: 'loudness',
    sensing_loud: 'loud?',
    sensing_timer: 'timer',
    sensing_resettimer: 'reset timer',
    sensing_of: '%PROPERTY of %OBJECT',
    sensing_current: 'current %CURRENTMENU',
    sensing_dayssince2000: 'days since 2000',
    sensing_username: 'username',
    sensing_userid: 'user id',
    sensing_online: 'online?',

    operator_add: '%NUM1 + %NUM2',
    operator_subtract: '%NUM1 - %NUM2',
    operator_multiply: '%NUM1 * %NUM2',
    operator_divide: '%NUM1 / %NUM2',
    operator_random: 'pick random %FROM to %TO',
    operator_gt: '%OPERAND1 > %OPERAND2',
    operator_lt: '%OPERAND1 < %OPERAND2',
    operator_equals: '%OPERAND1 = %OPERAND2',
    operator_and: '%OPERAND1 and %OPERAND2',
    operator_or: '%OPERAND1 or %OPERAND2',
    operator_not: 'not %OPERAND',
    operator_join: 'join %STRING1 %STRING2',
    operator_letter_of: 'letter %LETTER of %STRING',
    operator_length: 'length of %STRING',
    operator_contains: '%STRING1 contains %STRING2 ?',
    operator_mod: '%NUM1 mod %NUM2',
    operator_round: 'round %NUM',
    operator_mathop: '%OPERATOR of %NUM',
    operator_less_or_equal: '%OPERAND1 <= %OPERAND2',
    operator_greater_or_equal: '%OPERAND1 >= %OPERAND2',
    operator_not_equal: '%OPERAND1 != %OPERAND2',
    operator_keep_between: 'keep %NUM between %FROM and %TO',
    operator_power: '%NUM1 to the power of %NUM2',
    operator_replace_text: 'replace %FIND with %REPLACEMENT in %TEXT',
    operator_letters_of: 'letters %FROM to %TO of %STRING',
    operator_if_then_else: 'if %CONDITION then %THEN else %ELSE',

    data_variable: '%VARIABLE',
    data_setvariableto: 'set %VARIABLE to %VALUE',
    data_changevariableby: 'change %VARIABLE by %VALUE',
    data_showvariable: 'show variable %VARIABLE',
    data_hidevariable: 'hide variable %VARIABLE',
    data_listcontents: '%LIST',
    data_addtolist: 'add %ITEM to %LIST',
    data_deleteoflist: 'delete %INDEX of %LIST',
    data_deletealloflist: 'delete all of %LIST',
    data_insertatlist: 'insert %ITEM at %INDEX of %LIST',
    data_replaceitemoflist: 'replace item %INDEX of %LIST with %ITEM',
    data_itemoflist: 'item %INDEX of %LIST',
    data_itemnumoflist: 'item # of %ITEM in %LIST',
    data_lengthoflist: 'length of %LIST',
    data_listcontainsitem: '%LIST contains %ITEM ?',
    data_showlist: 'show list %LIST',
    data_hidelist: 'hide list %LIST',

    procedures_return: 'return %VALUE',

    // The extensions people use most. Others get a name made from their opcode.
    pen_clear: 'erase all',
    pen_stamp: 'stamp',
    pen_penDown: 'pen down',
    pen_penUp: 'pen up',
    pen_setPenColorToColor: 'set pen color to %COLOR',
    pen_changePenColorParamBy: 'change pen %COLOR_PARAM by %VALUE',
    pen_setPenColorParamTo: 'set pen %COLOR_PARAM to %VALUE',
    pen_changePenSizeBy: 'change pen size by %SIZE',
    pen_setPenSizeTo: 'set pen size to %SIZE',
    music_playDrumForBeats: 'play drum %DRUM for %BEATS beats',
    music_restForBeats: 'rest for %BEATS beats',
    music_playNoteForBeats: 'play note %NOTE for %BEATS beats',
    music_setInstrument: 'set instrument to %INSTRUMENT',
    music_setTempo: 'set tempo to %TEMPO',
    music_changeTempo: 'change tempo by %TEMPO',
    music_getTempo: 'tempo',
    text2speech_speakAndWait: 'speak %WORDS',
    text2speech_setVoice: 'set voice to %VOICE',
    text2speech_setLanguage: 'set language to %LANGUAGE',
    translate_getTranslate: 'translate %WORDS to %LANGUAGE',
    translate_getViewerLanguage: 'language',
    videoSensing_whenMotionGreaterThan: 'when video motion > %REFERENCE',
    videoSensing_videoOn: 'video %ATTRIBUTE on %SUBJECT',
    videoSensing_videoToggle: 'turn video %VIDEO_STATE',
    videoSensing_setVideoTransparency: 'set video transparency to %TRANSPARENCY',
    tw_getLastKeyPressed: 'last key pressed',
    tw_getButtonIsDown: '%MOUSE_BUTTON mouse button down?'
};

const CORE_CATEGORIES = {
    motion: 'motion',
    looks: 'looks',
    sound: 'sound',
    event: 'events',
    control: 'control',
    sensing: 'sensing',
    operator: 'operators',
    data: 'variables',
    procedures: 'custom',
    argument: 'custom'
};

// Blocks with other blocks inside, and what they say between two groups of them.
const BRANCHES = {
    control_forever: [],
    control_repeat: [],
    control_repeat_until: [],
    control_while: [],
    control_for_each: [],
    control_all_at_once: [],
    control_if: [],
    control_if_else: ['else'],
    control_if_else_if_else: ['else if %CONDITION2 then', 'else']
};

const BOOLEAN_OPCODES = new Set([
    'operator_and', 'operator_or', 'operator_not', 'operator_gt', 'operator_lt', 'operator_equals',
    'operator_contains', 'sensing_touchingobject', 'sensing_touchingcolor', 'sensing_coloristouchingcolor',
    'sensing_keypressed', 'sensing_mousedown', 'sensing_loud', 'sensing_online', 'data_listcontainsitem',
    'argument_reporter_boolean', 'tw_getButtonIsDown',
    'operator_less_or_equal', 'operator_greater_or_equal', 'operator_not_equal'
]);
const HATS = new Set([
    'control_start_as_clone', 'procedures_definition', 'videoSensing_whenMotionGreaterThan'
]);
const isHat = opcode => HATS.has(opcode) || opcode.startsWith('event_when');

const NUMBER_SLOTS = new Set([
    'math_number', 'math_positive_number', 'math_whole_number', 'math_integer', 'math_angle', 'note'
]);
// Slots that hold a condition, so an empty one is drawn as <> and not as ( ).
const BOOLEAN_SLOTS = {
    control_if: ['CONDITION'],
    control_if_else: ['CONDITION'],
    control_if_else_if_else: ['CONDITION', 'CONDITION2'],
    control_wait_until_or_seconds: ['CONDITION'],
    operator_if_then_else: ['CONDITION'],
    control_wait_until: ['CONDITION'],
    control_repeat_until: ['CONDITION'],
    control_while: ['CONDITION'],
    operator_and: ['OPERAND1', 'OPERAND2'],
    operator_or: ['OPERAND1', 'OPERAND2'],
    operator_not: ['OPERAND']
};

// What menus save, and what they show.
const MENU_WORDS = {
    _mouse_: 'mouse-pointer',
    _edge_: 'edge',
    _random_: 'random',
    _myself_: 'myself',
    _stage_: 'Stage'
};
const SHOUTING_MENUS = {
    EFFECT: {PAN: 'pan left/right'},
    WHENGREATERTHANMENU: {},
    CURRENTMENU: {DAYOFWEEK: 'day of week'}
};

const MAX_VALUE = 200;

const menuText = (name, value) => {
    const text = String(value);
    if (Object.prototype.hasOwnProperty.call(MENU_WORDS, text)) return MENU_WORDS[text];
    if (Object.prototype.hasOwnProperty.call(SHOUTING_MENUS, name)) {
        const special = SHOUTING_MENUS[name];
        return Object.prototype.hasOwnProperty.call(special, text) ? special[text] : text.toLowerCase();
    }
    return text;
};

const categoryOf = block => {
    if (block.fields.LIST) return 'lists';
    const prefix = block.opcode.split('_')[0];
    return Object.prototype.hasOwnProperty.call(CORE_CATEGORIES, prefix) ? CORE_CATEGORIES[prefix] : 'extension';
};

/** "microbit_whenButtonPressed" → "microbit: when button pressed" and its slots. */
const madeUpLabel = block => {
    const split = block.opcode.indexOf('_');
    const words = block.opcode.slice(split + 1)
        .replace(/_/g, ' ')
        .replace(/([a-z\d])([A-Z])/g, '$1 $2')
        .toLowerCase();
    const slots = Object.keys(block.fields).concat(Object.keys(block.inputs))
        .filter(name => !name.startsWith('SUBSTACK'))
        .map(name => ` %${name}`);
    return `${split === -1 ? '' : `${block.opcode.slice(0, split)}: `}${words}${slots.join('')}`;
};

/**
 * Splits the text of a custom block: "jump %n times" → ['jump ', {slot: 0}, ' times'].
 */
const splitProccode = proccode => {
    const parts = [];
    let text = '';
    let slot = 0;
    for (let i = 0; i < proccode.length; i++) {
        const next = proccode[i + 1];
        if (proccode[i] === '\\' && next === '%') {
            text += '%';
            i++;
        } else if (proccode[i] === '%' && (next === 's' || next === 'b' || next === 'n')) {
            if (text) parts.push(text);
            parts.push({slot: slot++, boolean: next === 'b'});
            text = '';
            i++;
        } else {
            text += proccode[i];
        }
    }
    if (text) parts.push(text);
    return parts;
};

/**
 * Everything that writes blocks needs to look them up by number.
 * @param {object} code checked code from code-share.js
 */
const createWriter = code => {
    const blocks = new Map(code.blocks.map(block => [block.id, block]));
    const comments = new Map((code.comments || []).filter(c => c.block).map(c => [c.block, c.text]));

    let partsOf = null;

    const slotPart = (block, name, boolean) => {
        const input = block.inputs[name];
        const inner = input && blocks.get(input[0] === null ? input[1] : input[0]);
        if (!inner) return {type: boolean ? 'boolean' : 'reporter', category: null, parts: []};
        const fields = Object.keys(inner.fields);
        if (inner.shadow && fields.length === 1) {
            const field = fields[0];
            const value = inner.fields[field][0];
            if (NUMBER_SLOTS.has(inner.opcode)) return {type: 'number', text: clipText(value, MAX_VALUE)};
            if (inner.opcode === 'colour_picker') return {type: 'color', text: clipText(value, 20)};
            if (inner.opcode === 'text') return {type: 'text', text: clipText(value, MAX_VALUE)};
            return {type: 'menu', text: clipText(menuText(field, value), MAX_VALUE)};
        }
        return {
            type: BOOLEAN_OPCODES.has(inner.opcode) ? 'boolean' : 'reporter',
            category: categoryOf(inner),
            parts: partsOf(inner)
        };
    };

    const customParts = (mutation, slot) => splitProccode(mutation.proccode).map(part => (
        typeof part === 'string' ? clipText(part, MAX_VALUE) : slot(part)
    ));

    /** Fills in the %NAMEs of a label. */
    const fillLabel = (block, label) => {
        const booleanSlots = Object.prototype.hasOwnProperty.call(BOOLEAN_SLOTS, block.opcode) ?
            BOOLEAN_SLOTS[block.opcode] :
            [];
        // Every second piece is the name of a slot.
        return label.split(/%([A-Za-z][A-Za-z0-9_]*)/)
            .map((piece, i) => {
                if (i % 2 === 0) return piece;
                if (Object.prototype.hasOwnProperty.call(block.fields, piece)) {
                    const text = clipText(menuText(piece, block.fields[piece][0]), MAX_VALUE);
                    // A variable's own block is just its name.
                    return block.opcode === 'data_variable' || block.opcode === 'data_listcontents' ?
                        text :
                        {type: 'menu', text};
                }
                return slotPart(block, piece, booleanSlots.includes(piece));
            })
            .filter(part => part !== '');
    };

    /** What one block says: plain words and slots. */
    partsOf = block => {
        if (block.opcode === 'procedures_definition') {
            const {mutation} = blocks.get(block.inputs.custom_block[0]);
            return ['define ', ...customParts(mutation, part => ({
                type: part.boolean ? 'boolean' : 'reporter',
                category: 'custom',
                parts: [clipText(part.slot in mutation.names ? mutation.names[part.slot] : '', MAX_VALUE)]
            }))];
        }
        if (block.opcode === 'procedures_call') {
            return customParts(block.mutation, part => (
                slotPart(block, block.mutation.ids[part.slot], part.boolean)
            ));
        }
        if (block.opcode.startsWith('argument_reporter')) {
            return [clipText(block.fields.VALUE ? block.fields.VALUE[0] : '', MAX_VALUE)];
        }
        return fillLabel(block, Object.prototype.hasOwnProperty.call(LABELS, block.opcode) ?
            LABELS[block.opcode] :
            madeUpLabel(block));
    };

    /**
     * The rows of one script, from top to bottom.
     *   depth: how far to the right; bars: the colours of the blocks around it
     *   end: the bottom of a block like "forever", which says nothing
     */
    const rowsOf = topId => {
        const rows = [];
        const writeStack = (firstId, bars) => {
            for (let id = firstId; id; id = blocks.get(id).next) {
                const block = blocks.get(id);
                const category = categoryOf(block);
                const row = {
                    bars,
                    depth: bars.length,
                    category,
                    shape: isHat(block.opcode) ? 'hat' : 'stack',
                    parts: partsOf(block)
                };
                if (comments.has(block.id)) row.comment = clipText(comments.get(block.id), 300);
                rows.push(row);
                const inside = bars.concat(category);
                const between = Object.prototype.hasOwnProperty.call(BRANCHES, block.opcode) ?
                    BRANCHES[block.opcode] :
                    null;
                const branches = between ?
                    ['SUBSTACK'].concat(between.map((label, i) => `SUBSTACK${i + 2}`)) :
                    Object.keys(block.inputs).filter(name => name.startsWith('SUBSTACK'))
                        .sort();
                branches.forEach((name, i) => {
                    if (i > 0) {
                        const parts = between ? fillLabel(block, between[i - 1]) : [];
                        rows.push({bars, depth: bars.length, category, shape: 'stack', parts});
                    }
                    const input = block.inputs[name];
                    if (input && input[0] !== null) writeStack(input[0], inside);
                });
                if (branches.length) rows.push({bars, depth: bars.length, category, end: true, parts: []});
            }
        };
        writeStack(topId, []);
        // A lone reporter, like a variable lying on the workspace.
        const top = blocks.get(topId);
        if (rows.length === 1 && !top.next && BOOLEAN_OPCODES.has(top.opcode)) rows[0].shape = 'boolean';
        return rows;
    };

    return {rowsOf};
};

/** One part of a row as text, in the way people write Scratch blocks on forums. */
const partText = part => {
    if (typeof part === 'string') return part;
    if (part.type === 'number') return `(${part.text})`;
    if (part.type === 'text' || part.type === 'color') return `[${part.text}]`;
    if (part.type === 'menu') return `[${part.text} v]`;
    const inner = part.parts.map(partText).join('');
    return part.type === 'boolean' ? `<${inner}>` : `(${inner})`;
};

/** The rows of a script as text: one block per line, blocks inside others moved to the right. */
const rowsToText = rows => rows
    .filter(row => !row.end)
    .map(row => {
        const comment = row.comment ? ` // ${row.comment.replace(/\s+/g, ' ')}` : '';
        return `${'  '.repeat(row.depth)}${row.parts.map(partText).join('')}${comment}`;
    })
    .join('\n');

/** Every script of the shared code as rows. */
const scriptsToRows = code => {
    const {rowsOf} = createWriter(code);
    return topBlocks(code).map(block => ({id: block.id, rows: rowsOf(block.id)}));
};

/** Every script of the shared code as text. */
const codeToText = code => scriptsToRows(code)
    .map(script => rowsToText(script.rows))
    .join('\n\n');

export {
    codeToText,
    rowsToText,
    scriptsToRows
};
