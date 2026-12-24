/* eslint-disable react/jsx-no-bind, react/prop-types, valid-jsdoc */
/**
 * Small pieces shared by the pages of the community dialog.
 */
import React, {useCallback, useContext, useEffect, useRef, useState} from 'react';
import {api} from '../../lib/tsc-community/api';
import {useLove} from '../../lib/tsc-community/loves';
import {makeProjectLink} from '../../lib/tsc-community/share-links';
import {useAccount} from '../../lib/tsc-community/store';
import styles from './community-modal.css';
import social from './social.css';

const timeAgo = ms => {
    const seconds = Math.max(1, Math.round((Date.now() - ms) / 1000));
    if (seconds < 60) return 'just now';
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours} h ago`;
    const days = Math.round(hours / 24);
    if (days < 30) return `${days} d ago`;
    return new Date(ms).toLocaleDateString();
};

/** Loads data with a function; returns {data, error, loading, reload}. */
const useLoad = (load, deps) => {
    const [result, setResult] = useState({data: null, error: null, loading: true});
    const reload = useCallback(() => {
        let cancelled = false;
        setResult(r => Object.assign({}, r, {loading: true, error: null}));
        load().then(
            data => !cancelled && setResult({data, error: null, loading: false}),
            error => !cancelled && setResult({data: null, error: error.message, loading: false})
        );
        return () => {
            cancelled = true;
        };
    }, deps);
    useEffect(reload, [reload]);
    return Object.assign({reload}, result);
};

/** Runs an action, showing its error; returns a function to call. */
const useAction = () => {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    // The page can be closed while the answer is on its way.
    const mounted = useRef(true);
    useEffect(() => () => {
        mounted.current = false;
    }, []);
    const run = async (fn, onDone) => {
        setBusy(true);
        setError(null);
        try {
            const result = await fn();
            if (onDone && mounted.current) onDone(result);
        } catch (e) {
            if (mounted.current) setError(e.message);
        } finally {
            if (mounted.current) setBusy(false);
        }
    };
    return {busy, error, run, setError};
};

const Avatar = ({name}) => {
    // Same name, same colour, on every computer
    let hash = 0;
    for (const ch of String(name)) hash = ((hash * 31) + ch.charCodeAt(0)) >>> 0;
    const colors = ['#ff6b6b', '#4dabf7', '#51cf66', '#fcc419', '#cc5de8', '#ff922b', '#22b8cf', '#f06595'];
    return (
        <span
            className={styles.avatar}
            style={{background: colors[hash % colors.length]}}
        >
            {String(name).charAt(0)
                .toUpperCase()}
        </span>
    );
};

const ErrorBox = ({error}) => (error ? <div className={styles.error}>{error}</div> : null);

const Loading = () => <div className={styles.empty}>{'Loading…'}</div>;

// Shows a link in a box when copying it didn't work (see CopyLinkButton).
const LinkBoxContext = React.createContext(() => {});

/**
 * "Copy link": puts a share link on the clipboard. Copying can be blocked,
 * or missing on older browsers, and a prompt() box can't help then: the
 * desktop app has no real one. So the dialog shows the link in a box instead.
 */
const CopyLinkButton = ({link, title}) => {
    const showLinkBox = useContext(LinkBoxContext);
    const [copied, setCopied] = useState(false);
    const timer = useRef(null);
    const mounted = useRef(true);
    useEffect(() => () => {
        mounted.current = false;
        clearTimeout(timer.current);
    }, []);
    if (!link) return null;
    const copy = () => {
        const done = () => {
            if (!mounted.current) return;
            showLinkBox(null);
            setCopied(true);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => setCopied(false), 1500);
        };
        const showBox = () => {
            if (mounted.current) showLinkBox(link);
        };
        try {
            navigator.clipboard.writeText(link).then(done, showBox);
        } catch (e) {
            showBox();
        }
    };
    return (
        <button
            type="button"
            className={styles.secondaryButton}
            title={title}
            onClick={copy}
        >
            {copied ? 'Copied!' : 'Copy link'}
        </button>
    );
};

/** The heart on a project: how many people love it, and whether you do. */
const LoveButton = ({project}) => {
    const me = useAccount().user;
    const {supported, loved, count, toggle} = useLove(me, project);
    const {busy, run} = useAction();
    if (!supported) return null;
    const people = `${count} ${count === 1 ? 'person loves' : 'people love'} this`;
    return (
        <button
            type="button"
            className={loved ? social.loved : social.love}
            aria-pressed={loved}
            aria-label={people}
            title={me ? people : `${people}. Sign in to love it too`}
            disabled={!me || busy}
            onClick={() => run(toggle)}
        >
            {loved ? '❤️' : '🤍'}
            {` ${count}`}
        </button>
    );
};

/**
 * "Report": tells the owner of the server about something that isn't OK.
 * @param {object} props kind ('project', 'user', 'code' or 'jam'), target (its
 *     number, or the nickname) and me (the signed-in person, or null)
 */
const ReportButton = ({kind, target, me}) => {
    const [open, setOpen] = useState(false);
    const [sent, setSent] = useState(false);
    const [reason, setReason] = useState('');
    const {busy, error, run} = useAction();
    if (!me) return null;
    if (sent) return <span className={social.reported}>{'Reported. Thank you!'}</span>;
    if (!open) {
        return (
            <button
                type="button"
                className={styles.linkButton}
                title="Tell the owner of this server that something here isn't OK"
                onClick={() => setOpen(true)}
            >
                {'Report'}
            </button>
        );
    }
    return (
        <form
            className={social.reportForm}
            onSubmit={e => {
                e.preventDefault();
                if (reason.trim()) run(() => api.report(kind, target, reason), () => setSent(true));
            }}
        >
            <label>
                {'What isn\'t OK here? Only the owner of this server sees it.'}
                <textarea
                    className={styles.input}
                    autoFocus
                    maxLength={500}
                    rows={2}
                    value={reason}
                    onChange={e => setReason(e.target.value)}
                />
            </label>
            <ErrorBox error={error} />
            <div className={social.reportButtons}>
                <button
                    type="button"
                    className={styles.secondaryButton}
                    onClick={() => setOpen(false)}
                >
                    {'Cancel'}
                </button>
                <button
                    type="submit"
                    className={styles.secondaryButton}
                    disabled={busy || !reason.trim()}
                >
                    {'Send report'}
                </button>
            </div>
        </form>
    );
};

/** A posted project in a list, with "Open", "Copy link" and any other buttons. */
const ProjectCard = ({project, children, onAuthor, onOpen}) => {
    const me = useAccount().user;
    return (
        <li className={styles.card}>
            <div className={styles.cardMain}>
                <div className={styles.cardTitle}>{project.title}</div>
                <div className={styles.cardMeta}>
                    {'by '}
                    {onAuthor ? (
                        <button
                            type="button"
                            className={styles.linkButton}
                            onClick={() => onAuthor(project.author)}
                        >
                            {project.author}
                        </button>
                    ) : project.author}
                    {` · ${timeAgo(project.updatedAt)}`}
                    {project.addedBy && project.addedBy !== project.author ? ` · added by ${project.addedBy}` : ''}
                </div>
                {project.description && <div className={styles.cardDescription}>{project.description}</div>}
            </div>
            <div className={styles.cardActions}>
                <LoveButton project={project} />
                {onOpen && (
                    <button
                        type="button"
                        className={styles.secondaryButton}
                        onClick={() => onOpen(project)}
                    >
                        {'Open'}
                    </button>
                )}
                <CopyLinkButton
                    link={makeProjectLink(project.id)}
                    title="Copy a link that opens this project"
                />
                {children}
                {me && me.nickname !== project.author && (
                    <ReportButton
                        kind="project"
                        target={project.id}
                        me={me}
                    />
                )}
            </div>
        </li>
    );
};

export {
    timeAgo,
    useLoad,
    useAction,
    Avatar,
    ErrorBox,
    Loading,
    LinkBoxContext,
    CopyLinkButton,
    LoveButton,
    ReportButton,
    ProjectCard
};
