import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    MINUTE,
    HOUR,
    DAY,
    durationText,
    phaseAt,
    statusText,
    placeName,
    placeMedal,
    starsText,
    gamesText,
    toLocalInput,
    fromLocalInput,
    endAfter
} from '../src/components/tsc-community/jam-text.js';

test('durations read well and don\'t promise too much time', () => {
    for (const [ms, text] of [
        [-5, 'less than a minute'],
        [0, 'less than a minute'],
        [NaN, 'less than a minute'],
        [MINUTE - 1, 'less than a minute'],
        [MINUTE, '1 minute'],
        [(20 * MINUTE) + 59999, '20 minutes'],
        [HOUR - 1, '59 minutes'],
        [HOUR, '1 hour'],
        [HOUR + MINUTE, '1 hour and 1 minute'],
        [(2 * HOUR) - 1, '1 hour and 59 minutes'],
        [(4 * HOUR) + (59 * MINUTE), '4 hours and 59 minutes'],
        [(5 * HOUR) + (59 * MINUTE), '5 hours'],
        [DAY - 1, '23 hours'],
        [DAY, '1 day'],
        [DAY + (50 * MINUTE), '1 day'],
        [DAY + (5 * HOUR), '1 day and 5 hours'],
        [2 * DAY, '2 days'],
        [(3 * DAY) - MINUTE, '3 days'],
        [(3 * DAY) - (6 * MINUTE), '2 days and 23 hours'],
        [(7 * DAY) - HOUR, '6 days and 23 hours'],
        [(12 * DAY) + (7 * HOUR), '12 days']
    ]) {
        assert.equal(durationText(ms), text, String(ms));
    }
});

const NOW = 1800000000000;
const jam = more => ({startsAt: NOW - DAY, endsAt: NOW + DAY, resultsAt: null, entryCount: 2, ...more});

test('a jam changes from coming to running to judging by itself', () => {
    const times = {startsAt: NOW, endsAt: NOW + HOUR};
    assert.equal(phaseAt(jam(times), NOW - 1), 'coming');
    assert.equal(phaseAt(jam(times), NOW), 'running');
    assert.equal(phaseAt(jam(times), NOW + HOUR - 1), 'running');
    assert.equal(phaseAt(jam(times), NOW + HOUR), 'judging');
    assert.equal(phaseAt(jam({...times, entryCount: 0}), NOW + HOUR), 'finished');
    assert.equal(phaseAt(jam({...times, resultsAt: NOW + (2 * HOUR)}), NOW + (3 * HOUR)), 'finished');
});

test('the line about a jam', () => {
    assert.equal(statusText(jam({startsAt: NOW + (3 * HOUR)}), NOW), 'Starts in 3 hours');
    assert.equal(statusText(jam({startsAt: NOW + 5}), NOW), 'Starts in less than a minute');
    assert.equal(statusText(jam({endsAt: NOW + (2 * DAY)}), NOW), '2 days left');
    assert.equal(statusText(jam({endsAt: NOW + 5}), NOW), 'Less than a minute left');
    assert.equal(statusText(jam({endsAt: NOW}), NOW), 'Being judged');
    assert.equal(statusText(jam({endsAt: NOW, entryCount: 0}), NOW), 'Nobody entered');
    assert.equal(statusText(jam({resultsAt: NOW}), NOW), 'Results are out');
});

test('places, stars and games', () => {
    assert.deepEqual([1, 2, 3].map(placeName), ['1st place', '2nd place', '3rd place']);
    assert.deepEqual([1, 2, 3].map(placeMedal), ['🥇', '🥈', '🥉']);
    // A newer server could have more places.
    assert.equal(placeName(4) + placeMedal(4), '');
    assert.deepEqual([1, 3, 5].map(starsText), ['★☆☆☆☆', '★★★☆☆', '★★★★★']);
    assert.deepEqual([0, 1, 2].map(gamesText), ['no games yet', '1 game', '2 games']);
});

test('the date box: there and back', () => {
    const date = new Date(2026, 0, 5, 7, 9).getTime();
    assert.equal(toLocalInput(date), '2026-01-05T07:09');
    assert.equal(fromLocalInput('2026-01-05T07:09'), date);
    assert.equal(fromLocalInput('2026-01-05T07:09:30'), date);
    assert.equal(fromLocalInput(' 2026-01-05 07:09 '), date);
    assert.equal(toLocalInput(NaN), '');
    for (const text of ['', null, undefined, 'tomorrow', '2026-01-05', '2026-02-31T10:00', '2026-13-01T10:00',
        '2026-01-05T24:30', '2026-01-05T10:75']) {
        assert.equal(fromLocalInput(text), null, String(text));
    }
});

test('"1 day" from now is never a little less than a day', () => {
    const end = endAfter(NOW + 1234, DAY);
    assert.ok(end >= NOW + 1234 + DAY);
    assert.ok(end < NOW + 1234 + DAY + MINUTE);
    // Going through the date box doesn't lose anything.
    assert.equal(fromLocalInput(toLocalInput(end)), end);
});
