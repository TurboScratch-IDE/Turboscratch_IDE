/* eslint-disable react/jsx-no-bind, react/prop-types, no-alert, valid-jsdoc */
/**
 * The code library: scripts and sprites people share, and everyone can add to
 * their own project. How code becomes data and back is in code-share.js.
 *
 * Everything shown here was written by strangers, so it's only ever put on the
 * page as text (React does that), never as HTML.
 */
import classNames from 'classnames';
import React, {useEffect, useMemo, useRef, useState} from 'react';
import {api} from '../../lib/tsc-community/api';
import {scriptsToRows} from '../../lib/tsc-community/code-preview';
import {
    CATEGORIES,
    addCode,
    checkCode,
    extensionNames,
    findMissing,
    findSameNames,
    listScripts,
    packScripts,
    packSprite
} from '../../lib/tsc-community/code-share';
import {ErrorBox, Loading, ReportButton, timeAgo, useAction, useLoad} from './community-ui.jsx';
import styles from './community-modal.css';
import code from './code-library.css';
import social from './social.css';

const OLD_SERVER = 'This TurboScratch server is too old for the code library. It needs an update first.';
const SEARCH_DELAY_MS = 300;
// Enough to see what code does, without making the page slow.
const MAX_ROWS = 200;
const ROWS_IN_LIST = 5;

const NO_FILTERS = {search: '', category: '', kind: '', sort: 'new', mine: false};
// Kept here, so coming back from someone's profile still shows the same list.
// Only for the same person: the next one to sign in starts with everything.
let last = {nickname: null, filters: NO_FILTERS};

const categoryName = id => (CATEGORIES.find(category => category.id === id) || {name: 'Other'}).name;
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

// ---- drawing blocks ------------------------------------------------------------

const Part = ({part}) => {
    if (typeof part === 'string') return <span>{part}</span>;
    if (part.type === 'reporter' || part.type === 'boolean') {
        return (
            <span
                className={classNames(
                    part.type === 'boolean' ? code.boolean : code.reporter,
                    part.category ? code[part.category] : code.emptySlot
                )}
            >
                {part.parts.map((inner, i) => (
                    <Part
                        key={i}
                        part={inner}
                    />
                ))}
            </span>
        );
    }
    if (part.type === 'color') {
        // Only a real colour goes into the style.
        const color = /^#[0-9a-f]{6}$/i.test(part.text) ? part.text : '#ffffff';
        return (
            <span
                className={code.slot}
                style={{background: color}}
                title={part.text}
            />
        );
    }
    return (
        <span className={classNames(code.slot, {[code.text]: part.type === 'text', [code.menu]: part.type === 'menu'})}>
            {part.type === 'menu' ? `${part.text} ▾` : part.text}
        </span>
    );
};

const Script = ({rows}) => (
    <div className={code.script}>
        {rows.map((row, i) => (
            <div
                key={i}
                className={classNames(code.line, {[code.end]: row.end})}
            >
                {row.bars.map((category, j) => (
                    <span
                        key={j}
                        className={classNames(code.bar, code[category])}
                    />
                ))}
                {row.end ? (
                    <span className={classNames(code.endBlock, code[row.category])} />
                ) : (
                    <span className={classNames(code.block, code[row.category], {[code.hat]: row.shape === 'hat'})}>
                        {row.parts.map((part, j) => (
                            <Part
                                key={j}
                                part={part}
                            />
                        ))}
                    </span>
                )}
                {row.comment && <span className={code.comment}>{row.comment}</span>}
            </div>
        ))}
    </div>
);

const variableText = variable => {
    if (variable.type === 'list') return `${variable.name} (${plural(variable.value.length, 'thing', 'things')})`;
    if (variable.type === 'message') return variable.name;
    const value = String(variable.value);
    return `${variable.name} (${value.length > 30 ? `${value.slice(0, 30)}…` : value})`;
};

const IMAGE_TYPES = {
    svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', bmp: 'image/bmp', gif: 'image/gif'
};

/** What's in shared code: its scripts as blocks, and what comes with them. */
const CodePreview = ({shared}) => {
    const {scripts, hidden} = useMemo(() => {
        const shown = [];
        let room = MAX_ROWS;
        let left = 0;
        for (const script of scriptsToRows(shared)) {
            if (room > 0) shown.push({id: script.id, rows: script.rows.slice(0, room)});
            left += Math.max(0, script.rows.length - Math.max(0, room));
            room -= script.rows.length;
        }
        return {scripts: shown, hidden: left};
    }, [shared]);
    const ofType = type => shared.variables.filter(variable => variable.type === type)
        .map(variableText)
        .join(', ');
    const {sprite} = shared;
    const facts = [
        ['Costumes', sprite && sprite.costumes.map(costume => costume.name).join(', ')],
        ['Sounds', sprite && sprite.sounds.map(sound => sound.name).join(', ')],
        ['Variables', ofType('variable')],
        ['Lists', ofType('list')],
        ['Messages', ofType('message')],
        ['Extensions', extensionNames(shared).join(', ')]
    ].filter(([, text]) => text);
    const picture = sprite && shared.assets[sprite.costumes[sprite.costume].asset];
    return (
        <div>
            {picture && (
                // An SVG can't run anything or load anything when it's in an <img>.
                <img
                    alt={sprite.name}
                    className={code.picture}
                    draggable={false}
                    src={`data:${IMAGE_TYPES[picture.format]};base64,${picture.data}`}
                />
            )}
            {facts.length > 0 && (
                <ul className={code.facts}>
                    {facts.map(([name, text]) => (
                        <li key={name}>
                            <strong>{`${name}: `}</strong>
                            {text}
                        </li>
                    ))}
                </ul>
            )}
            {scripts.length > 0 ? (
                <div
                    className={code.code}
                    // So the blocks can be scrolled with the keyboard too.
                    tabIndex={0}
                >
                    {scripts.map(script => (
                        <Script
                            key={script.id}
                            rows={script.rows}
                        />
                    ))}
                    {hidden > 0 && <p className={styles.hint}>{`… and ${plural(hidden, 'more row', 'more rows')}`}</p>}
                </div>
            ) : <p className={styles.hint}>{'This sprite has no scripts.'}</p>}
        </div>
    );
};

// ---- one item ------------------------------------------------------------------

const TYPE_WORDS = {variable: 'variable', list: 'list', message: 'message'};

/** "Your project already has a score": use that one, or make a new one? */
const SameNames = ({names, busy, onAnswer, onCancel}) => (
    <div
        className={code.question}
        role="group"
        aria-label="Same names"
    >
        {'Your project already has '}
        <strong>{names.map(({name, type}) => `the ${TYPE_WORDS[type]} "${name}"`).join(', ')}</strong>
        {'. Should this code use yours, or get its own with a new name?'}
        <div className={code.questionButtons}>
            <button
                type="button"
                className={styles.secondaryButton}
                disabled={busy}
                onClick={() => onAnswer(false)}
            >
                {'Use mine'}
            </button>
            <button
                type="button"
                className={styles.secondaryButton}
                disabled={busy}
                onClick={() => onAnswer(true)}
            >
                {'Make new ones'}
            </button>
            <button
                type="button"
                className={styles.linkButton}
                onClick={onCancel}
            >
                {'Cancel'}
            </button>
        </div>
    </div>
);

const CodeCard = ({item, me, vm, onAuthor, onEdit, onChanged}) => {
    // The code itself is only downloaded when someone wants to see or use it.
    const [shared, setShared] = useState(null);
    const [open, setOpen] = useState(false);
    const [sameNames, setSameNames] = useState(null);
    const [done, setDone] = useState(null);
    const [uses, setUses] = useState(item.uses);
    const {busy, error, run} = useAction();
    const mounted = useRef(true);
    useEffect(() => () => {
        mounted.current = false;
    }, []);

    const isMine = !!me && me.nickname === item.author;
    const isSprite = item.kind === 'sprite';
    const target = vm.editingTarget;
    const missing = open && shared ? findMissing(vm, target, shared) : [];

    const getCode = async () => {
        if (shared) return shared;
        const data = await api.codeData(item.id);
        const clean = checkCode(data.code);
        if (mounted.current) setShared(clean);
        return clean;
    };

    const look = () => {
        if (open) {
            setOpen(false);
            return;
        }
        run(getCode, () => setOpen(true));
    };

    /** separate: the answer to the question about same names, if it was asked. */
    const add = separate => run(async () => {
        const clean = await getCode();
        // Closed while it downloaded: nothing should appear by surprise.
        if (!mounted.current) return null;
        if (typeof separate === 'undefined') {
            const names = findSameNames(vm, vm.editingTarget, clean);
            if (names.length) {
                setSameNames(names);
                return null;
            }
        }
        const result = await addCode(vm, clean, {separate: !!separate});
        if (result.added > 0 || isSprite) {
            // Only for the "used by" number, so it doesn't matter if it fails.
            api.codeUsed(item.id).then(answer => mounted.current && setUses(answer.uses), () => {});
        }
        return result;
    }, result => {
        if (!result) return;
        setSameNames(null);
        if (isSprite) setDone(`Added! The new sprite is called "${result.name}".`);
        else if (result.added === 0) setDone(`${result.name} already has this block.`);
        else setDone(`Added to ${result.name}! Close this window to see it.`);
    });

    const remove = () => {
        if (!window.confirm(`Delete "${item.title}" from the code library? This can't be undone.`)) return;
        run(() => api.deleteCode(item.id), onChanged);
    };

    return (
        <li className={classNames(styles.card, code.item)}>
            <div className={code.itemMain}>
                <div className={code.itemText}>
                    <div
                        className={styles.cardTitle}
                        title={item.title}
                    >
                        {item.title}
                    </div>
                    <div className={styles.cardMeta}>
                        {'by '}
                        <button
                            type="button"
                            className={styles.linkButton}
                            onClick={() => onAuthor(item.author)}
                        >
                            {item.author}
                        </button>
                        {` · ${isSprite ? 'Sprite' : 'Script'} · ${categoryName(item.category)}`}
                        {` · ${plural(item.blockCount, 'block', 'blocks')}`}
                        {` · used ${plural(uses, 'time', 'times')} · ${timeAgo(item.createdAt)}`}
                    </div>
                    {item.description && !open && <div className={styles.cardDescription}>{item.description}</div>}
                </div>
                <div className={classNames(styles.cardActions, code.itemActions)}>
                    <button
                        type="button"
                        className={styles.secondaryButton}
                        aria-expanded={open}
                        disabled={busy}
                        onClick={look}
                    >
                        {open ? 'Close' : 'Look inside'}
                    </button>
                    <button
                        type="button"
                        className={styles.primaryButton}
                        disabled={busy || (!isSprite && !target)}
                        onClick={() => {
                            setDone(null);
                            add();
                        }}
                    >
                        {isSprite || !target ? 'Add to project' : `Add to ${target.getName().slice(0, 20)}`}
                    </button>
                    {isMine && (
                        <button
                            type="button"
                            className={styles.secondaryButton}
                            disabled={busy}
                            onClick={() => onEdit(item)}
                        >
                            {'Edit'}
                        </button>
                    )}
                    {(isMine || (me && me.isAdmin)) && (
                        <button
                            type="button"
                            className={styles.dangerButton}
                            disabled={busy}
                            onClick={remove}
                        >
                            {'Delete'}
                        </button>
                    )}
                    {!isMine && (
                        <ReportButton
                            kind="code"
                            target={item.id}
                            me={me}
                        />
                    )}
                </div>
            </div>
            <ErrorBox error={error} />
            {done && (
                <div
                    className={styles.success}
                    role="status"
                >
                    {done}
                </div>
            )}
            {sameNames && (
                <SameNames
                    names={sameNames}
                    busy={busy}
                    onAnswer={add}
                    onCancel={() => setSameNames(null)}
                />
            )}
            {open && shared && (
                <div>
                    {item.description && <div className={code.wholeDescription}>{item.description}</div>}
                    {missing.length > 0 && (
                        <p className={styles.hint}>
                            {`This code expects ${missing.join(', ')}. Your project doesn't have that yet.`}
                        </p>
                    )}
                    <CodePreview shared={shared} />
                </div>
            )}
        </li>
    );
};

// ---- sharing -------------------------------------------------------------------

/** One script in the list of scripts to share: a checkbox with its first blocks. */
const ScriptChoice = ({script, chosen, onToggle}) => {
    if (script.problem) {
        return (
            <li className={classNames(code.scriptChoice, code.scriptProblem)}>
                <span>{script.problem}</span>
            </li>
        );
    }
    const more = script.rows.filter(row => !row.end).length - ROWS_IN_LIST;
    return (
        <li>
            <label className={classNames(code.scriptChoice, {[code.scriptChosen]: chosen})}>
                <input
                    type="checkbox"
                    checked={chosen}
                    onChange={onToggle}
                />
                <div className={code.script}>
                    <Script rows={script.rows.slice(0, more > 0 ? ROWS_IN_LIST : script.rows.length)} />
                    {more > 0 && (
                        <span className={styles.hint}>{`… ${plural(more, 'more row', 'more rows')}`}</span>
                    )}
                </div>
            </label>
        </li>
    );
};

/**
 * Picks code of the open project: a sprite, and then all of it or some scripts.
 * choice: {targetId, whole, scripts: [ids]}
 */
const CodePicker = ({vm, choice, onChange}) => {
    const targets = vm.runtime.targets.filter(target => target.isOriginal);
    const target = targets.find(({id}) => id === choice.targetId) || targets[0];
    const scripts = useMemo(() => listScripts(vm, target), [target]);
    const whole = choice.whole && !target.isStage;
    const toggle = id => onChange(Object.assign({}, choice, {
        scripts: choice.scripts.includes(id) ?
            choice.scripts.filter(other => other !== id) :
            // In the order of the list, whatever order they're clicked in.
            scripts.map(script => script.id).filter(other => other === id || choice.scripts.includes(other))
    }));
    return (
        <React.Fragment>
            <label className={styles.field}>
                <span className={styles.label}>{'Sprite'}</span>
                <select
                    className={styles.input}
                    value={target.id}
                    onChange={e => onChange({targetId: e.target.value, whole: choice.whole, scripts: []})}
                >
                    {targets.map(({id, isStage, sprite}) => (
                        <option
                            key={id}
                            value={id}
                        >
                            {isStage ? 'Stage' : sprite.name}
                        </option>
                    ))}
                </select>
            </label>
            {!target.isStage && (
                <div
                    className={code.choices}
                    role="radiogroup"
                    aria-label="What to share"
                >
                    <label className={code.choice}>
                        <input
                            type="radio"
                            name="tsc-share-what"
                            checked={!whole}
                            onChange={() => onChange(Object.assign({}, choice, {whole: false}))}
                        />
                        {'Some scripts'}
                    </label>
                    <label className={code.choice}>
                        <input
                            type="radio"
                            name="tsc-share-what"
                            checked={whole}
                            onChange={() => onChange(Object.assign({}, choice, {whole: true}))}
                        />
                        {'The whole sprite, with costumes and sounds'}
                    </label>
                </div>
            )}
            {!whole && scripts.length === 0 && (
                <div className={styles.empty}>{'There are no scripts here yet. Pick another sprite.'}</div>
            )}
            {!whole && scripts.length > 0 && (
                <div className={styles.field}>
                    <span className={styles.label}>{'Pick one or more scripts'}</span>
                    <ul className={code.scriptList}>
                        {scripts.map(script => (
                            <ScriptChoice
                                key={script.id}
                                script={script}
                                chosen={choice.scripts.includes(script.id)}
                                onToggle={() => toggle(script.id)}
                            />
                        ))}
                    </ul>
                    <p className={styles.hint}>
                        {'The variables, lists, messages and "My Blocks" they use are shared too.'}
                    </p>
                </div>
            )}
        </React.Fragment>
    );
};

const packChoice = (vm, choice) => {
    const target = vm.runtime.getTargetById(choice.targetId);
    if (!target) throw new Error('That sprite isn\'t there anymore. Pick another one.');
    return choice.whole && !target.isStage ?
        packSprite(vm, target) :
        packScripts(vm, target, choice.scripts);
};

/** Shares new code, or changes something you shared (item). */
const ShareForm = ({vm, item, onDone, onCancel}) => {
    const [title, setTitle] = useState(item ? item.title : '');
    const [description, setDescription] = useState(item ? item.description : '');
    const [category, setCategory] = useState(item ? item.category : '');
    const [newCode, setNewCode] = useState(!item);
    const [choice, setChoice] = useState(() => ({
        targetId: (vm.editingTarget || vm.runtime.getTargetForStage()).id,
        whole: false,
        scripts: []
    }));
    const {busy, error, run} = useAction();
    const target = vm.runtime.getTargetById(choice.targetId);
    const picked = !!target && ((choice.whole && !target.isStage) || choice.scripts.length > 0);
    const ready = title.trim() && category && (picked || !newCode);

    const submit = e => {
        e.preventDefault();
        if (!ready || busy) return;
        run(() => {
            const changes = {title: title.trim(), description, category};
            if (newCode) changes.code = packChoice(vm, choice);
            return item ? api.updateCode(item.id, changes) : api.shareCode(changes);
        // A moment later, because this form is gone after onDone().
        }, () => setTimeout(() => onDone(item ? 'Saved!' : 'Shared! Now everyone can use it.')));
    };

    return (
        <form
            className={styles.form}
            onSubmit={submit}
        >
            <h2 className={styles.heading}>{item ? `Change "${item.title}"` : 'Share your code'}</h2>
            <p className={styles.muted}>
                {'Everyone on this server can see and use what you share. '}
                {'Don\'t share private things, like your real name.'}
            </p>
            {item && (
                <label className={code.choice}>
                    <input
                        type="checkbox"
                        checked={newCode}
                        onChange={e => setNewCode(e.target.checked)}
                    />
                    {'Also replace the code'}
                </label>
            )}
            {newCode && (
                <CodePicker
                    vm={vm}
                    choice={choice}
                    onChange={setChoice}
                />
            )}
            <label className={styles.field}>
                <span className={styles.label}>{'Title'}</span>
                <input
                    className={styles.input}
                    value={title}
                    maxLength={100}
                    placeholder="Smooth jumping"
                    onChange={e => setTitle(e.target.value)}
                />
            </label>
            <label className={styles.field}>
                <span className={styles.label}>{'Description (optional)'}</span>
                <textarea
                    className={classNames(styles.input, styles.textarea)}
                    value={description}
                    maxLength={2000}
                    placeholder="What does it do? How do you use it?"
                    onChange={e => setDescription(e.target.value)}
                />
            </label>
            <label className={styles.field}>
                <span className={styles.label}>{'Category'}</span>
                <select
                    className={styles.input}
                    value={category}
                    onChange={e => setCategory(e.target.value)}
                >
                    <option
                        value=""
                        disabled
                    >
                        {'Pick one'}
                    </option>
                    {CATEGORIES.map(({id, name}) => (
                        <option
                            key={id}
                            value={id}
                        >
                            {name}
                        </option>
                    ))}
                </select>
            </label>
            <ErrorBox error={error} />
            <div className={styles.row}>
                <button
                    type="submit"
                    className={styles.primaryButton}
                    disabled={busy || !ready}
                >
                    {busy ? 'One moment…' : (item ? 'Save' : 'Share')}
                </button>
                <button
                    type="button"
                    className={styles.secondaryButton}
                    onClick={onCancel}
                >
                    {'Cancel'}
                </button>
            </div>
        </form>
    );
};

// ---- the list ------------------------------------------------------------------

const CodeList = ({me, vm, filters, onAuthor, onEdit}) => {
    const {search, category, kind, sort, mine} = filters;
    const author = mine && me ? me.nickname : '';
    const [extra, setExtra] = useState({items: [], more: null});
    const more = useAction();
    // Only the newest list may get more items added.
    const latest = useRef(0);
    const first = useLoad(() => {
        latest.current++;
        setExtra({items: [], more: null});
        return api.codeItems({search, category, kind, sort, author}).catch(e => {
            throw e.status === 404 ? new Error(OLD_SERVER) : e;
        });
    }, [search, category, kind, sort, author]);
    const items = first.data ? first.data.items.concat(extra.items) : [];
    const canLoadMore = first.data && (extra.more === null ? first.data.more : extra.more);

    const loadMore = () => {
        const ticket = latest.current;
        more.run(() => api.codeItems({search, category, kind, sort, author, offset: items.length}), result => {
            if (ticket !== latest.current) return;
            // Someone can share something in between, which moves the rest down.
            const known = new Set(items.map(item => item.id));
            setExtra({
                items: extra.items.concat(result.items.filter(item => !known.has(item.id))),
                more: result.more
            });
        });
    };

    let nothing = 'Nobody has shared code yet. Be the first!';
    if (search || category || kind) nothing = 'Nothing found. Try other words or another category.';
    else if (author) nothing = 'You haven\'t shared anything yet.';

    return (
        <div>
            <ErrorBox error={first.error || more.error} />
            {first.loading && !first.data && <Loading />}
            {first.data && items.length === 0 && <div className={styles.empty}>{nothing}</div>}
            <ul className={styles.list}>
                {items.map(item => (
                    <CodeCard
                        // A changed item starts fresh, so it doesn't show its old code.
                        key={`${item.id} ${item.updatedAt}`}
                        item={item}
                        me={me}
                        vm={vm}
                        onAuthor={onAuthor}
                        onEdit={onEdit}
                        onChanged={() => first.reload()}
                    />
                ))}
            </ul>
            {canLoadMore && (
                <button
                    type="button"
                    className={styles.secondaryButton}
                    disabled={more.busy}
                    onClick={loadMore}
                >
                    {'Load more'}
                </button>
            )}
        </div>
    );
};

/** Just one thing from the library, for when somebody follows a report. */
const OneItem = ({id, me, vm, onAuthor, onBack, onEdit}) => {
    const {data, error, loading} = useLoad(() => api.codeItem(id), [id]);
    return (
        <div>
            <button
                type="button"
                className={classNames(styles.linkButton, code.back)}
                onClick={onBack}
            >
                {'← All shared code'}
            </button>
            <ErrorBox error={error} />
            {loading && !data && <Loading />}
            {data && (
                <ul className={styles.list}>
                    <CodeCard
                        item={data.item}
                        me={me}
                        vm={vm}
                        onAuthor={onAuthor}
                        onEdit={onEdit}
                        // It was deleted, so there's nothing left to see here.
                        onChanged={onBack}
                    />
                </ul>
            )}
        </div>
    );
};

/** `firstItem`: the id of the one thing to show first (from a report), or null for the list. */
const CodeLibrary = ({firstItem, me, vm, onAuthor}) => {
    const nickname = me ? me.nickname : null;
    const [filters, setFilters] = useState(() => (last.nickname === nickname ? last.filters : NO_FILTERS));
    const [onlyItem, setOnlyItem] = useState(firstItem);
    useEffect(() => setOnlyItem(firstItem), [firstItem]);
    const [searchText, setSearchText] = useState(filters.search);
    // null: the list; {}: sharing something new; {item}: changing something
    const [form, setForm] = useState(null);
    const [notice, setNotice] = useState(null);

    const change = changes => setFilters(old => Object.assign({}, old, changes));
    useEffect(() => {
        last = {nickname, filters};
    }, [nickname, filters]);
    // Searches a moment after the last key press instead of for every letter.
    useEffect(() => {
        const timer = setTimeout(() => {
            if (searchText.trim() !== filters.search) change({search: searchText.trim()});
        }, SEARCH_DELAY_MS);
        return () => clearTimeout(timer);
    }, [searchText]);

    if (form && me) {
        return (
            <ShareForm
                vm={vm}
                item={form.item}
                onCancel={() => setForm(null)}
                onDone={text => {
                    setNotice(text);
                    setForm(null);
                    if (!form.item) {
                        // So what was just shared is at the top.
                        setOnlyItem(null);
                        setSearchText('');
                        setFilters(NO_FILTERS);
                    }
                }}
            />
        );
    }

    const edit = item => {
        setNotice(null);
        setForm({item});
    };

    const list = (
        <React.Fragment>
            <div className={code.filters}>
                <input
                    className={classNames(styles.input, code.search)}
                    type="search"
                    value={searchText}
                    maxLength={100}
                    placeholder="Search for a title or a person"
                    aria-label="Search the code library"
                    onChange={e => setSearchText(e.target.value)}
                />
                <select
                    className={classNames(styles.input, code.select)}
                    value={filters.category}
                    aria-label="Category"
                    onChange={e => change({category: e.target.value})}
                >
                    <option value="">{'All categories'}</option>
                    {CATEGORIES.map(({id, name}) => (
                        <option
                            key={id}
                            value={id}
                        >
                            {name}
                        </option>
                    ))}
                </select>
                <select
                    className={classNames(styles.input, code.select)}
                    value={filters.kind}
                    aria-label="Scripts or sprites"
                    onChange={e => change({kind: e.target.value})}
                >
                    <option value="">{'Scripts and sprites'}</option>
                    <option value="script">{'Only scripts'}</option>
                    <option value="sprite">{'Only sprites'}</option>
                </select>
            </div>
            <div className={social.sort}>
                {[['new', 'Newest'], ['top', 'Most used']].map(([id, name]) => (
                    <button
                        key={id}
                        type="button"
                        className={filters.sort === id ? social.sortActive : social.sortButton}
                        aria-pressed={filters.sort === id}
                        onClick={() => change({sort: id})}
                    >
                        {name}
                    </button>
                ))}
                {me && (
                    <button
                        type="button"
                        className={filters.mine ? social.sortActive : social.sortButton}
                        aria-pressed={filters.mine}
                        onClick={() => change({mine: !filters.mine})}
                    >
                        {'Only mine'}
                    </button>
                )}
            </div>
            <CodeList
                me={me}
                vm={vm}
                filters={filters}
                onAuthor={onAuthor}
                onEdit={edit}
            />
        </React.Fragment>
    );

    return (
        <div>
            <div className={code.top}>
                <h2 className={styles.heading}>{'Code library'}</h2>
                {me && (
                    <button
                        type="button"
                        className={styles.primaryButton}
                        onClick={() => {
                            setNotice(null);
                            setForm({});
                        }}
                    >
                        {'Share my code'}
                    </button>
                )}
            </div>
            <p className={styles.muted}>
                {'Scripts and sprites that people share. Look inside, and add what you like to your project.'}
                {!me && ' Sign in to share your own.'}
            </p>
            {notice && (
                <div
                    className={styles.success}
                    role="status"
                >
                    {notice}
                </div>
            )}
            {onlyItem ? (
                <OneItem
                    id={onlyItem}
                    me={me}
                    vm={vm}
                    onAuthor={onAuthor}
                    onBack={() => setOnlyItem(null)}
                    onEdit={edit}
                />
            ) : list}
        </div>
    );
};

export default CodeLibrary;
