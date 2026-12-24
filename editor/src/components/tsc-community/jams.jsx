/* eslint-disable react/jsx-no-bind, react/prop-types, no-alert, valid-jsdoc */
/**
 * Game jams: someone sets a theme and prizes, people enter their games, and
 * the owner of the jam plays them and picks the winners.
 *
 * The server decides everything (see collab-server/community/jams.js). This
 * only hides buttons that wouldn't work.
 */
import classNames from 'classnames';
import React, {useEffect, useRef, useState} from 'react';
import {api} from '../../lib/tsc-community/api';
import {ErrorBox, Loading, ReportButton, timeAgo, useAction, useLoad} from './community-ui.jsx';
import {
    HOUR,
    DAY,
    phaseAt,
    statusText,
    placeName,
    placeMedal,
    starsText,
    gamesText,
    durationText,
    toLocalInput,
    fromLocalInput,
    endAfter
} from './jam-text';
import styles from './community-modal.css';
import jamStyles from './jams.css';

// Playing a game closes this dialog, and looking at someone's profile takes
// the place of the jam. This remembers which jam to go back to, so the owner
// doesn't have to search for it again after every game.
let returnToJam = null;

/** Keeps how far this computer's clock is off, next to what the server sent. */
const withClock = data => Object.assign({}, data, {clockOffset: data.now - Date.now()});

/** The server's time, updated often enough for countdowns. */
const useServerTime = clockOffset => {
    const [, setTick] = useState(0);
    useEffect(() => {
        const timer = setInterval(() => setTick(tick => tick + 1), 10000);
        return () => clearInterval(timer);
    }, []);
    return Date.now() + clockOffset;
};

const dateText = ms => new Date(ms).toLocaleString([], {
    weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
});

const STATUS_STYLES = {
    coming: jamStyles.statusComing,
    running: jamStyles.statusRunning,
    judging: jamStyles.statusJudging
};
const Status = ({jam, now}) => (
    <span className={classNames(jamStyles.status, STATUS_STYLES[phaseAt(jam, now)])}>{statusText(jam, now)}</span>
);

/** "🥇 1st place in Space Jam", for on someone's profile. Older servers don't send trophies. */
const Trophies = ({trophies}) => {
    if (!trophies || trophies.length === 0) return null;
    return (
        <div
            className={jamStyles.trophies}
            role="group"
            aria-label="Trophies"
        >
            {trophies.map(({jam, place}) => (
                <span
                    key={jam.id}
                    className={jamStyles.trophy}
                >
                    {`${placeMedal(place)} ${placeName(place)} in ${jam.title}`}
                </span>
            ))}
        </div>
    );
};

// ---- the lists --------------------------------------------------------------

const JamCard = ({jam, me, now, onAuthor, onOpenJam}) => {
    const mine = !!me && jam.owner === me.nickname;
    const phase = phaseAt(jam, now);
    return (
        <li className={styles.card}>
            <div className={styles.cardMain}>
                <button
                    type="button"
                    className={classNames(styles.linkButton, jamStyles.jamTitle)}
                    onClick={() => onOpenJam(jam.id)}
                >
                    {jam.title}
                </button>
                {' '}
                {mine && (
                    <span className={styles.tag}>
                        {phase === 'judging' ? 'your jam: test the games!' : 'your jam'}
                    </span>
                )}
                {jam.entered && <span className={styles.tag}>{'you entered'}</span>}
                <div className={styles.cardMeta}>
                    {'by '}
                    <button
                        type="button"
                        className={styles.linkButton}
                        onClick={() => onAuthor(jam.owner)}
                    >
                        {jam.owner}
                    </button>
                    {` · ${gamesText(jam.entryCount)}`}
                    {jam.winner ? ` · 🥇 ${jam.winner}` : ''}
                </div>
                <div className={styles.cardDescription}>{jam.theme}</div>
                {phase !== 'finished' && (
                    <div className={styles.cardDescription}>{`🥇 ${jam.firstPrize}`}</div>
                )}
            </div>
            <Status
                jam={jam}
                now={now}
            />
        </li>
    );
};

const LISTS = [
    {id: 'running', label: 'Running now'},
    {id: 'coming', label: 'Coming soon'},
    {id: 'judging', label: 'Being judged'},
    {id: 'finished', label: 'Finished'}
];

const JamSection = ({label, list, first, me, now, onAuthor, onOpenJam}) => {
    const [extra, setExtra] = useState({jams: [], more: null});
    const {busy, error, run} = useAction();
    // A jam can move up while someone looks, and then come twice.
    const jams = first.jams.concat(extra.jams.filter(jam => !first.jams.some(other => other.id === jam.id)));
    if (jams.length === 0) return null;
    const more = extra.more === null ? first.more : extra.more;
    return (
        <section>
            <h3 className={styles.label}>{label}</h3>
            <ul className={styles.list}>
                {jams.map(jam => (
                    <JamCard
                        key={jam.id}
                        jam={jam}
                        me={me}
                        now={now}
                        onAuthor={onAuthor}
                        onOpenJam={onOpenJam}
                    />
                ))}
            </ul>
            <ErrorBox error={error} />
            {more && (
                <button
                    type="button"
                    className={styles.secondaryButton}
                    disabled={busy}
                    onClick={() => run(() => api.moreJams(list, first.jams.length + extra.jams.length), next =>
                        setExtra({jams: extra.jams.concat(next.jams), more: next.more}))}
                >
                    {'Load more'}
                </button>
            )}
        </section>
    );
};

const loadJams = () => api.jams().then(withClock, e => {
    if (e.status !== 404) throw e;
    throw new Error('This server doesn\'t have jams yet. It needs an update first. Ask the person who runs it!');
});

const JamList = ({me, onAuthor, onOpenJam, onNewJam}) => {
    const loaded = useLoad(loadJams, [me && me.nickname]);
    const [hiddenWins, setHiddenWins] = useState([]);
    const data = loaded.data;
    const now = useServerTime(data ? data.clockOffset : 0);
    const isEmpty = data && LISTS.every(({id}) => data.lists[id].jams.length === 0);
    const wins = data ? data.wins.filter(win => !hiddenWins.includes(win.jam.id)) : [];
    const hideWin = id => {
        setHiddenWins(hiddenWins.concat(id));
        // If this doesn't arrive, the line just shows again next time.
        api.sawJamWin(id).catch(() => {});
    };
    return (
        <div>
            <div className={jamStyles.top}>
                <h2 className={styles.heading}>{'Jams'}</h2>
                {me && data && (
                    <button
                        type="button"
                        className={styles.primaryButton}
                        onClick={onNewJam}
                    >
                        {'Make a jam'}
                    </button>
                )}
            </div>
            <p className={styles.muted}>
                {'In a jam, everybody makes a game about the same theme. ' +
                    'The owner of the jam plays all the games, and the best ones win a prize.'}
                {me ? '' : ' Sign in to enter a jam or make your own.'}
            </p>
            {wins.map(win => (
                <div
                    key={win.jam.id}
                    className={jamStyles.won}
                >
                    <span className={jamStyles.wonText}>
                        <b>{'🎉 You won! '}</b>
                        {`${placeMedal(win.place)} ${placeName(win.place)} in "${win.jam.title}"`}
                    </span>
                    <button
                        type="button"
                        className={jamStyles.wonButton}
                        onClick={() => onOpenJam(win.jam.id)}
                    >
                        {'See my prize'}
                    </button>
                    <button
                        type="button"
                        className={jamStyles.wonButton}
                        onClick={() => hideWin(win.jam.id)}
                    >
                        {'OK'}
                    </button>
                </div>
            ))}
            <ErrorBox error={loaded.error} />
            {loaded.loading && !data && <Loading />}
            {isEmpty && (
                <div className={styles.empty}>
                    {me ? 'There are no jams yet. Make the first one!' : 'There are no jams yet.'}
                </div>
            )}
            {data && LISTS.map(({id, label}) => (
                <JamSection
                    key={id}
                    label={label}
                    list={id}
                    first={data.lists[id]}
                    me={me}
                    now={now}
                    onAuthor={onAuthor}
                    onOpenJam={onOpenJam}
                />
            ))}
        </div>
    );
};

// ---- making a jam -------------------------------------------------------------

const LENGTHS = [
    {label: '1 hour', ms: HOUR},
    {label: '1 day', ms: DAY},
    {label: '3 days', ms: 3 * DAY},
    {label: '1 week', ms: 7 * DAY},
    {label: '2 weeks', ms: 14 * DAY}
];

const NewJam = ({onCreated, onBack}) => {
    const [title, setTitle] = useState('');
    const [theme, setTheme] = useState('');
    const [rules, setRules] = useState('');
    const [startsLater, setStartsLater] = useState(false);
    const [start, setStart] = useState('');
    const [end, setEnd] = useState(() => toLocalInput(endAfter(Date.now(), 7 * DAY)));
    const [prizes, setPrizes] = useState([1, 2, 3].map(() => ({prize: '', secret: ''})));
    const {busy, error, run} = useAction();

    const startsAt = startsLater ? fromLocalInput(start) : null;
    const endsAt = fromLocalInput(end);
    const from = startsAt || Date.now();
    const setPrize = (index, change) => setPrizes(prizes.map((prize, i) => (
        i === index ? Object.assign({}, prize, change) : prize
    )));

    const create = e => {
        e.preventDefault();
        run(() => api.createJam({
            title,
            theme,
            rules,
            prizes,
            // Not a time: the server explains what's wrong with an empty box.
            startsAt: startsLater ? (startsAt || 0) : null,
            endsAt
        }), ({jam}) => onCreated(jam.id));
    };

    return (
        <form
            className={styles.form}
            onSubmit={create}
        >
            <div>
                <button
                    type="button"
                    className={styles.linkButton}
                    onClick={onBack}
                >
                    {'← All jams'}
                </button>
                <h2 className={styles.heading}>{'Make a jam'}</h2>
            </div>
            <label className={styles.field}>
                <span className={styles.label}>{'Name of the jam'}</span>
                <input
                    className={styles.input}
                    value={title}
                    maxLength={60}
                    placeholder="Space Jam"
                    onChange={e => setTitle(e.target.value)}
                />
            </label>
            <label className={styles.field}>
                <span className={styles.label}>{'What should people make?'}</span>
                <textarea
                    className={classNames(styles.input, jamStyles.smallTextarea)}
                    value={theme}
                    rows={2}
                    maxLength={300}
                    placeholder="A game that happens in space"
                    onChange={e => setTheme(e.target.value)}
                />
            </label>
            <label className={styles.field}>
                <span className={styles.label}>{'Rules (optional)'}</span>
                <textarea
                    className={classNames(styles.input, jamStyles.smallTextarea)}
                    value={rules}
                    rows={2}
                    maxLength={1000}
                    placeholder="Make it yourself. Nothing scary."
                    onChange={e => setRules(e.target.value)}
                />
            </label>

            <label className={jamStyles.check}>
                <input
                    type="checkbox"
                    checked={startsLater}
                    onChange={e => {
                        setStartsLater(e.target.checked);
                        if (e.target.checked && !start) setStart(toLocalInput(endAfter(Date.now(), DAY)));
                    }}
                />
                {'Start later (not right now)'}
            </label>
            {startsLater && (
                <label className={styles.field}>
                    <span className={styles.label}>{'When does it start?'}</span>
                    <input
                        className={styles.input}
                        type="datetime-local"
                        value={start}
                        onChange={e => setStart(e.target.value)}
                    />
                </label>
            )}
            <div className={styles.field}>
                <label
                    className={styles.label}
                    htmlFor="tsc-jam-end"
                >
                    {'When does it end?'}
                </label>
                <div className={styles.row}>
                    {LENGTHS.map(({label, ms}) => (
                        <button
                            key={label}
                            type="button"
                            className={styles.secondaryButton}
                            onClick={() => setEnd(toLocalInput(endAfter(from, ms)))}
                        >
                            {label}
                        </button>
                    ))}
                </div>
                <input
                    id="tsc-jam-end"
                    className={styles.input}
                    type="datetime-local"
                    value={end}
                    onChange={e => setEnd(e.target.value)}
                />
                {endsAt !== null && endsAt > from && (
                    <p className={styles.hint}>{`People get ${durationText(endsAt - from)} to make their game.`}</p>
                )}
            </div>

            <div className={jamStyles.box}>
                <h3 className={jamStyles.boxTitle}>{'Prizes'}</h3>
                <p className={styles.muted}>
                    {'Prizes are for fun: a drawing, a thank-you, playing their next game. '}
                    <b>{'Never money. '}</b>
                    {'Don\'t write private things like your address or phone number, also not in a secret message.'}
                </p>
                {prizes.map((prize, i) => (
                    <div
                        key={i}
                        className={jamStyles.prizeFields}
                    >
                        <label className={styles.field}>
                            <span className={styles.label}>
                                {`${placeMedal(i + 1)} ${placeName(i + 1)}${i === 0 ? '' : ' (optional)'}`}
                            </span>
                            <input
                                className={styles.input}
                                value={prize.prize}
                                maxLength={100}
                                placeholder={i === 0 ? 'I draw your character' : ''}
                                onChange={e => setPrize(i, {prize: e.target.value})}
                            />
                        </label>
                        {(prize.prize.trim() || prize.secret) && (
                            <label className={styles.field}>
                                <span className={styles.hint}>
                                    {`🔒 Secret message (optional). Only the winner of ${placeName(i + 1)} ` +
                                        'sees it, after the results.'}
                                </span>
                                <textarea
                                    className={classNames(styles.input, jamStyles.smallTextarea)}
                                    value={prize.secret}
                                    rows={2}
                                    maxLength={300}
                                    onChange={e => setPrize(i, {secret: e.target.value})}
                                />
                            </label>
                        )}
                    </div>
                ))}
            </div>

            <ErrorBox error={error} />
            <p className={styles.hint}>{'You can\'t change a jam after you make it, so read it one more time.'}</p>
            <div className={styles.row}>
                <button
                    type="submit"
                    className={styles.primaryButton}
                    disabled={busy || !title.trim() || !theme.trim() || !prizes[0].prize.trim()}
                >
                    {busy ? 'One moment…' : 'Make this jam'}
                </button>
            </div>
        </form>
    );
};

// ---- one jam --------------------------------------------------------------------

const Prizes = ({jam, isOwner, myPlace}) => (
    <ul className={styles.list}>
        {jam.prizes.map(prize => (
            <li
                key={prize.place}
                className={jamStyles.prize}
            >
                <span className={jamStyles.medal}>{placeMedal(prize.place)}</span>
                <div className={jamStyles.grow}>
                    <b>{placeName(prize.place)}</b>
                    <div className={jamStyles.text}>{prize.prize}</div>
                    {prize.secret && (
                        <div className={jamStyles.secret}>
                            <b>
                                {isOwner ?
                                    '🔒 Secret message (only you and the winner can see it)' :
                                    '🎁 A secret message for you'}
                            </b>
                            {`\n${prize.secret}`}
                        </div>
                    )}
                    {prize.hasSecret && !prize.secret && myPlace !== prize.place && (
                        <p className={styles.hint}>{'🔒 And a secret message that only the winner gets to see.'}</p>
                    )}
                </div>
            </li>
        ))}
    </ul>
);

/** Choose which of your posted projects is in the jam. */
const EnterBox = ({jam, me, myEntry, onChanged}) => {
    const mine = useLoad(() => api.user(me.nickname), [me.nickname]);
    const [pick, setPick] = useState('');
    const {busy, error, run} = useAction();
    const entered = myEntry && myEntry.project;
    const projects = mine.data ? mine.data.projects.filter(p => !entered || p.id !== entered.id) : [];
    const done = () => {
        setPick('');
        onChanged();
    };
    return (
        <div className={jamStyles.box}>
            <h3 className={jamStyles.boxTitle}>
                {entered ? `Your game in this jam: ${entered.title}` : 'Enter this jam'}
            </h3>
            <p className={styles.muted}>
                {entered ?
                    'You can make it better until the jam ends: use "Post" to save your changes. ' +
                        'You can also choose another game, or take it out.' :
                    'Make your game, use "Post" to share it, and then choose it here.'}
            </p>
            <ErrorBox error={mine.error || error} />
            <div className={styles.row}>
                <select
                    className={styles.input}
                    value={pick}
                    aria-label="Choose one of your projects"
                    onChange={e => setPick(e.target.value)}
                >
                    <option value="">
                        {(() => {
                            if (!mine.data) return 'Loading your projects…';
                            if (projects.length) return 'Choose one of your projects…';
                            return entered ? 'You have no other projects' : 'You have no posted projects yet';
                        })()}
                    </option>
                    {projects.map(p => (
                        <option
                            key={p.id}
                            value={p.id}
                        >
                            {p.title}
                        </option>
                    ))}
                </select>
                <button
                    type="button"
                    className={styles.primaryButton}
                    disabled={busy || !pick}
                    onClick={() => run(() => api.enterJam(jam.id, Number(pick)), done)}
                >
                    {entered ? 'Change' : 'Enter'}
                </button>
                {entered && (
                    <button
                        type="button"
                        className={styles.secondaryButton}
                        disabled={busy}
                        onClick={() => {
                            if (window.confirm('Take your game out of this jam? It stays posted.')) {
                                run(() => api.leaveJam(jam.id), done);
                            }
                        }}
                    >
                        {'Take it out'}
                    </button>
                )}
            </div>
        </div>
    );
};

/**
 * The owner's notes about one game. Everything is saved right away, because
 * playing the next game closes the dialog.
 */
const Review = ({jam, entry, onSaved}) => {
    const [form, setForm] = useState({tested: entry.tested, stars: entry.stars, comment: entry.comment});
    const [status, setStatus] = useState(null);
    const [error, setError] = useState(null);
    // What is written now and what the server has, also for when this goes away.
    const latest = useRef(form);
    const savedComment = useRef(entry.comment);
    const mounted = useRef(true);
    // One at a time, so the last click is also the last one to arrive.
    const queue = useRef(Promise.resolve());

    const save = change => {
        const next = Object.assign({}, latest.current, change);
        latest.current = next;
        if (mounted.current) {
            setForm(next);
            setStatus('Saving…');
            setError(null);
        }
        savedComment.current = next.comment;
        const send = review => api.reviewJamEntry(jam.id, entry.id,
            Object.assign({version: entry.project.updatedAt}, review));
        queue.current = queue.current
            .then(() => send(next).catch(async e => {
                if (e.status !== 409 || !next.tested) throw e;
                // The game was changed after they played it, so it can't count as
                // tested. What they wrote is still kept.
                await send(Object.assign({}, next, {tested: false}));
            }))
            .then(() => {
                if (mounted.current) setStatus('Saved');
            }, e => {
                // Try the comment again next time.
                savedComment.current = null;
                if (!mounted.current) return;
                setStatus(null);
                setError(e.message);
            })
            .then(() => {
                // Also after an error: maybe the game just changed.
                if (mounted.current) onSaved();
            });
    };
    const saveComment = () => {
        if (latest.current.comment !== savedComment.current) save({});
    };
    useEffect(() => () => {
        mounted.current = false;
        saveComment();
    }, []);

    return (
        <div className={jamStyles.review}>
            <div className={jamStyles.reviewRow}>
                <label className={jamStyles.check}>
                    <input
                        type="checkbox"
                        checked={form.tested}
                        onChange={e => save({tested: e.target.checked})}
                    />
                    {'I tested it'}
                </label>
                <span
                    role="group"
                    aria-label="Stars"
                >
                    {[1, 2, 3, 4, 5].map(n => (
                        <button
                            key={n}
                            type="button"
                            className={jamStyles.starButton}
                            aria-label={n === 1 ? '1 star' : `${n} stars`}
                            aria-pressed={form.stars === n}
                            // Stars mean you played it. The same star again takes them away.
                            onClick={() => save(form.stars === n ? {stars: null} : {stars: n, tested: true})}
                        >
                            {form.stars >= n ? '★' : '☆'}
                        </button>
                    ))}
                </span>
                {status && <span className={jamStyles.saved}>{status}</span>}
            </div>
            <textarea
                className={classNames(styles.input, jamStyles.smallTextarea)}
                value={form.comment}
                rows={2}
                maxLength={500}
                aria-label="Comment"
                placeholder="What did you like? (optional, everybody sees it after the results)"
                onChange={e => {
                    latest.current = Object.assign({}, latest.current, {comment: e.target.value});
                    setForm(latest.current);
                    setStatus(null);
                }}
                onBlur={saveComment}
            />
            <ErrorBox error={error} />
        </div>
    );
};

const Entry = ({jam, entry, judging, onAuthor, onPlay, onReviewed}) => (
    <li className={classNames(jamStyles.entry, {[jamStyles.winner]: !!entry.place})}>
        <div className={jamStyles.entryTop}>
            {entry.place && (
                <span
                    className={jamStyles.medal}
                    title={placeName(entry.place)}
                >
                    {placeMedal(entry.place)}
                </span>
            )}
            <div className={styles.cardMain}>
                <div className={styles.cardTitle}>
                    {entry.project ? entry.project.title : 'This project was deleted'}
                </div>
                <div className={styles.cardMeta}>
                    {entry.place ? `${placeName(entry.place)} · ` : ''}
                    {'by '}
                    <button
                        type="button"
                        className={styles.linkButton}
                        onClick={() => onAuthor(entry.author)}
                    >
                        {entry.author}
                    </button>
                </div>
            </div>
            {entry.project && (
                <button
                    type="button"
                    className={styles.secondaryButton}
                    onClick={() => onPlay(entry.project)}
                >
                    {'Play'}
                </button>
            )}
        </div>
        {entry.project && entry.project.description && (
            <div className={styles.cardDescription}>{entry.project.description}</div>
        )}
        {entry.changedLate && (
            <div className={jamStyles.warning}>
                {`⚠️ Changed after the jam ended${judging ? ` (${timeAgo(entry.project.updatedAt)})` : ''}`}
            </div>
        )}
        {entry.changedAfterTest && (
            <div className={jamStyles.warning}>
                {'You tested it before this change. Play it again, and then check "I tested it".'}
            </div>
        )}
        {!judging && entry.stars && (
            <div
                className={jamStyles.stars}
                aria-label={`${entry.stars} of 5 stars`}
            >
                {starsText(entry.stars)}
            </div>
        )}
        {!judging && entry.comment && <div className={jamStyles.comment}>{entry.comment}</div>}
        {judging && entry.project && (
            <Review
                // Starts over when the game changed: "tested" isn't true anymore.
                key={entry.project.updatedAt}
                jam={jam}
                entry={entry}
                onSaved={onReviewed}
            />
        )}
    </li>
);

/** The owner picks who wins, and publishes the results. */
const PublishBox = ({jam, entries, onChanged}) => {
    const [picks, setPicks] = useState(['', '', '']);
    const {busy, error, run} = useAction();
    const tested = entries.filter(entry => entry.tested);
    const untested = entries.filter(entry => entry.project && !entry.tested).length;
    const find = pick => tested.find(entry => String(entry.id) === pick);
    // A picked game can disappear from the list when it changes or is deleted.
    // No gaps: without a 2nd place there is no 3rd place either.
    const winners = [];
    for (const pick of picks) {
        const winner = find(pick);
        if (!winner || winners.includes(winner)) break;
        winners.push(winner);
    }
    const label = entry => (
        `${entry.project.title} by ${entry.author}${entry.stars ? ` ${starsText(entry.stars)}` : ''}`
    );

    const publish = () => {
        const lines = winners.map((entry, i) => `${placeName(i + 1)}: ${entry.project.title} by ${entry.author}`);
        if (untested) {
            lines.push('', untested === 1 ?
                'You didn\'t test 1 game yet!' :
                `You didn't test ${untested} games yet!`);
        }
        if (!window.confirm(`Publish these results?\n\n${lines.join('\n')}\n\n` +
            'Everybody will see the places, stars and comments. You can\'t change them after this.')) return;
        run(() => api.publishJam(jam.id, winners.map(entry => entry.id)), onChanged);
    };

    return (
        <div className={jamStyles.box}>
            <h3 className={jamStyles.boxTitle}>{'Pick the winners'}</h3>
            <p className={styles.muted}>
                {tested.length === 0 ?
                    'Play the games first. The ones you tested will be in these lists.' :
                    'You can choose from the games you tested. '}
                {untested > 0 && tested.length > 0 ? `Not tested yet: ${untested}.` : ''}
            </p>
            {picks.map((pick, i) => (
                <label
                    key={i}
                    className={jamStyles.labelRow}
                >
                    <span className={jamStyles.pickName}>{`${placeMedal(i + 1)} ${placeName(i + 1)}`}</span>
                    <select
                        className={styles.input}
                        value={find(pick) ? pick : ''}
                        disabled={winners.length < i || tested.length <= i}
                        onChange={e => {
                            // Picked for another place already? Then it moves here.
                            const value = e.target.value;
                            setPicks(picks.map((old, j) => {
                                if (i === j) return value;
                                return old === value ? '' : old;
                            }));
                        }}
                    >
                        <option value="">{i === 0 ? 'Choose a game…' : 'Nobody'}</option>
                        {tested.filter(entry => (
                            // Each game can win one place only.
                            !winners.includes(entry) || String(entry.id) === pick
                        )).map(entry => (
                            <option
                                key={entry.id}
                                value={String(entry.id)}
                            >
                                {label(entry)}
                            </option>
                        ))}
                    </select>
                </label>
            ))}
            <ErrorBox error={error} />
            <p className={styles.hint}>{'You can\'t change the results after you publish them.'}</p>
            <div className={styles.footer}>
                <button
                    type="button"
                    className={styles.primaryButton}
                    disabled={busy || winners.length === 0}
                    onClick={publish}
                >
                    {'Publish the results'}
                </button>
            </div>
        </div>
    );
};

const Jam = ({id, me, onAuthor, onOpen, onBack}) => {
    const loaded = useLoad(() => api.jam(id).then(withClock), [id, me && me.nickname]);
    const {busy, error, run} = useAction();
    const data = loaded.data;
    const now = useServerTime(data ? data.clockOffset : 0);
    const phase = data ? phaseAt(data.jam, now) : null;
    const outdated = !!data && phase !== data.jam.state;
    // The jam started or ended while looking at it: get what's possible now.
    useEffect(() => {
        if (outdated) loaded.reload();
    }, [outdated, phase]);

    const myEntry = data && me ? data.entries.find(entry => entry.author === me.nickname) : null;
    const myPlace = (myEntry && myEntry.place) || null;
    // Winners who found out here don't need the "You won!" line anymore.
    useEffect(() => {
        if (myPlace) api.sawJamWin(id).catch(() => {});
    }, [myPlace, id]);

    const back = (
        <button
            type="button"
            className={styles.linkButton}
            onClick={onBack}
        >
            {'← All jams'}
        </button>
    );
    if (!data) {
        return (
            <div>
                {back}
                <ErrorBox error={loaded.error} />
                {loaded.loading && <Loading />}
            </div>
        );
    }

    const {jam, entries} = data;
    const isOwner = !!me && jam.owner === me.nickname;
    const isAdmin = !!me && !!me.isAdmin;
    const judging = isOwner && jam.state === 'judging';
    const leaveTo = action => value => {
        returnToJam = id;
        action(value);
    };
    const author = leaveTo(onAuthor);

    const remove = () => {
        const question = isOwner && !jam.resultsAt ?
            `Cancel "${jam.title}"? The jam and its prizes are deleted. The games stay posted.` :
            `Delete "${jam.title}" for everyone? The results and trophies are deleted too. This can't be undone.`;
        if (window.confirm(question)) run(() => api.deleteJam(id), onBack);
    };

    return (
        <div>
            {back}
            <div className={jamStyles.top}>
                <h2 className={classNames(styles.heading, jamStyles.text)}>{jam.title}</h2>
                <Status
                    jam={jam}
                    now={now}
                />
            </div>
            <p className={styles.muted}>
                {'by '}
                <button
                    type="button"
                    className={styles.linkButton}
                    onClick={() => author(jam.owner)}
                >
                    {jam.owner}
                </button>
                {jam.state === 'coming' ? ` · starts ${dateText(jam.startsAt)}` : ''}
                {` · ${jam.state === 'coming' || jam.state === 'running' ? 'ends' : 'ended'} ${dateText(jam.endsAt)}`}
            </p>
            {myPlace && (
                <div className={jamStyles.won}>
                    <span className={jamStyles.wonText}>
                        <b>{`🎉 You won ${placeName(myPlace)}! `}</b>
                        {'Well done!'}
                    </span>
                </div>
            )}
            <ErrorBox error={loaded.error || error} />

            <h3 className={styles.label}>{'What to make'}</h3>
            <p className={classNames(jamStyles.text, jamStyles.theme)}>{jam.theme}</p>
            {jam.rules && (
                <React.Fragment>
                    <h3 className={styles.label}>{'Rules'}</h3>
                    <p className={jamStyles.text}>{jam.rules}</p>
                </React.Fragment>
            )}
            <h3 className={styles.label}>{'Prizes'}</h3>
            <Prizes
                jam={jam}
                isOwner={isOwner}
                myPlace={myPlace}
            />

            {jam.state === 'running' && !me && (
                <div className={styles.empty}>{'Sign in to enter this jam.'}</div>
            )}
            {jam.state === 'running' && me && !isOwner && (
                <EnterBox
                    jam={jam}
                    me={me}
                    myEntry={myEntry}
                    onChanged={() => loaded.reload()}
                />
            )}
            {isOwner && jam.state === 'running' && (
                <div className={styles.empty}>
                    {'This is your jam. When it ends, you can test the games here and pick the winners.'}
                </div>
            )}
            {judging && (
                <div className={styles.success}>
                    {'The jam is over. Now it\'s your turn! Play every game, give it stars, and then pick the ' +
                        'winners below. Nobody sees your stars and comments until you publish the results.'}
                </div>
            )}
            {!judging && jam.state === 'judging' && (
                <div className={styles.empty}>
                    {`${jam.owner} is testing the games now. The results will be here soon.`}
                </div>
            )}

            <h3 className={styles.label}>{`Games (${entries.length})`}</h3>
            {entries.length === 0 && (
                <div className={styles.empty}>
                    {jam.state === 'finished' ? 'Nobody entered this jam.' : 'No games yet.'}
                </div>
            )}
            <ul className={styles.list}>
                {entries.map(entry => (
                    <Entry
                        key={entry.id}
                        jam={jam}
                        entry={entry}
                        judging={judging}
                        onAuthor={author}
                        onPlay={leaveTo(onOpen)}
                        onReviewed={() => loaded.reload()}
                    />
                ))}
            </ul>
            {judging && (
                <PublishBox
                    jam={jam}
                    entries={entries}
                    onChanged={() => loaded.reload()}
                />
            )}

            <div className={jamStyles.actions}>
                {!isOwner && (
                    <ReportButton
                        kind="jam"
                        target={jam.id}
                        me={me}
                    />
                )}
                {isOwner && jam.state === 'running' && (
                    <button
                        type="button"
                        className={styles.secondaryButton}
                        disabled={busy}
                        onClick={() => {
                            if (window.confirm('End the jam now? Nobody can enter or change their game after this.')) {
                                run(() => api.endJam(id), loaded.reload);
                            }
                        }}
                    >
                        {'End the jam now'}
                    </button>
                )}
                {((isOwner && !jam.resultsAt) || isAdmin) && (
                    <button
                        type="button"
                        className={styles.dangerButton}
                        disabled={busy}
                        onClick={remove}
                    >
                        {isOwner && !jam.resultsAt ? 'Cancel this jam' : 'Delete this jam'}
                    </button>
                )}
            </div>
        </div>
    );
};

// ---- the page -------------------------------------------------------------------

const Jams = ({firstJam, me, onAuthor, onOpen}) => {
    // `firstJam`: the jam to start with (from a report).
    const [jamId, setJamId] = useState(firstJam || returnToJam);
    const [creating, setCreating] = useState(false);
    useEffect(() => {
        returnToJam = null;
    }, []);

    if (jamId) {
        return (
            <Jam
                key={jamId}
                id={jamId}
                me={me}
                onAuthor={onAuthor}
                onOpen={onOpen}
                onBack={() => {
                    // Also when "Play" was clicked, but not confirmed.
                    returnToJam = null;
                    setJamId(null);
                }}
            />
        );
    }
    if (creating && me) {
        return (
            <NewJam
                onCreated={id => {
                    setCreating(false);
                    setJamId(id);
                }}
                onBack={() => setCreating(false)}
            />
        );
    }
    return (
        <JamList
            me={me}
            onAuthor={onAuthor}
            onOpenJam={setJamId}
            onNewJam={() => setCreating(true)}
        />
    );
};

export {Trophies};
export default Jams;
