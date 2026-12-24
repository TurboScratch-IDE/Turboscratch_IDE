/* eslint-disable react/no-multi-comp, valid-jsdoc */
import classNames from 'classnames';
import React from 'react';
import PropTypes from 'prop-types';
import bindAll from 'lodash.bindall';
import styles from './restore-point-modal.css';
import RestorePointAPI from '../../lib/tw-restore-point-api';
import {versionName} from '../../lib/tsc-versions/numbering';
import {describeReason, describeTime} from '../../lib/tsc-versions/wording';
import log from '../../lib/log';
import exportIcon from './export.svg';
import deleteIcon from './delete.svg';
import noteIcon from './note.svg';

const MAX_NOTE_LENGTH = 200;
/** More changes than this are shown when the version is clicked. */
const MAX_CHANGES = 3;

/** The picture of the stage, loaded when it's needed. */
class Thumbnail extends React.Component {
    constructor (props) {
        super(props);
        this.state = {
            url: null,
            error: false
        };
        this.unmounted = false;
    }

    componentDidMount () {
        RestorePointAPI.getThumbnail(this.props.id)
            .then(url => {
                if (this.unmounted) {
                    URL.revokeObjectURL(url);
                } else {
                    this.setState({url});
                }
            })
            .catch(error => {
                log.warn(error);
                if (!this.unmounted) {
                    this.setState({error: true});
                }
            });
    }

    componentWillUnmount () {
        if (this.state.url) {
            URL.revokeObjectURL(this.state.url);
        }
        this.unmounted = true;
    }

    render () {
        return (
            <span className={classNames(styles.thumbnailContainer, this.props.className)}>
                {this.state.error ? (
                    <span className={styles.thumbnailPlaceholder}>
                        {'?'}
                    </span>
                ) : this.state.url ? (
                    <img
                        className={styles.thumbnailImage}
                        src={this.state.url}
                        alt=""
                        draggable={false}
                    />
                ) : null}
            </span>
        );
    }
}

Thumbnail.propTypes = {
    className: PropTypes.string,
    id: PropTypes.number.isRequired
};

/** What changed since the version before, as short lines. */
const Changes = ({version, max}) => {
    const {changes, changedSince, isFirst} = version;
    if (isFirst) {
        return (
            <span className={styles.change}>
                {version.number === 1 ? 'First version' : 'Oldest version that is left'}
            </span>
        );
    }
    if (!changes) return null;
    if (changes.length === 0) return <span className={styles.change}>{'Nothing big changed'}</span>;
    // "and 1 more" takes as much room as the line itself.
    const shown = changes.length > max + 1 ? changes.slice(0, max) : changes;
    return (
        <React.Fragment>
            {changedSince !== null && (
                <span className={styles.changedSince}>{`Changed since ${versionName(changedSince)}:`}</span>
            )}
            {shown.map((change, index) => (
                <span
                    className={styles.change}
                    key={index}
                >
                    {change}
                </span>
            ))}
            {shown.length < changes.length && (
                <span className={styles.moreChanges}>{`and ${changes.length - shown.length} more changes`}</span>
            )}
        </React.Fragment>
    );
};

Changes.propTypes = {
    max: PropTypes.number.isRequired,
    version: PropTypes.shape({
        changes: PropTypes.arrayOf(PropTypes.string),
        changedSince: PropTypes.number,
        isFirst: PropTypes.bool,
        number: PropTypes.number
    }).isRequired
};

/** One version in the list. */
class RestorePoint extends React.Component {
    constructor (props) {
        super(props);
        bindAll(this, [
            'handleChangeNote',
            'handleClickDelete',
            'handleClickExport',
            'handleClickLoad',
            'handleClickNote',
            'handleNoteKeyDown',
            'handleSaveNote'
        ]);
        this.state = {
            // The note while it's being edited, or null
            note: null
        };
    }

    handleClickDelete () {
        this.props.onClickDelete(this.props.version);
    }

    handleClickExport () {
        this.props.onClickExport(this.props.version.id);
    }

    handleClickLoad () {
        this.props.onClickLoad(this.props.version);
    }

    handleClickNote () {
        this.setState(state => ({
            note: state.note === null ? this.props.version.note : null
        }));
    }

    handleChangeNote (e) {
        this.setState({note: e.target.value});
    }

    handleSaveNote (e) {
        e.preventDefault();
        this.props.onChangeNote(this.props.version.id, this.state.note.trim());
        this.setState({note: null});
    }

    handleNoteKeyDown (e) {
        if (e.key === 'Escape') {
            // Only stop editing the note, don't close the whole dialog.
            e.stopPropagation();
            this.setState({note: null});
        }
    }

    render () {
        const {isCurrent, isExporting, now, version} = this.props;
        const name = versionName(version.number);
        const time = describeTime(version.created, now);
        return (
            <li
                className={classNames(styles.restorePoint, {
                    [styles.currentRestorePoint]: isCurrent
                })}
            >
                <button
                    className={styles.restorePointMain}
                    type="button"
                    data-version={version.number}
                    onClick={this.handleClickLoad}
                >
                    <Thumbnail id={version.id} />
                    <span className={styles.restorePointText}>
                        <span className={styles.restorePointTop}>
                            <span className={styles.restorePointTitle}>{name}</span>
                            {isCurrent && <span className={styles.badge}>{'You are here'}</span>}
                            <span
                                className={styles.time}
                                title={time.exact}
                            >
                                {`${time.ago} (${time.exact})`}
                            </span>
                        </span>
                        {version.note && <span className={styles.note}>{version.note}</span>}
                        <Changes
                            max={MAX_CHANGES}
                            version={version}
                        />
                        {describeReason(version).map(reason => (
                            <span
                                className={styles.reason}
                                key={reason}
                            >
                                {reason}
                            </span>
                        ))}
                    </span>
                </button>

                <span className={styles.restorePointButtons}>
                    <button
                        aria-expanded={this.state.note !== null}
                        aria-label={`${version.note ? 'Change' : 'Add'} the note of version ${name}`}
                        className={styles.restorePointButton}
                        title={version.note ? 'Change the note' : 'Add a note'}
                        type="button"
                        onClick={this.handleClickNote}
                    >
                        <img
                            src={noteIcon}
                            alt=""
                            draggable={false}
                        />
                    </button>
                    <button
                        aria-label={`Download version ${name} as a file`}
                        className={styles.restorePointButton}
                        disabled={isExporting}
                        title="Download as a file"
                        type="button"
                        onClick={this.handleClickExport}
                    >
                        <img
                            src={exportIcon}
                            alt=""
                            draggable={false}
                        />
                    </button>
                    <button
                        aria-label={`Delete version ${name}`}
                        className={styles.restorePointButton}
                        disabled={isExporting}
                        title="Delete this version"
                        type="button"
                        onClick={this.handleClickDelete}
                    >
                        <img
                            src={deleteIcon}
                            alt=""
                            draggable={false}
                        />
                    </button>
                </span>

                {this.state.note !== null && (
                    <form
                        className={styles.noteForm}
                        onSubmit={this.handleSaveNote}
                    >
                        <input
                            aria-label={`Note for version ${name}`}
                            autoFocus
                            className={styles.input}
                            maxLength={MAX_NOTE_LENGTH}
                            placeholder="Like: the jumping works!"
                            value={this.state.note}
                            onChange={this.handleChangeNote}
                            onKeyDown={this.handleNoteKeyDown}
                        />
                        <button
                            className={styles.primaryButton}
                            type="submit"
                        >
                            {'Save note'}
                        </button>
                    </form>
                )}
            </li>
        );
    }
}

RestorePoint.propTypes = {
    isCurrent: PropTypes.bool.isRequired,
    isExporting: PropTypes.bool.isRequired,
    now: PropTypes.number.isRequired,
    version: PropTypes.shape({
        id: PropTypes.number.isRequired,
        number: PropTypes.number.isRequired,
        created: PropTypes.number.isRequired,
        note: PropTypes.string
    }).isRequired,
    onChangeNote: PropTypes.func.isRequired,
    onClickDelete: PropTypes.func.isRequired,
    onClickExport: PropTypes.func.isRequired,
    onClickLoad: PropTypes.func.isRequired
};

export {
    RestorePoint as default,
    Changes,
    Thumbnail,
    MAX_NOTE_LENGTH
};
