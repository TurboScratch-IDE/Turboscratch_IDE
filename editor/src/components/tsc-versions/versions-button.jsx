/* eslint-disable react/jsx-no-bind, valid-jsdoc */
import PropTypes from 'prop-types';
import React from 'react';
import versionsIcon from './versions-icon.svg';

/**
 * The "Versions" menu bar button. It opens the version saver: every saved
 * version of the project, to go back to when something went wrong.
 */
const VersionsButton = ({className, labelClassName, onClick}) => (
    <div
        aria-label="Versions"
        className={className}
        role="button"
        tabIndex={0}
        title="Version saver: go back to how your project was before"
        onClick={onClick}
        onKeyDown={e => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onClick();
            }
        }}
    >
        <img
            alt=""
            src={versionsIcon}
            draggable={false}
            width={20}
            height={20}
        />
        <span className={labelClassName}>{'Versions'}</span>
    </div>
);

VersionsButton.propTypes = {
    className: PropTypes.string,
    labelClassName: PropTypes.string,
    onClick: PropTypes.func.isRequired
};

export default VersionsButton;
