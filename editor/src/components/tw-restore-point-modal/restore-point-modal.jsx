/* eslint-disable react/jsx-no-bind, valid-jsdoc */
import classNames from 'classnames';
import PropTypes from 'prop-types';
import React, {useEffect, useRef, useState} from 'react';
import Modal from '../../containers/modal.jsx';
import RestorePoint, {Changes, Thumbnail, MAX_NOTE_LENGTH} from './restore-point.jsx';
import styles from './restore-point-modal.css';
import {formatBytes} from '../../lib/tw-bytes-utils';
import {useCollabState} from '../../lib/tsc-collab/store';
import {versionName} from '../../lib/tsc-versions/numbering';
import {describeTime} from '../../lib/tsc-versions/wording';

const MINUTE = 1000 * 60;
const INTERVAL_OPTIONS = [
    MINUTE * 1,
    MINUTE * 5,
    MINUTE * 10,
    MINUTE * 15,
    MINUTE * 30,
    -1
];
const intervalName = interval => {
    if (interval < 0) return 'never';
    if (interval === MINUTE) return 'every minute';
    if (interval % MINUTE === 0) return `every ${interval / MINUTE} minutes`;
    // This should never happen unless someone manually edits their storage.
    return `every ${interval}ms`;
};

const IntervalSelector = ({value, onChange}) => (
    <label className={styles.setting}>
        {'Save a version automatically: '}
        <select
            className={styles.select}
            value={value}
            onChange={e => onChange(Number(e.target.value))}
        >
            {(INTERVAL_OPTIONS.includes(value) ? INTERVAL_OPTIONS : INTERVAL_OPTIONS.concat(value))
                .map(interval => (
                    <option
                        key={interval}
                        value={interval}
                    >
                        {intervalName(interval)}
                    </option>
                ))}
        </select>
    </label>
);
IntervalSelector.propTypes = {
    value: PropTypes.number.isRequired,
    onChange: PropTypes.func.isRequired
};

/** Save a version now, with a note if you like. */
const SaveForm = ({isSaving, onClickSave}) => {
    const [note, setNote] = useState('');
    return (
        <form
            className={styles.saveForm}
            onSubmit={e => {
                e.preventDefault();
                onClickSave(note.trim());
                setNote('');
            }}
        >
            <input
                aria-label="Note for the new version"
                className={styles.input}
                maxLength={MAX_NOTE_LENGTH}
                placeholder="Note (you can leave this empty)"
                value={note}
                onChange={e => setNote(e.target.value)}
            />
            <button
                className={styles.primaryButton}
                disabled={isSaving}
                type="submit"
            >
                {isSaving ? 'Saving…' : 'Save a version now'}
            </button>
        </form>
    );
};
SaveForm.propTypes = {
    isSaving: PropTypes.bool.isRequired,
    onClickSave: PropTypes.func.isRequired
};

/** Versions of other projects, for example one that was lost when the browser closed. */
const ProjectPicker = ({now, openProjectKey, projects, projectTitle, shownProjectKey, onSelectProject}) => {
    const others = projects.filter(project => project.key !== openProjectKey);
    if (others.length === 0) return null;
    const NONE = '';
    return (
        <label className={styles.setting}>
            {'Show versions of: '}
            <select
                className={styles.select}
                value={shownProjectKey || NONE}
                onChange={e => onSelectProject(e.target.value || null)}
            >
                <option value={openProjectKey || NONE}>
                    {`${projectTitle} (the open project)`}
                </option>
                {others.map(project => (
                    <option
                        key={project.key}
                        value={project.key}
                    >
                        {`${project.title} (${project.count} ${project.count === 1 ? 'version' : 'versions'}, ${
                            describeTime(project.newest, now).ago})`}
                    </option>
                ))}
            </select>
        </label>
    );
};
ProjectPicker.propTypes = {
    now: PropTypes.number.isRequired,
    openProjectKey: PropTypes.string,
    projects: PropTypes.arrayOf(PropTypes.shape({
        key: PropTypes.string,
        title: PropTypes.string,
        count: PropTypes.number,
        newest: PropTypes.number
    })).isRequired,
    projectTitle: PropTypes.string.isRequired,
    shownProjectKey: PropTypes.string,
    onSelectProject: PropTypes.func.isRequired
};

/** One clear question, shown instead of the list. */
const Question = ({busyText, children, confirmText, danger, isBusy, title, onCancel, onConfirm}) => {
    const confirmButton = useRef(null);
    useEffect(() => {
        confirmButton.current.focus();
    }, [title]);
    return (
        <div className={styles.question}>
            <h2 className={styles.questionTitle}>{title}</h2>
            {children}
            <div className={styles.questionButtons}>
                <button
                    className={styles.secondaryButton}
                    disabled={isBusy}
                    type="button"
                    onClick={onCancel}
                >
                    {'Cancel'}
                </button>
                <button
                    className={danger ? styles.dangerButton : styles.primaryButton}
                    disabled={isBusy}
                    ref={confirmButton}
                    type="button"
                    onClick={onConfirm}
                >
                    {isBusy ? busyText : confirmText}
                </button>
            </div>
        </div>
    );
};
Question.propTypes = {
    busyText: PropTypes.string,
    children: PropTypes.node,
    confirmText: PropTypes.string.isRequired,
    danger: PropTypes.bool,
    isBusy: PropTypes.bool,
    title: PropTypes.string.isRequired,
    onCancel: PropTypes.func.isRequired,
    onConfirm: PropTypes.func.isRequired
};

const MAX_CHANGES_IN_QUESTION = 12;

const OpenQuestion = props => {
    const {currentNumber, isOpenProject, isUntouched, nextNumber, now, saveError, version} = props;
    const collab = useCollabState();
    const isInRoom = !!collab.room && collab.status !== 'idle' && collab.status !== 'error';
    const name = versionName(version.number);
    const time = describeTime(version.created, now);
    // What happens to the project that's open now.
    let keeps;
    if (isUntouched) {
        keeps = 'The project that is open now is new and empty, so it is not saved.';
    } else if (currentNumber) {
        keeps = `What you have now is already saved as version ${versionName(currentNumber)}, ` +
            'so you can always come back.';
    } else {
        keeps = `What you have now is saved first as version ${versionName(nextNumber)}, ` +
            'so you can always come back.';
    }
    let confirmText = isOpenProject ? `Yes, go back to ${name}` : 'Yes, open it';
    if (saveError) confirmText = `Open ${name} without saving`;
    return (
        <Question
            busyText="Opening…"
            confirmText={confirmText}
            danger={!!saveError}
            isBusy={props.isBusy}
            title={isOpenProject ?
                `Go back to version ${name}?` :
                `Open version ${name} of ${version.title}?`}
            onCancel={props.onCancel}
            onConfirm={props.onConfirm}
        >
            <div className={styles.questionVersion}>
                <Thumbnail
                    className={styles.bigThumbnail}
                    id={version.id}
                />
                <div className={styles.questionText}>
                    <p>
                        {isOpenProject ?
                            `Everything will be how it was ${time.exact}: ` +
                                'sprites, blocks, costumes, sounds and variables.' :
                            `This opens another project, how it was ${time.exact}.`}
                    </p>
                    {!saveError && <p>{keeps}</p>}
                </div>
            </div>
            {saveError && (
                <p
                    className={styles.warning}
                    role="alert"
                >
                    {`What you have now could not be saved first. ${saveError} `}
                    <strong>{'If you go on, you lose what you have now.'}</strong>
                </p>
            )}
            {isInRoom && (
                <p className={styles.warning}>
                    <strong>{'You are in a room.'}</strong>
                    {' This changes the project for everyone in the room, not only for you.'}
                </p>
            )}
            {!version.isFirst && version.changes && version.changes.length > 0 && (
                <div className={styles.questionChanges}>
                    <span className={styles.changedSince}>{`What was new in version ${name}:`}</span>
                    <Changes
                        max={MAX_CHANGES_IN_QUESTION}
                        version={Object.assign({}, version, {changedSince: null})}
                    />
                </div>
            )}
        </Question>
    );
};
OpenQuestion.propTypes = {
    currentNumber: PropTypes.number,
    isBusy: PropTypes.bool.isRequired,
    isOpenProject: PropTypes.bool.isRequired,
    isUntouched: PropTypes.bool.isRequired,
    nextNumber: PropTypes.number.isRequired,
    now: PropTypes.number.isRequired,
    saveError: PropTypes.string,
    version: PropTypes.shape({
        id: PropTypes.number,
        number: PropTypes.number,
        title: PropTypes.string,
        created: PropTypes.number,
        changes: PropTypes.arrayOf(PropTypes.string),
        isFirst: PropTypes.bool
    }).isRequired,
    onCancel: PropTypes.func.isRequired,
    onConfirm: PropTypes.func.isRequired
};

/** Up and down arrows walk through the versions. */
const handleListKeyDown = e => {
    const step = {ArrowDown: 1, ArrowUp: -1}[e.key];
    if (!step || !e.target.dataset.version) return;
    const buttons = Array.from(e.currentTarget.querySelectorAll('[data-version]'));
    const next = buttons[buttons.indexOf(e.target) + step];
    if (next) {
        next.focus();
        e.preventDefault();
    }
};

const RestorePointModal = props => {
    // {kind: 'open'|'delete'|'delete-all', version, saveError} or null for the list
    const [question, setQuestion] = useState(null);
    const [isBusy, setIsBusy] = useState(false);
    const isMounted = useRef(true);
    const list = useRef(null);
    // To put the keyboard back where it was after "Cancel".
    const lastNumber = useRef(null);
    useEffect(() => () => {
        isMounted.current = false;
    }, []);
    useEffect(() => {
        if (question || lastNumber.current === null || !list.current) return;
        const button = list.current.querySelector(`[data-version="${lastNumber.current}"]`) ||
            // That one was deleted.
            list.current.querySelector('[data-version]');
        if (button) button.focus();
        lastNumber.current = null;
    }, [question]);

    const now = Date.now() / 1000;
    const {versions, isOpenProject} = props;

    const ask = (kind, version) => {
        lastNumber.current = version ? version.number : null;
        setQuestion({kind, version, saveError: null});
    };
    const closeQuestion = () => {
        if (!isBusy) setQuestion(null);
    };
    const answer = async () => {
        setIsBusy(true);
        let saveError = null;
        if (question.kind === 'open') {
            saveError = await props.onClickLoad(question.version.id, !!question.saveError);
        } else if (question.kind === 'delete') {
            await props.onClickDelete(question.version.id);
        } else {
            await props.onClickDeleteAll();
        }
        if (!isMounted.current) return;
        setIsBusy(false);
        setQuestion(saveError ? Object.assign({}, question, {saveError}) : null);
    };

    let body;
    if (question && question.kind === 'open') {
        body = (
            <OpenQuestion
                currentNumber={props.currentNumber}
                isBusy={isBusy}
                isOpenProject={isOpenProject}
                isUntouched={props.isUntouched}
                nextNumber={props.nextNumber}
                now={now}
                saveError={question.saveError}
                version={question.version}
                onCancel={closeQuestion}
                onConfirm={answer}
            />
        );
    } else if (question) {
        body = (
            <Question
                busyText="Deleting…"
                confirmText={question.kind === 'delete' ? 'Yes, delete it' : 'Yes, delete them all'}
                danger
                isBusy={isBusy}
                title={question.kind === 'delete' ?
                    `Delete version ${versionName(question.version.number)}?` :
                    `Delete all ${versions.length} versions?`}
                onCancel={closeQuestion}
                onConfirm={answer}
            >
                <p>
                    {question.kind === 'delete' ?
                        'You can\'t get this version back. The project you have open doesn\'t change.' :
                        `You can't get these versions of ${versions[0] ? versions[0].title : 'this project'} back. ${
                            'The project you have open doesn\'t change.'}`}
                </p>
            </Question>
        );
    } else {
        body = (
            <React.Fragment>
                <p>
                    {'Did something go wrong? Click a version, and your project goes back to how it was then.'}
                </p>

                <SaveForm
                    isSaving={props.isSaving}
                    onClickSave={props.onClickSave}
                />
                {props.message && (
                    <p
                        className={styles.message}
                        role="status"
                    >
                        {props.message}
                    </p>
                )}

                {props.isCopying && !props.isLoading && (
                    <p
                        className={styles.small}
                        role="status"
                    >
                        {'Getting your restore points from the older editor…'}
                    </p>
                )}
                {!props.isCopying && props.notCopied > 0 && (
                    <p className={styles.small}>
                        {`${props.notCopied} restore point${props.notCopied === 1 ? '' : 's'} from the older ` +
                            'editor could not be copied. Maybe there is not enough space. ' +
                            'You can still find them in the older editor.'}
                    </p>
                )}

                <ProjectPicker
                    now={now}
                    openProjectKey={props.openProjectKey}
                    projects={props.projects}
                    projectTitle={props.projectTitle}
                    shownProjectKey={props.shownProjectKey}
                    onSelectProject={props.onSelectProject}
                />

                {props.error ? (
                    <div
                        className={styles.warning}
                        role="alert"
                    >
                        <p>{'The versions can\'t be shown right now:'}</p>
                        <p className={styles.errorMessage}>{props.error}</p>
                    </div>
                ) : props.isLoading ? (
                    <div className={styles.empty}>{'Loading…'}</div>
                ) : (
                    <React.Fragment>
                        {props.unsavedChanges && versions.length > 0 && (
                            <div className={styles.unsaved}>
                                <span className={styles.restorePointTitle}>{'Now'}</span>
                                <Changes
                                    max={MAX_CHANGES_IN_QUESTION}
                                    version={{changes: props.unsavedChanges, changedSince: null}}
                                />
                                <span className={styles.reason}>{'Not saved as a version yet'}</span>
                            </div>
                        )}
                        {versions.length === 0 ? (
                            <div className={styles.empty}>
                                {'This project has no versions yet. The first one is saved a few minutes after ' +
                                    'you change something, or right before you delete something.'}
                            </div>
                        ) : (
                            <ul
                                aria-label="Versions, newest first"
                                className={styles.restorePointContainer}
                                ref={list}
                                onKeyDown={handleListKeyDown}
                            >
                                {versions.map(version => (
                                    <RestorePoint
                                        key={version.id}
                                        isCurrent={version.id === props.currentId}
                                        isExporting={props.exportingIds.includes(version.id)}
                                        now={now}
                                        version={version}
                                        onChangeNote={props.onChangeNote}
                                        onClickDelete={i => ask('delete', i)}
                                        onClickExport={props.onClickExport}
                                        onClickLoad={i => ask('open', i)}
                                    />
                                ))}
                            </ul>
                        )}
                    </React.Fragment>
                )}

                <div className={styles.settings}>
                    <IntervalSelector
                        value={props.interval}
                        onChange={props.onChangeInterval}
                    />
                    {props.interval < 0 && (
                        <p className={styles.warning}>
                            {'Versions are now only saved when you save, ' +
                                'and right before something is deleted or replaced.'}
                        </p>
                    )}
                    <p className={styles.small}>
                        {'Versions are kept in this browser, on this computer only. The browser can delete them ' +
                            'when the disk is full, so also save your project to a file. Old automatic versions ' +
                            'are cleaned up to save space. Versions you save here or put a note on stay.'}
                    </p>
                    <div className={styles.extraContainer}>
                        <span className={styles.small}>
                            {`All versions together use ${formatBytes(props.totalSize)}.`}
                        </span>
                        {versions.length > 0 && (
                            <button
                                className={classNames(styles.secondaryButton, styles.deleteAllButton)}
                                type="button"
                                onClick={() => ask('delete-all', null)}
                            >
                                {'Delete all of these'}
                            </button>
                        )}
                    </div>
                </div>
            </React.Fragment>
        );
    }

    return (
        <Modal
            className={styles.modalContent}
            // Escape and the X first go back from a question to the list.
            onRequestClose={question ? closeQuestion : props.onClose}
            contentLabel="Version saver"
            id="restorePointModal"
        >
            <div className={styles.body}>
                {body}
            </div>
        </Modal>
    );
};

RestorePointModal.propTypes = {
    currentId: PropTypes.number,
    currentNumber: PropTypes.number,
    error: PropTypes.string,
    exportingIds: PropTypes.arrayOf(PropTypes.number).isRequired,
    interval: PropTypes.number.isRequired,
    isCopying: PropTypes.bool.isRequired,
    isLoading: PropTypes.bool.isRequired,
    isOpenProject: PropTypes.bool.isRequired,
    isSaving: PropTypes.bool.isRequired,
    isUntouched: PropTypes.bool.isRequired,
    message: PropTypes.string,
    nextNumber: PropTypes.number.isRequired,
    notCopied: PropTypes.number.isRequired,
    openProjectKey: PropTypes.string,
    projects: PropTypes.arrayOf(PropTypes.shape({})).isRequired,
    projectTitle: PropTypes.string.isRequired,
    shownProjectKey: PropTypes.string,
    totalSize: PropTypes.number.isRequired,
    unsavedChanges: PropTypes.arrayOf(PropTypes.string),
    versions: PropTypes.arrayOf(PropTypes.shape({
        id: PropTypes.number,
        number: PropTypes.number,
        title: PropTypes.string
    })).isRequired,
    onChangeInterval: PropTypes.func.isRequired,
    onChangeNote: PropTypes.func.isRequired,
    onClickDelete: PropTypes.func.isRequired,
    onClickDeleteAll: PropTypes.func.isRequired,
    onClickExport: PropTypes.func.isRequired,
    onClickLoad: PropTypes.func.isRequired,
    onClickSave: PropTypes.func.isRequired,
    onClose: PropTypes.func.isRequired,
    onSelectProject: PropTypes.func.isRequired
};

export default RestorePointModal;
