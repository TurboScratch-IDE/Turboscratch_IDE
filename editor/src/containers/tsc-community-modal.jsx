import PropTypes from 'prop-types';
import React from 'react';
import {connect} from 'react-redux';
import CommunityModalComponent from '../components/tsc-community/community-modal.jsx';
import {closeCommunityModal} from '../reducers/modals';
import {getIsShowingProject, getIsShowingWithId} from '../reducers/project-state';
import {setProjectTitle} from '../reducers/project-title';

const TSCCommunityModal = props => (
    <CommunityModalComponent
        vm={props.vm}
        otherProjectOpen={props.otherProjectOpen}
        projectReady={props.projectReady}
        projectTitle={props.projectTitle}
        onClose={props.onClose}
        onSetProjectTitle={props.onSetProjectTitle}
    />
);

TSCCommunityModal.propTypes = {
    onClose: PropTypes.func.isRequired,
    onSetProjectTitle: PropTypes.func.isRequired,
    otherProjectOpen: PropTypes.bool,
    projectReady: PropTypes.bool,
    projectTitle: PropTypes.string,
    vm: PropTypes.object.isRequired
};

const mapStateToProps = state => ({
    // A shared project link waits for the editor's own first project, and
    // gives way to a project TurboWarp loaded by its number (#123).
    otherProjectOpen: getIsShowingWithId(state.scratchGui.projectState.loadingState),
    projectReady: getIsShowingProject(state.scratchGui.projectState.loadingState),
    projectTitle: state.scratchGui.projectTitle,
    vm: state.scratchGui.vm
});

const mapDispatchToProps = dispatch => ({
    onClose: () => dispatch(closeCommunityModal()),
    onSetProjectTitle: title => dispatch(setProjectTitle(title))
});

export default connect(
    mapStateToProps,
    mapDispatchToProps
)(TSCCommunityModal);
