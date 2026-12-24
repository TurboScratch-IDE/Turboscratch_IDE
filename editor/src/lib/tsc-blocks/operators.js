/**
 * @fileoverview
 * The VM side of TurboScratch's own Operators blocks.
 *
 * How the blocks look is in lib/blocks.js and their place in the palette in
 * lib/make-toolbox-xml.js. The opcodes are saved in projects, so never change them. They have
 * to start with "operator_": the .sb3 loader takes any prefix it doesn't know for an extension.
 */

import Cast from 'scratch-vm/src/util/cast.js';
import {addReporter} from './register';

const LESS_OR_EQUAL_OPCODE = 'operator_less_or_equal';
const GREATER_OR_EQUAL_OPCODE = 'operator_greater_or_equal';
const NOT_EQUAL_OPCODE = 'operator_not_equal';
const KEEP_BETWEEN_OPCODE = 'operator_keep_between';
const POWER_OPCODE = 'operator_power';
const REPLACE_TEXT_OPCODE = 'operator_replace_text';
const LETTERS_OF_OPCODE = 'operator_letters_of';
const IF_THEN_ELSE_OPCODE = 'operator_if_then_else';

// These three use the same comparing as "<", "=" and ">", so 10 is more than 9, "Apple" is
// equal to "apple", and "a <= b" is always the same as "a < b or a = b".
const lessOrEqual = args => Cast.compare(args.OPERAND1, args.OPERAND2) <= 0;
const greaterOrEqual = args => Cast.compare(args.OPERAND1, args.OPERAND2) >= 0;
const notEqual = args => Cast.compare(args.OPERAND1, args.OPERAND2) !== 0;

/**
 * "keep ( ) between ( ) and ( )". The two ends work in any order, like in "pick random".
 * @param {object} args the block's inputs
 * @returns {number} the number, or the end it went past
 */
const keepBetween = function (args) {
    const from = Cast.toNumber(args.FROM);
    const to = Cast.toNumber(args.TO);
    return Math.min(Math.max(Cast.toNumber(args.NUM), Math.min(from, to)), Math.max(from, to));
};

const power = args => Math.pow(Cast.toNumber(args.NUM1), Cast.toNumber(args.NUM2));

/**
 * Text in small letters that is exactly as long as before, so positions in it still fit.
 * A few letters get longer (the Turkish İ becomes an i and a separate dot); those stay.
 * @param {string} text any text
 * @returns {string} the text in small letters
 */
const toSmallLetters = function (text) {
    const small = text.toLowerCase();
    if (small.length === text.length) return small;
    return text.replace(/[^]/g, letter => {
        const smallLetter = letter.toLowerCase();
        return smallLetter.length === 1 ? smallLetter : letter;
    });
};

/**
 * "replace [ ] with [ ] in [ ]": every place, and big or small letters don't matter, like in
 * "[apple] contains [a]?" and "=".
 * @param {object} args the block's inputs
 * @returns {string} the new text
 */
const replaceText = function (args) {
    const text = Cast.toString(args.TEXT);
    const find = Cast.toString(args.FIND);
    const replacement = Cast.toString(args.REPLACEMENT);
    // "Nothing" is between all letters. Finding it everywhere would only surprise people.
    if (find === '') return text;

    // Not a regular expression: those have a maximum size, and "." or "$" mean something else.
    const smallText = toSmallLetters(text);
    const smallFind = toSmallLetters(find);
    let result = '';
    let done = 0;
    let found = smallText.indexOf(smallFind);
    while (found !== -1) {
        result += text.substring(done, found) + replacement;
        done = found + find.length;
        found = smallText.indexOf(smallFind, done);
    }
    return result + text.substring(done);
};

/**
 * "letters ( ) to ( ) of [ ]". The first letter is number 1 and both ends are included.
 * Letters that don't exist are left out, like in "letter ( ) of [ ]".
 * @param {object} args the block's inputs
 * @returns {string} the letters
 */
const lettersOf = function (args) {
    const text = Cast.toString(args.STRING);
    const first = Math.max(1, Math.floor(Cast.toNumber(args.FROM)));
    const last = Math.floor(Cast.toNumber(args.TO));
    return first > last ? '' : text.slice(first - 1, last);
};

/**
 * "if < > then [ ] else [ ]": gives one of the two values, just as it is.
 * @param {object} args the block's inputs
 * @returns {*} the value
 */
const ifThenElse = function (args) {
    const value = Cast.toBoolean(args.CONDITION) ? args.THEN : args.ELSE;
    // A damaged project file can be missing the input.
    return typeof value === 'undefined' ? '' : value;
};

/**
 * @param {VirtualMachine} vm the VM to teach the blocks
 */
const installOperatorBlocks = function (vm) {
    addReporter(vm, LESS_OR_EQUAL_OPCODE, lessOrEqual);
    addReporter(vm, GREATER_OR_EQUAL_OPCODE, greaterOrEqual);
    addReporter(vm, NOT_EQUAL_OPCODE, notEqual);
    addReporter(vm, KEEP_BETWEEN_OPCODE, keepBetween);
    addReporter(vm, POWER_OPCODE, power);
    addReporter(vm, REPLACE_TEXT_OPCODE, replaceText);
    addReporter(vm, LETTERS_OF_OPCODE, lettersOf);
    addReporter(vm, IF_THEN_ELSE_OPCODE, ifThenElse);
};

export {
    LESS_OR_EQUAL_OPCODE,
    GREATER_OR_EQUAL_OPCODE,
    NOT_EQUAL_OPCODE,
    KEEP_BETWEEN_OPCODE,
    POWER_OPCODE,
    REPLACE_TEXT_OPCODE,
    LETTERS_OF_OPCODE,
    IF_THEN_ELSE_OPCODE,
    installOperatorBlocks
};
