import { toCpvNode } from './cpvMatcher';

export interface CpvTreeNode {
    /** Identyfikator węzła: kod bez końcowych zer (np. "3021"); taki sam jak wpis w preferencjach. */
    node: string;
    /** Pełny kod 8-cyfrowy (bez cyfry kontrolnej). */
    code: string;
    name: string;
    parent: string | null;
    children: string[];
    /** Nazwa bez wielkich liter i znaków diakrytycznych, do wyszukiwania. */
    searchText: string;
}

export interface CpvTree {
    nodes: Map<string, CpvTreeNode>;
    /** Działy (najwyższy poziom), posortowane po kodzie. */
    roots: string[];
}

export const normalizeSearchText = (text: string): string =>
    text
        .toLowerCase()
        .replace(/ł/g, 'l')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');

/** Hierarchię CPV wyprowadzamy z samych kodów: rodzicem jest najdłuższy inny węzeł będący prefiksem. */
export const buildCpvTree = (dictionary: Record<string, string>): CpvTree => {
    const nodes = new Map<string, CpvTreeNode>();
    const codes = Object.keys(dictionary).sort();
    for (const code of codes) {
        const node = toCpvNode(code);
        if (!node) continue;
        nodes.set(node, { node, code, name: dictionary[code], parent: null, children: [], searchText: normalizeSearchText(dictionary[code]) });
    }
    const roots: string[] = [];
    Array.from(nodes.values()).forEach((entry) => {
        for (let length = entry.node.length - 1; length >= 2; length--) {
            const candidate = entry.node.slice(0, length);
            if (nodes.has(candidate)) {
                entry.parent = candidate;
                break;
            }
        }
        if (entry.parent) nodes.get(entry.parent)!.children.push(entry.node);
        else roots.push(entry.node);
    });
    return { nodes, roots };
};

/** Czy wszystkie, część czy żaden z kodów gałęzi (węzeł i potomkowie) mieści się w „naszych CPV”. */
export const getBranchCoverage = (
    tree: CpvTree,
    node: string,
    matchesCpv: (code: string) => boolean
): 'all' | 'some' | 'none' => {
    let included = 0;
    let total = 0;
    const stack = [node];
    while (stack.length > 0) {
        const entry = tree.nodes.get(stack.pop()!);
        if (!entry) continue;
        total++;
        if (matchesCpv(entry.code)) included++;
        stack.push(...entry.children);
    }
    if (total === 0 || included === 0) return 'none';
    return included === total ? 'all' : 'some';
};

export interface CpvSearchResult {
    nodes: CpvTreeNode[];
    /** Czy wyników jest więcej, niż zwrócono. */
    truncated: boolean;
}

/** Zapytanie z samych cyfr szuka po początku kodu; inaczej każde słowo musi występować w nazwie. */
export const searchCpv = (tree: CpvTree, query: string, limit = 100): CpvSearchResult => {
    const trimmed = query.trim();
    if (!trimmed) return { nodes: [], truncated: false };
    const digits = trimmed.replace(/[\s-]/g, '');
    const isCodeQuery = /^\d+$/.test(digits);
    const words = normalizeSearchText(trimmed).split(/\s+/).filter(Boolean);
    const found: CpvTreeNode[] = [];
    let truncated = false;
    const all = Array.from(tree.nodes.values());
    for (const entry of all) {
        const matches = isCodeQuery ? entry.code.startsWith(digits) : words.every((word) => entry.searchText.includes(word));
        if (!matches) continue;
        if (found.length >= limit) {
            truncated = true;
            break;
        }
        found.push(entry);
    }
    return { nodes: found, truncated };
};

/** Nazwy przodków od działu do rodzica, np. do pokazania ścieżki przy wynikach wyszukiwania. */
export const getAncestorNames = (tree: CpvTree, node: string): string[] => {
    const names: string[] = [];
    let current = tree.nodes.get(node)?.parent ?? null;
    while (current) {
        const entry = tree.nodes.get(current);
        if (!entry) break;
        names.unshift(entry.name);
        current = entry.parent;
    }
    return names;
};
