import React, { useRef, useState } from 'react';
import { validateUploadSelection } from '../utils/analysisUpload';
import { uploadAndAnalyze } from '../utils/tendersApi';
import styles from './Tenders.module.css';

type Props = {
    docId: string;
    disabled?: boolean;
    disabledTitle?: string;
};

/** Komunikat błędu z serwera (po polsku) albo ogólny, gdy błąd nie pochodzi z naszej funkcji. */
const errorMessage = (error: unknown): string => {
    const failure = error as { code?: string; message?: string };
    if (failure?.code?.startsWith('functions/') && failure.message) return failure.message;
    if (failure?.code === 'storage/unauthorized') return 'Brak uprawnień do wgrywania plików';
    return 'Nie udało się wgrać plików';
};

/**
 * Ręczne wgranie dokumentacji do analizy (TT-12): platformy zabraniają automatycznego pobierania, więc człowiek
 * pobiera pliki sam i wskazuje je tutaj. Plik ZIP może zostać wgrany jak każdy inny, silnik rozpakowuje archiwa.
 */
const UploadAnalysisButton: React.FC<Props> = ({ docId, disabled = false, disabledTitle }) => {
    const filesInput = useRef<HTMLInputElement>(null);
    const folderInput = useRef<HTMLInputElement>(null);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<string | null>(null);

    const handle = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(event.target.files ?? []);
        event.target.value = ''; // pozwala wybrać te same pliki ponownie
        const problem = validateUploadSelection(files);
        if (problem) {
            setMessage(problem);
            return;
        }
        setBusy(true);
        setMessage(null);
        try {
            const result = await uploadAndAnalyze(docId, files, (done, total) => setMessage(`Wgrywam ${done}/${total}…`));
            setMessage(result.state === 'already-running' ? 'Analiza już trwa' : null);
        } catch (error) {
            setMessage(errorMessage(error));
        } finally {
            setBusy(false);
        }
    };

    const off = disabled || busy;
    return (
        <>
            <button
                type="button"
                className={styles.analysisButton}
                onClick={() => filesInput.current?.click()}
                disabled={off}
                title={disabled ? disabledTitle : 'Wskaż pobrane pliki dokumentacji (także ZIP) i oceń je'}
            >
                Wgraj pliki
            </button>
            <button
                type="button"
                className={styles.analysisButton}
                onClick={() => folderInput.current?.click()}
                disabled={off}
                title={disabled ? disabledTitle : 'Wskaż cały folder z dokumentacją (zachowa podfoldery, np. części)'}
            >
                Wgraj folder
            </button>
            <input ref={filesInput} type="file" multiple hidden onChange={handle} aria-label="Pliki dokumentacji" />
            <input
                ref={folderInput}
                type="file"
                hidden
                onChange={handle}
                aria-label="Folder z dokumentacją"
                {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
            />
            {message && <span className={styles.systemBadge} role="status">{message}</span>}
        </>
    );
};

export default UploadAnalysisButton;
