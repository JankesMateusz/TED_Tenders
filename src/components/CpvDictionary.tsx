import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useCpvPreferences } from '../context/CpvPreferencesContext';
import { IT_CPV_CODES } from '../utils/cpvCodes';
import { getCpvNodeChoice } from '../utils/cpvPreferences';
import { CpvTree, CpvTreeNode, buildCpvTree, getAncestorNames, getBranchCoverage, searchCpv } from '../utils/cpvTree';
import styles from './CpvDictionary.module.css';

interface RowProps {
    entry: CpvTreeNode;
    tree: CpvTree;
    expanded: Set<string>;
    onToggleExpand: (node: string) => void;
    /** W wynikach wyszukiwania pokazujemy ścieżkę zamiast zagnieżdżenia i nie rozwijamy gałęzi. */
    showPath?: boolean;
}

const CpvRow: React.FC<RowProps> = ({ entry, tree, expanded, onToggleExpand, showPath }) => {
    const { preferences, matchesCpv, canEdit, setNodeChoice } = useCpvPreferences();
    const coverage = useMemo(() => getBranchCoverage(tree, entry.node, matchesCpv), [tree, entry.node, matchesCpv]);
    const choice = getCpvNodeChoice(preferences, entry.node);
    const isOpen = !showPath && expanded.has(entry.node);
    const hasChildren = entry.children.length > 0;
    const checkboxRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (checkboxRef.current) checkboxRef.current.indeterminate = coverage === 'some';
    }, [coverage]);

    return (
        <li>
            <div className={styles.row}>
                {!showPath && hasChildren ? (
                    <button
                        type="button"
                        className={styles.expand}
                        aria-expanded={isOpen}
                        aria-label={`${isOpen ? 'Zwiń' : 'Rozwiń'}: ${entry.name}`}
                        onClick={() => onToggleExpand(entry.node)}
                    >
                        {isOpen ? '▾' : '▸'}
                    </button>
                ) : (
                    <span className={styles.expandSpacer} />
                )}
                <input
                    ref={checkboxRef}
                    type="checkbox"
                    className={styles.checkbox}
                    checked={coverage === 'all'}
                    disabled={!canEdit}
                    aria-label={`${entry.code} ${entry.name}`}
                    onChange={() => setNodeChoice(entry.node, coverage === 'all' ? 'exclude' : 'include')}
                />
                <span className={styles.label}>
                    <span className={styles.name}>
                        {entry.name}
                        {IT_CPV_CODES[entry.code] && <span className={styles.badge}>domyślny IT</span>}
                        {choice !== 'inherit' && (
                            <span className={`${styles.badge} ${styles.badgeChanged}`}>
                                {choice === 'include' ? 'dodany' : 'odjęty'}
                            </span>
                        )}
                    </span>
                    <span className={styles.code}>{entry.code}</span>
                    {showPath && getAncestorNames(tree, entry.node).length > 0 && (
                        <span className={styles.path}>{getAncestorNames(tree, entry.node).join(' › ')}</span>
                    )}
                </span>
                {canEdit && choice !== 'inherit' && (
                    <button type="button" className={styles.undo} onClick={() => setNodeChoice(entry.node, 'inherit')}>
                        Cofnij
                    </button>
                )}
            </div>
            {isOpen && hasChildren && (
                <ul className={styles.children}>
                    {entry.children.map((child) => (
                        <CpvRow key={child} entry={tree.nodes.get(child)!} tree={tree} expanded={expanded} onToggleExpand={onToggleExpand} />
                    ))}
                </ul>
            )}
        </li>
    );
};

/** Słownik CPV: drzewo i wyszukiwarka z zaznaczaniem kodów, które zespół chce widzieć (domyślnie kody IT). */
const CpvDictionary: React.FC = () => {
    const { preferences, isCustomized, canEdit, lastChange, resetToDefault, error } = useCpvPreferences();
    const [tree, setTree] = useState<CpvTree | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);
    const [query, setQuery] = useState('');
    const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

    // Słownik (ok. 0,4 MB) ładujemy dopiero po otwarciu panelu, żeby nie powiększać głównej paczki
    useEffect(() => {
        let cancelled = false;
        import('../data/cpvDictionary.json')
            .then((module) => {
                if (!cancelled) setTree(buildCpvTree(module.default as Record<string, string>));
            })
            .catch((cause) => {
                console.error('Nie udało się wczytać słownika CPV:', cause);
                if (!cancelled) setLoadFailed(true);
            });
        return () => {
            cancelled = true;
        };
    }, []);

    const search = useMemo(() => (tree ? searchCpv(tree, query) : null), [tree, query]);

    const toggleExpand = (node: string) =>
        setExpanded((previous) => {
            const next = new Set(previous);
            if (!next.delete(node)) next.add(node);
            return next;
        });

    return (
        <section className={styles.section} aria-labelledby="cpv-dictionary-title">
            <h3 id="cpv-dictionary-title" style={{ margin: 0 }}>Słownik CPV</h3>
            <p className={styles.intro}>
                Zaznacz kody, które mają należeć do „Naszych CPV”. Lista jest wspólna dla całego zespołu. Domyślnie
                są to kody branży IT; można dodać lub odjąć pojedyncze kody albo całe gałęzie. Wybór dla gałęzi nadpisuje wcześniejsze wyjątki w jej wnętrzu.
            </p>
            {!canEdit && <p className={styles.hint}>Listę edytuje administrator. Możesz ją przeglądać.</p>}
            {error && <p className={styles.error} role="alert">{error}</p>}
            <div className={styles.summary}>
                <span>
                    Zmiany względem domyślnych: dodane {preferences.added.length}, odjęte {preferences.removed.length}
                </span>
                <button type="button" className={styles.undo} disabled={!isCustomized || !canEdit} onClick={resetToDefault}>
                    Przywróć domyślne
                </button>
            </div>
            {lastChange && (
                <p className={styles.hint}>
                    Ostatnia zmiana: {lastChange.email}, {lastChange.at.toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' })}
                </p>
            )}
            <input
                type="search"
                className={styles.search}
                placeholder="Szukaj po kodzie lub nazwie, np. 4523 albo serwery"
                aria-label="Szukaj w słowniku CPV"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
            />
            {loadFailed && <p className={styles.error} role="alert">Nie udało się wczytać słownika CPV.</p>}
            {!tree && !loadFailed && <p className={styles.hint} role="status">Wczytywanie słownika…</p>}
            {tree && search && query.trim() !== '' ? (
                <>
                    {search.nodes.length === 0 && <p className={styles.hint}>Brak wyników.</p>}
                    <ul className={styles.list}>
                        {search.nodes.map((entry) => (
                            <CpvRow key={entry.node} entry={entry} tree={tree} expanded={expanded} onToggleExpand={toggleExpand} showPath />
                        ))}
                    </ul>
                    {search.truncated && <p className={styles.hint}>Pokazano pierwsze wyniki. Zawęź wyszukiwanie.</p>}
                </>
            ) : (
                tree && (
                    <ul className={styles.list}>
                        {tree.roots.map((root) => (
                            <CpvRow key={root} entry={tree.nodes.get(root)!} tree={tree} expanded={expanded} onToggleExpand={toggleExpand} />
                        ))}
                    </ul>
                )
            )}
        </section>
    );
};

export default CpvDictionary;
