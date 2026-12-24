/* eslint-disable react/jsx-no-bind, react/prop-types, no-alert, valid-jsdoc */
/**
 * What people reported. Only for the owners of the server (the accounts in
 * its ADMIN_NICKNAMES setting).
 */
import React from 'react';
import {api} from '../../lib/tsc-community/api';
import {ErrorBox, Loading, timeAgo, useAction, useLoad} from './community-ui.jsx';
import styles from './community-modal.css';
import social from './social.css';

const KINDS = {project: 'Project', user: 'Person', code: 'Shared code', jam: 'Jam'};

const Reports = ({onCode, onJam, onPerson, onProject}) => {
    const list = useLoad(() => api.reports(), []);
    const action = useAction();
    const reports = list.data ? list.data.reports : [];
    return (
        <div>
            <h2 className={styles.heading}>{'Reports'}</h2>
            <p className={styles.hint}>
                {'Only you see this. You can delete any project, shared code or jam that isn\'t OK.'}
            </p>
            <ErrorBox error={list.error || action.error} />
            {list.loading && !list.data && <Loading />}
            <ul className={styles.list}>
                {reports.map(report => (
                    <li
                        key={report.id}
                        className={styles.card}
                    >
                        <div className={styles.cardMain}>
                            <div className={styles.cardTitle}>
                                {`${KINDS[report.kind] || report.kind} `}
                                {report.kind === 'user' ? report.target : `#${report.target}`}
                            </div>
                            <div className={styles.cardMeta}>
                                {`reported by ${report.reporter} · ${timeAgo(report.createdAt)}`}
                            </div>
                            <div className={social.reason}>{report.reason}</div>
                        </div>
                        <div className={styles.cardActions}>
                            {report.kind === 'user' && (
                                <button
                                    type="button"
                                    className={styles.secondaryButton}
                                    onClick={() => onPerson(report.target)}
                                >
                                    {'Look at profile'}
                                </button>
                            )}
                            {report.kind === 'code' && (
                                <React.Fragment>
                                    <button
                                        type="button"
                                        className={styles.secondaryButton}
                                        disabled={action.busy}
                                        onClick={() => onCode(Number(report.target))}
                                    >
                                        {'Look at code'}
                                    </button>
                                    <button
                                        type="button"
                                        className={styles.secondaryButton}
                                        disabled={action.busy}
                                        onClick={() => {
                                            if (confirm('Delete this code for everyone? This cannot be undone.')) {
                                                action.run(() => api.deleteCode(report.target), list.reload);
                                            }
                                        }}
                                    >
                                        {'Delete code'}
                                    </button>
                                </React.Fragment>
                            )}
                            {report.kind === 'jam' && (
                                <button
                                    type="button"
                                    className={styles.secondaryButton}
                                    onClick={() => onJam(Number(report.target))}
                                >
                                    {'Look at jam'}
                                </button>
                            )}
                            {report.kind === 'project' && (
                                <React.Fragment>
                                    <button
                                        type="button"
                                        className={styles.secondaryButton}
                                        disabled={action.busy}
                                        onClick={() => action.run(async () => {
                                            const {project} = await api.project(Number(report.target));
                                            await onProject(project);
                                        })}
                                    >
                                        {'Open'}
                                    </button>
                                    <button
                                        type="button"
                                        className={styles.secondaryButton}
                                        disabled={action.busy}
                                        onClick={() => {
                                            if (confirm('Delete this project for everyone? This cannot be undone.')) {
                                                action.run(() => api.deleteProject(report.target), list.reload);
                                            }
                                        }}
                                    >
                                        {'Delete project'}
                                    </button>
                                </React.Fragment>
                            )}
                            <button
                                type="button"
                                className={styles.secondaryButton}
                                disabled={action.busy}
                                onClick={() => action.run(() => api.finishReport(report.id), list.reload)}
                            >
                                {'Done'}
                            </button>
                        </div>
                    </li>
                ))}
            </ul>
            {list.data && reports.length === 0 && (
                <div className={styles.empty}>{'No reports. Everything is fine!'}</div>
            )}
        </div>
    );
};

export default Reports;
