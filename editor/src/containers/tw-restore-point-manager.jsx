import React from 'react';
import {connect} from 'react-redux';
import {intlShape, injectIntl, defineMessages} from 'react-intl';
import PropTypes from 'prop-types';
import bindAll from 'lodash.bindall';
import {showAlertWithTimeout, showStandardAlert} from '../reducers/alerts';
import {closeLoadingProject, closeRestorePointModal, openLoadingProject} from '../reducers/modals';
import {
    LoadingState, LoadingStates, getIsShowingProject, onLoadedProject, requestProjectUpload
} from '../reducers/project-state';
import {setProjectChanged} from '../reducers/project-changed';
import {setProjectTitle} from '../reducers/project-title';
import {setFileHandle} from '../reducers/tw';
import TWRestorePointModal from '../components/tw-restore-point-modal/restore-point-modal.jsx';
import RestorePointAPI from '../lib/tw-restore-point-api';
import {getAccountState, setAccountState} from '../lib/tsc-community/store';
import {attachRecorder} from '../lib/tsc-versions/recorder';
import {describeChanges} from '../lib/tsc-versions/changes';
import {comparedWith, versionName} from '../lib/tsc-versions/numbering';
import log from '../lib/log';
import downloadBlob from '../lib/download-blob.js';

const messages = defineMessages({
    // Same message as in titled-hoc.jsx
    defaultProjectTitle: {
        id: 'tw.gui.defaultProjectTitle',
        description: 'Default title for project',
        defaultMessage: 'Project'
    }
});

const NEW_PROJECT_STATES = [
    LoadingState.CREATING_NEW,
    LoadingState.FETCHING_NEW_DEFAULT,
    LoadingState.LOADING_VM_NEW_DEFAULT
];
const FILE_STATES = [
    LoadingState.FETCHING_WITH_ID,
    LoadingState.LOADING_VM_FILE_UPLOAD,
    LoadingState.LOADING_VM_WITH_ID
];

/** Show the versions we have when copying the old editor's restore points takes longer. */
const COPY_PATIENCE_MS = 1000;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const errorText = error => `${(error && error.message) || error}`;

/**
 * Connects the version saver (lib/tsc-versions/recorder.js) to the editor, and
 * shows its dialog. The recorder does the saving, also while this component
 * isn't there: it's made again every time someone enters or leaves the editor.
 */
class TWRestorePointManager extends React.Component {
    constructor (props) {
        super(props);
        bindAll(this, [
            'handleRecorderEvent',
            'handleClickSave',
            'handleChangeNote',
            'handleClickDelete',
            'handleClickDeleteAll',
            'handleChangeInterval',
            'handleClickExport',
            'handleClickLoad',
            'handleSelectProject'
        ]);
        this.recorder = attachRecorder(props.vm);
        this.state = {
            isLoading: true,
            isSaving: false,
            // Getting restore points from the old editor
            isCopying: false,
            // How many of those couldn't be copied
            notCopied: 0,
            error: null,
            // A short result, like "Saved as version 1.4."
            message: null,
            totalSize: 0,
            projects: [],
            openProjectKey: null,
            shownProjectKey: null,
            versions: [],
            currentId: null,
            currentNumber: null,
            nextNumber: 1,
            unsavedChanges: null,
            isUntouched: false,
            interval: this.recorder.interval,
            exportingIds: []
        };
        // Only the newest refresh may change what's on screen.
        this.refreshCount = 0;
        this.isUnmounted = false;
    }

    componentDidMount () {
        RestorePointAPI.deleteLegacyRestorePoint();
        // The recorder has to know this at the moment something starts loading. This
        // component's props are only updated a bit later.
        this.recorder.getLoadSource = () => {
            const {projectState, modals} = this.context.store.getState().scratchGui;
            if (NEW_PROJECT_STATES.includes(projectState.loadingState)) return 'new';
            if (FILE_STATES.includes(projectState.loadingState) || modals.tscCommunityModal) return 'file';
            return null;
        };
        this.unsubscribe = this.recorder.subscribe(this.handleRecorderEvent);
        this.updateRecorder();
    }

    componentDidUpdate (prevProps) {
        if (
            this.props.projectTitle !== prevProps.projectTitle ||
            this.props.hasEverEnteredEditor !== prevProps.hasEverEnteredEditor
        ) {
            this.updateRecorder();
        }
        if (this.props.isModalVisible && !prevProps.isModalVisible) {
            this.showOpenProject();
        }
    }

    componentWillUnmount () {
        this.unsubscribe();
        this.isUnmounted = true;
        this.refreshCount++;
    }

    updateRecorder () {
        const {projectTitle} = this.props;
        const defaultTitle = this.props.intl.formatMessage(messages.defaultProjectTitle);
        this.recorder.setTitle(
            projectTitle || defaultTitle,
            [defaultTitle, messages.defaultProjectTitle.defaultMessage, ''].includes(projectTitle)
        );
        this.recorder.setEnabled(this.props.hasEverEnteredEditor);
    }

    handleRecorderEvent ({type, reason, isNew}) {
        // Saving to a file and posting already show their own message, and the
        // dialog shows what happens to versions made there.
        const isQuiet = reason !== 'automatic' && reason !== 'before';
        if (type === 'error') {
            if (!isQuiet || !this.props.isModalVisible) this.props.onErrorCreatingRestorePoint();
        } else if (!isQuiet && !this.props.isModalVisible && this.props.isShowingProject) {
            if (type === 'saving') this.props.onStartCreatingRestorePoint();
            else this.props.onFinishCreatingRestorePoint(isNew);
        }
        // A version was made while the dialog is open.
        if (type === 'saved' && isNew && this.props.isModalVisible && !this.state.isSaving) {
            this.refresh();
        }
    }

    // ---- showing versions ---------------------------------------------------

    showOpenProject () {
        this.setState({
            shownProjectKey: null,
            versions: [],
            message: null,
            isLoading: true
        }, () => this.copyOldRestorePoints());
    }

    /**
     * An older editor on the same website can have made restore points since the last
     * time. Gets those, but shows what we already have if that takes long.
     */
    async copyOldRestorePoints () {
        let isShown = false;
        this.setState({isCopying: true});
        const copying = RestorePointAPI.copyOldRestorePoints().then(({copied, left}) => {
            if (this.isUnmounted) return;
            this.setState({isCopying: false, notCopied: left});
            if (isShown && copied > 0 && this.props.isModalVisible) this.refresh();
        });
        await Promise.race([copying, sleep(COPY_PATIENCE_MS)]);
        isShown = true;
        this.refresh();
    }

    handleSelectProject (key) {
        this.setState({
            shownProjectKey: key === this.state.openProjectKey ? null : key,
            versions: [],
            message: null,
            isLoading: true
        }, () => this.refresh());
    }

    async refresh () {
        if (this.isUnmounted) return;
        const refreshId = ++this.refreshCount;
        try {
            const status = await this.recorder.getStatus();
            const {totalSize, restorePoints, projects} = await RestorePointAPI.getAllRestorePoints();
            const shownKey = this.state.shownProjectKey || status.key;
            const versions = restorePoints
                .filter(version => version.project === shownKey)
                .sort((a, b) => b.number - a.number);
            const outlines = await RestorePointAPI.getOutlines(versions.map(version => version.id));
            if (refreshId !== this.refreshCount) return;

            const isOpenProject = shownKey === status.key;
            for (const version of versions) {
                const older = comparedWith(version, versions);
                version.changes = this.describe(outlines, older, version);
                // Only worth saying when it isn't simply the one below it in the list.
                version.changedSince = older && older !== versions[versions.indexOf(version) + 1] ?
                    older.number :
                    null;
                version.isFirst = !older;
            }

            let unsavedChanges = null;
            if (isOpenProject && !status.currentId && !status.isUntouched && status.outline) {
                // Like a version that isn't there yet.
                const now = {
                    id: 'now',
                    number: Infinity,
                    after: status.base,
                    title: status.title
                };
                outlines.set(now.id, status.outline);
                unsavedChanges = this.describe(outlines, comparedWith(now, versions), now) || [];
            }

            const openCounter = projects.find(project => project.key === status.key);
            this.setState({
                isLoading: false,
                error: null,
                totalSize,
                projects: projects
                    .map(project => {
                        const own = restorePoints.filter(version => version.project === project.key);
                        return Object.assign({
                            count: own.length,
                            newest: own.reduce((newest, version) => Math.max(newest, version.created), 0)
                        }, project);
                    })
                    .filter(project => project.count > 0)
                    .sort((a, b) => b.newest - a.newest),
                openProjectKey: status.key,
                versions,
                currentId: status.currentId,
                currentNumber: status.currentId ? status.base : null,
                nextNumber: (openCounter ? openCounter.lastNumber : 0) + 1,
                unsavedChanges,
                isUntouched: status.isUntouched
            });
        } catch (error) {
            if (refreshId === this.refreshCount) this.handleModalError(error);
        }
    }

    /**
     * @param {Map<number, object>} outlines outlines by version ID
     * @param {object|null} older a version
     * @param {object} newer a version made from it
     * @returns {string[]|null} what changed between them, or null when that's not known
     */
    describe (outlines, older, newer) {
        if (!older || !outlines.has(older.id) || !outlines.has(newer.id)) return null;
        try {
            return describeChanges(outlines.get(older.id), outlines.get(newer.id), {
                before: older.title,
                after: newer.title
            });
        } catch (error) {
            log.error(error);
            return null;
        }
    }

    handleModalError (error) {
        log.error('Version saver error', error);
        this.setState({
            error: errorText(error),
            isLoading: false,
            isSaving: false
        });
    }

    // ---- buttons in the dialog -----------------------------------------------

    async handleClickSave (note) {
        this.setState({isSaving: true, message: null});
        try {
            const {version, isNew} = await this.recorder.saveByHand(note);
            const name = versionName(version.number);
            const same = note ? 'your note is on that one' : 'you already have it';
            this.setState({
                message: isNew ?
                    `Saved as version ${name}.` :
                    `Nothing changed since version ${name}, so ${same}.`
            });
        } catch (error) {
            this.setState({message: errorText(error)});
        }
        this.setState({isSaving: false, shownProjectKey: null}, () => this.refresh());
    }

    async handleChangeNote (id, note) {
        try {
            await RestorePointAPI.setNote(id, note);
            await this.refresh();
        } catch (error) {
            this.handleModalError(error);
        }
    }

    async handleClickDelete (id) {
        try {
            await RestorePointAPI.deleteRestorePoint(id);
            this.recorder.forgetVersion(id);
            this.setState({message: null});
            await this.refresh();
        } catch (error) {
            this.handleModalError(error);
        }
    }

    async handleClickDeleteAll () {
        const {versions} = this.state;
        if (versions.length === 0) return;
        try {
            await RestorePointAPI.deleteAllRestorePoints(versions[0].project);
            versions.forEach(version => this.recorder.forgetVersion(version.id));
            this.setState({shownProjectKey: null, versions: [], message: null});
            await this.refresh();
        } catch (error) {
            this.handleModalError(error);
        }
    }

    async handleClickExport (id) {
        if (this.state.exportingIds.includes(id)) {
            return;
        }
        this.setState(oldState => ({
            exportingIds: [...oldState.exportingIds, id]
        }));
        try {
            const {title, number, blob} = await RestorePointAPI.exportRestorePoint(id);
            downloadBlob(`${title} ${versionName(number)}.sb3`, blob);
        } catch (error) {
            log.error(error);
            this.setState({message: `That version could not be downloaded: ${errorText(error)}`});
        }
        this.setState(oldState => ({
            exportingIds: oldState.exportingIds.filter(i => i !== id)
        }));
    }

    /**
     * @param {number} id the version to open
     * @param {boolean} withoutSaving go on when the project that's open can't be saved first
     * @returns {Promise<string|null>} why it couldn't be opened because of saving, or null.
     *     The dialog then asks whether to go on without saving.
     */
    async handleClickLoad (id, withoutSaving) {
        if (!this.props.isShowingProject) {
            // Loading a project now will break the state machine
            this.setState({message: 'A project is still loading. Wait a moment and try again.'});
            return null;
        }

        const loadingState = this.props.loadingState;
        // A posted project stays linked to its post, so "Save changes" still works.
        const {openProject} = getAccountState();
        this.props.onStartLoadingRestorePoint(loadingState);
        try {
            const {version, isSameProject} = await this.recorder.openVersion(id, {withoutSaving});
            if (isSameProject) {
                setAccountState({openProject});
            } else {
                this.props.onOpenedOtherProject(version.title);
            }
            this.finishLoading(true);
            this.props.onCloseModal();
        } catch (error) {
            log.error(error);
            this.finishLoading(false);
            if (error && error.saveFailed) return errorText(error);
            this.setState({message: `That version could not be opened: ${errorText(error)}`});
            this.refresh();
        }
        return null;
    }

    finishLoading (success) {
        this.props.onFinishLoadingRestorePoint(success, this.props.loadingState);
        setTimeout(() => {
            this.props.vm.renderer.draw();
            // Loading marks the project as saved, but the person's own file doesn't
            // have this version (or the edits that are still here if it failed).
            this.props.onProjectChanged();
        });
    }

    handleChangeInterval (interval) {
        this.recorder.setInterval(interval);
        this.setState({interval});
    }

    render () {
        if (this.props.isModalVisible) {
            const shownProjectKey = this.state.shownProjectKey || this.state.openProjectKey;
            return (
                <TWRestorePointModal
                    currentId={this.state.currentId}
                    currentNumber={this.state.currentNumber}
                    error={this.state.error}
                    exportingIds={this.state.exportingIds}
                    interval={this.state.interval}
                    isCopying={this.state.isCopying}
                    isLoading={this.state.isLoading}
                    isOpenProject={shownProjectKey === this.state.openProjectKey}
                    isSaving={this.state.isSaving}
                    isUntouched={this.state.isUntouched}
                    message={this.state.message}
                    nextNumber={this.state.nextNumber}
                    notCopied={this.state.notCopied}
                    openProjectKey={this.state.openProjectKey}
                    projects={this.state.projects}
                    projectTitle={this.props.projectTitle}
                    shownProjectKey={shownProjectKey}
                    totalSize={this.state.totalSize}
                    unsavedChanges={this.state.unsavedChanges}
                    versions={this.state.versions}
                    onChangeInterval={this.handleChangeInterval}
                    onChangeNote={this.handleChangeNote}
                    onClickDelete={this.handleClickDelete}
                    onClickDeleteAll={this.handleClickDeleteAll}
                    onClickExport={this.handleClickExport}
                    onClickLoad={this.handleClickLoad}
                    onClickSave={this.handleClickSave}
                    onClose={this.props.onCloseModal}
                    onSelectProject={this.handleSelectProject}
                />
            );
        }
        return null;
    }
}

TWRestorePointManager.propTypes = {
    intl: intlShape,
    projectTitle: PropTypes.string.isRequired,
    onStartCreatingRestorePoint: PropTypes.func.isRequired,
    onFinishCreatingRestorePoint: PropTypes.func.isRequired,
    onErrorCreatingRestorePoint: PropTypes.func.isRequired,
    onStartLoadingRestorePoint: PropTypes.func.isRequired,
    onFinishLoadingRestorePoint: PropTypes.func.isRequired,
    onOpenedOtherProject: PropTypes.func.isRequired,
    onProjectChanged: PropTypes.func.isRequired,
    onCloseModal: PropTypes.func.isRequired,
    loadingState: PropTypes.oneOf(LoadingStates).isRequired,
    isShowingProject: PropTypes.bool.isRequired,
    isModalVisible: PropTypes.bool.isRequired,
    hasEverEnteredEditor: PropTypes.bool.isRequired,
    vm: PropTypes.shape({
        on: PropTypes.func.isRequired,
        loadProject: PropTypes.func.isRequired,
        renderer: PropTypes.shape({
            draw: PropTypes.func.isRequired
        })
    }).isRequired
};

TWRestorePointManager.contextTypes = {
    // From react-redux's Provider
    store: PropTypes.shape({
        getState: PropTypes.func.isRequired
    })
};

const mapStateToProps = state => ({
    projectTitle: state.scratchGui.projectTitle,
    loadingState: state.scratchGui.projectState.loadingState,
    isShowingProject: getIsShowingProject(state.scratchGui.projectState.loadingState),
    isModalVisible: state.scratchGui.modals.restorePointModal,
    hasEverEnteredEditor: state.scratchGui.mode.hasEverEnteredEditor,
    vm: state.scratchGui.vm
});

const mapDispatchToProps = dispatch => ({
    onStartCreatingRestorePoint: () => dispatch(showStandardAlert('twCreatingRestorePoint')),
    onFinishCreatingRestorePoint: () => showAlertWithTimeout(dispatch, 'twRestorePointSuccess'),
    onErrorCreatingRestorePoint: () => showAlertWithTimeout(dispatch, 'twRestorePointError'),
    onStartLoadingRestorePoint: loadingState => {
        dispatch(openLoadingProject());
        dispatch(requestProjectUpload(loadingState));
    },
    onFinishLoadingRestorePoint: (success, loadingState) => {
        dispatch(onLoadedProject(loadingState, false, success));
        dispatch(closeLoadingProject());
    },
    onOpenedOtherProject: title => {
        dispatch(setProjectTitle(title));
        // Saving must not overwrite the file of the project that was open before.
        dispatch(setFileHandle(null));
    },
    onProjectChanged: () => dispatch(setProjectChanged()),
    onCloseModal: () => dispatch(closeRestorePointModal())
});

export default injectIntl(connect(
    mapStateToProps,
    mapDispatchToProps
)(TWRestorePointManager));
