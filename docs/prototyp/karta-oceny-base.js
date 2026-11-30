// Wspólny kod szkiców karty oceny: sprite ikon (rysowane SVG, jedna grubość kreski), przełącznik motywu i szerokości okna.
(function () {
    var icons = {
        check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
        x: '<path d="M6 6l12 12M18 6L6 18"/>',
        alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17v.01"/>',
        ext: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5"/>',
        file: '<path d="M7 3h7l5 5v12a1 1 0 01-1 1H7a1 1 0 01-1-1V4a1 1 0 011-1z"/><path d="M14 3v5h5"/>',
        pencil: '<path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/>',
        help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 114 2c-.8.6-1.5 1-1.5 2M12 17v.01"/>',
        copy: '<path d="M9 9h10v11H9z"/><path d="M5 15V4h10"/>',
        refresh: '<path d="M20 11a8 8 0 10-2.3 5.7"/><path d="M20 4v7h-7"/>',
        clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
        chev: '<path d="M6 9l6 6 6-6"/>',
        minus: '<circle cx="12" cy="12" r="9"/><path d="M8 12h8"/>',
        hash: '<path d="M5 9h14M5 15h14M10 4L8 20M16 4l-2 16"/>',
        sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6L7 7M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4"/>',
        moon: '<path d="M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z"/>',
        phone: '<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 18h2"/>'
    };
    var sprite = '<svg width="0" height="0" style="position:absolute" aria-hidden="true">' + Object.keys(icons).map(function (name) {
        return '<symbol id="i-' + name + '" viewBox="0 0 24 24">' + icons[name] + '</symbol>';
    }).join('') + '</svg>';
    document.body.insertAdjacentHTML('afterbegin', sprite);

    var dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var query = new URLSearchParams(location.search);
    if (query.get('theme')) dark = query.get('theme') === 'dark';
    document.body.setAttribute('data-theme', dark ? 'dark' : 'light');

    setTimeout(function () { document.body.classList.add('ready'); }, 60);

    var themeBtn = document.getElementById('toggle-theme');
    if (themeBtn) themeBtn.addEventListener('click', function () {
        var next = document.body.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
        document.body.setAttribute('data-theme', next);
        themeBtn.setAttribute('aria-pressed', String(next === 'dark'));
    });
    if (query.get('narrow')) document.querySelector('.dialog').classList.add('narrow');
    var widthBtn = document.getElementById('toggle-width');
    if (widthBtn) widthBtn.addEventListener('click', function () {
        var narrow = document.querySelector('.dialog').classList.toggle('narrow');
        widthBtn.setAttribute('aria-pressed', String(narrow));
    });

    // Grupy przycisków z aria-pressed: pojedynczy wybór (ponowne kliknięcie cofa), jak w oknie oceny
    document.querySelectorAll('[data-single]').forEach(function (group) {
        group.addEventListener('click', function (event) {
            var btn = event.target.closest('button');
            if (!btn || !group.contains(btn)) return;
            var wasOn = btn.getAttribute('aria-pressed') === 'true';
            group.querySelectorAll('button').forEach(function (other) { other.setAttribute('aria-pressed', 'false'); });
            btn.setAttribute('aria-pressed', String(!wasOn));
        });
    });
})();
