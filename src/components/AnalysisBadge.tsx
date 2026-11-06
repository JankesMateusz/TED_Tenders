import React from 'react';
import { Tender } from '../types/Tender';
import { analysisBadge, AnalysisTone } from '../utils/analysis';
import styles from './Tenders.module.css';

const TONE_CLASS: Record<AnalysisTone, string> = {
    enter: styles.analysisBadgeEnter,
    check: styles.analysisBadgeCheck,
    skip: styles.analysisBadgeSkip,
    neutral: '',
    warn: styles.analysisBadgeWarn
};

/** Plakietka systemowa z wynikiem analizy dokumentacji (plan 12.2). Nic nie renderuje, gdy przetarg nie ma analizy. */
const AnalysisBadge: React.FC<{ tender: Tender }> = ({ tender }) => {
    const info = analysisBadge(tender);
    if (!info) return null;
    return (
        <span className={`${styles.analysisBadge} ${TONE_CLASS[info.tone]}`} title={info.title}>
            {info.text}
        </span>
    );
};

export default AnalysisBadge;
