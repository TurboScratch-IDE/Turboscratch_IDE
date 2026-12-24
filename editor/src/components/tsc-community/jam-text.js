/* eslint-disable valid-jsdoc */
/**
 * Times and words for jams. No React or CSS in here, so the tests in
 * editor/test can load it.
 */

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * "2 days and 5 hours", "1 hour", "20 minutes". Rounded down, so nobody
 * thinks they have more time than they do. (Only from a day on, 5 minutes
 * don't count: a jam of 3 days that was just made has "3 days" left.)
 * The second part is only there when it matters: nobody needs the hours in
 * "12 days".
 */
const durationText = ms => {
    if (!(ms >= MINUTE)) return 'less than a minute';
    if (ms < HOUR) return count(Math.floor(ms / MINUTE), 'minute');
    if (ms < DAY) {
        const hours = Math.floor(ms / HOUR);
        const minutes = Math.floor((ms % HOUR) / MINUTE);
        return count(hours, 'hour') + (hours < 5 && minutes ? ` and ${count(minutes, 'minute')}` : '');
    }
    const allHours = Math.floor((ms + (5 * MINUTE)) / HOUR);
    const days = Math.floor(allHours / 24);
    const hours = allHours % 24;
    return count(days, 'day') + (days < 7 && hours ? ` and ${count(hours, 'hour')}` : '');
};

/**
 * What a jam is doing at the time `now`. The server says so too (jam.state),
 * but that gets old while someone is looking at the page.
 */
const phaseAt = (jam, now) => {
    if (jam.resultsAt) return 'finished';
    if (now < jam.startsAt) return 'coming';
    if (now < jam.endsAt) return 'running';
    return jam.entryCount > 0 ? 'judging' : 'finished';
};

/** One short line about where a jam is: "2 days left", "Starts in 3 hours"... */
const statusText = (jam, now) => {
    switch (phaseAt(jam, now)) {
    case 'coming': return `Starts in ${durationText(jam.startsAt - now)}`;
    case 'running': return `${durationText(jam.endsAt - now)} left`.replace(/^l/, 'L');
    case 'judging': return 'Being judged';
    default: return jam.resultsAt ? 'Results are out' : 'Nobody entered';
    }
};

const PLACES = [
    {name: '1st place', medal: '🥇'},
    {name: '2nd place', medal: '🥈'},
    {name: '3rd place', medal: '🥉'}
];
const placeName = place => (PLACES[place - 1] ? PLACES[place - 1].name : '');
const placeMedal = place => (PLACES[place - 1] ? PLACES[place - 1].medal : '');

const starsText = stars => '★★★★★'.slice(0, stars) + '☆☆☆☆☆'.slice(stars);

const gamesText = n => (n === 0 ? 'no games yet' : count(n, 'game'));

const pad = n => String(n).padStart(2, '0');

/** A time for <input type="datetime-local">, which wants local time as text. */
const toLocalInput = ms => {
    const date = new Date(ms);
    if (isNaN(date.getTime())) return '';
    return `${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
        `T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/**
 * The time in a <input type="datetime-local">, or null if it isn't one.
 * Old browsers show a plain text box, so a space instead of the "T" is fine.
 */
const fromLocalInput = text => {
    const match = /^\s*(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)(?::\d\d(?:\.\d+)?)?\s*$/.exec(String(text));
    if (!match) return null;
    const [year, month, day, hour, minute] = match.slice(1).map(Number);
    const date = new Date(year, month - 1, day, hour, minute);
    // "31 February" would quietly become a day in March.
    if (date.getMonth() !== month - 1 || date.getDate() !== day || hour > 23 || minute > 59) return null;
    return date.getTime();
};

/** `length` after `from`, on a whole minute, because the date box has no seconds. */
const endAfter = (from, length) => Math.ceil((from + length) / MINUTE) * MINUTE;

export {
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
};
