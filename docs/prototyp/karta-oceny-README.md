# Karta oceny przetargu: szkice kierunków (2026-11-30)

Trzy szkice HTML okna oceny przetargu (`AssessmentDialog`). Otwórz plik w przeglądarce; przyciski „Motyw” i „Wąski ekran” w prawym górnym rogu przełączają motyw jasny/ciemny i podgląd telefonu (parametry adresu: `?theme=dark`, `?narrow=1`).

| Szkic | Pomysł |
|---|---|
| `karta-oceny-A-wpis.html` | Jedna kolumna jak karta przetargu, pozycje jako rozwijane wiersze |
| `karta-oceny-B-dwie-kolumny.html` | **Wybrany.** Lewa kolumna: werdykt, decyzja (status), ocena modelu. Prawa: tabela pozycji z cytatami, ostrzeżenia, pliki |
| `karta-oceny-C-zakladki.html` | Werdykt w nagłówku, treść w zakładkach, decyzja w stałej stopce |

Wspólne: `karta-oceny-base.css` (tokeny z `src/styles/theme.css`, te same nazwy i wartości) i `karta-oceny-base.js` (sprite ikon, przełączniki).

## Decyzja

Wybrany kierunek **B**: decyzja człowieka leży obok werdyktu systemu, a materiał dowodowy przewija się osobno. Na wąskim ekranie układ składa się w jedną kolumnę (werdykt i decyzja na górze). Wdrożony w aplikacji w commicie `1c52312` (`src/components/AssessmentDialog.tsx`, `AnalysisFeedback.tsx`, hook `src/hooks/useAnalysisFeedback.ts`).

Odstępstwa wdrożenia od szkicu: baner „Dokumentacja zmieniła się po ocenie” zostaje w prawej kolumnie (niesie listę plików i akcję), pliki w tabeli zamiast dwóch list, pełne etykiety statusów (lewa kolumna 360 px), podpisy liczb po złożeniu tabeli w listę na wąskim ekranie.

## Uwagi

- Szkice to statyczny HTML z wymyślonymi danymi, nie są częścią aplikacji i nie są aktualizowane razem z nią. Źródłem prawdy jest kod w `src/`.
- Szkice używają container queries, żeby dało się podejrzeć wąski ekran w jednym oknie; aplikacja używa media queries z progami 760 / 640 px.
- Kontrolki wewnątrz wierszy (oceny pozycji, segmenty) mają 36 px (44 px na ekranach dotykowych) zamiast 40 px z `DESIGN.md`: świadome odstępstwo dla gęstych wierszy.
