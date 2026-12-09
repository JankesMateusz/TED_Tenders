import React from 'react';

const PATHS = {
    check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
    x: <path d="M6 6l12 12M18 6L6 18" />,
    hash: <path d="M5 9h14M5 15h14M10 4L8 20M16 4l-2 16" />,
    alert: (
        <>
            <path d="M12 4l9 16H3z" />
            <path d="M12 10v4M12 17v.01" />
        </>
    ),
    minus: (
        <>
            <circle cx="12" cy="12" r="9" />
            <path d="M8 12h8" />
        </>
    ),
    copy: (
        <>
            <path d="M9 9h10v11H9z" />
            <path d="M5 15V4h10" />
        </>
    ),
    clock: (
        <>
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3 2" />
        </>
    ),
    refresh: (
        <>
            <path d="M20 11a8 8 0 1 0-2.3 5.7" />
            <path d="M20 4v7h-7" />
        </>
    ),
} as const;

export type IconName = keyof typeof PATHS;

/** Ikony rysowane w jednym obrysie (grubość 1.75); kolor bierze z tekstu. Statusy mają własne `StatusIcon`. */
const Icon: React.FC<{ name: IconName; size?: number; className?: string }> = ({ name, size = 16, className }) => (
    <svg
        viewBox="0 0 24 24"
        width={size}
        height={size}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
        aria-hidden="true"
        focusable="false"
    >
        {PATHS[name]}
    </svg>
);

export default Icon;
