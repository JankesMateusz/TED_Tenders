/** Czerwona kropka na ikonie karty przeglądarki; `false` przywraca zwykłą ikonę. */
let original: string | null = null;
let wanted = false;

export const setFaviconBadge = (visible: boolean): void => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) return;
    original ??= link.href;
    wanted = visible;
    if (!visible) {
        link.href = original;
        return;
    }
    const image = new Image();
    image.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 32;
        const ctx = canvas.getContext('2d');
        // Licznik mógł zniknąć, zanim ikona się wczytała
        if (!ctx || !wanted) return;
        ctx.drawImage(image, 0, 0, 32, 32);
        ctx.fillStyle = '#dc2626';
        ctx.beginPath();
        ctx.arc(23, 9, 9, 0, 2 * Math.PI);
        ctx.fill();
        link.href = canvas.toDataURL('image/png');
    };
    image.src = original;
};
