/**
 * Krótki sygnał nowego komentarza (Web Audio, bez pliku dźwiękowego). Przeglądarka pozwala grać dopiero po
 * pierwszym kliknięciu lub naciśnięciu klawisza na stronie.
 */
const MUTED_KEY = 'commentSoundMuted';
const PLAYED_KEY = 'commentSoundPlayed';

let context: AudioContext | null = null;

export const isSoundMuted = (): boolean => localStorage.getItem(MUTED_KEY) === 'true';

export const setSoundMuted = (muted: boolean): void => localStorage.setItem(MUTED_KEY, String(muted));

/** Odblokowuje dźwięk przy pierwszej interakcji; zwraca funkcję odpinającą nasłuch. */
export const unlockSoundOnInteraction = (): (() => void) => {
    const unlock = () => {
        if (!window.AudioContext) return;
        context ??= new AudioContext();
        context.resume().catch(() => undefined);
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    return () => {
        window.removeEventListener('pointerdown', unlock);
        window.removeEventListener('keydown', unlock);
    };
};

const beep = (audio: AudioContext): void => {
    const gain = audio.createGain();
    gain.connect(audio.destination);
    gain.gain.setValueAtTime(0.0001, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.15, audio.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.35);
    const oscillator = audio.createOscillator();
    oscillator.frequency.setValueAtTime(880, audio.currentTime);
    oscillator.frequency.setValueAtTime(1175, audio.currentTime + 0.12);
    oscillator.connect(gain);
    oscillator.start();
    oscillator.stop(audio.currentTime + 0.36);
};

/** Gra sygnał dla komentarza tylko w jednej z otwartych kart: pierwsza, która może grać, zapisuje jego id. */
export const playCommentSound = (commentId: string): void => {
    const play = () => {
        if (isSoundMuted() || context?.state !== 'running' || localStorage.getItem(PLAYED_KEY) === commentId) return;
        localStorage.setItem(PLAYED_KEY, commentId);
        beep(context);
    };
    // Blokada między kartami, żeby dwie nie zagrały jednocześnie (starsze przeglądarki: bez blokady)
    const locks = (navigator as any).locks;
    if (locks) locks.request('comment-sound', play);
    else play();
};
