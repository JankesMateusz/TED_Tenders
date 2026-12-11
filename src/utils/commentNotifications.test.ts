import { isUnread, othersComments, titleWithCount } from './commentNotifications';

const comment = (id: string, authorUid: string, time: number) =>
    ({ id, tenderId: 't', text: 'x', authorUid, authorEmail: 'a@b.pl', createdAt: new Date(time) });

it('pomija własne komentarze i sortuje od najnowszego', () => {
    const result = othersComments([comment('1', 'inny', 1), comment('2', 'ja', 2), comment('3', 'inny', 3)], 'ja');
    expect(result.map((c) => c.id)).toEqual(['3', '1']);
});

it('nieprzeczytane to nowsze niż ostatnie otwarcie dzwonka', () => {
    expect(isUnread(comment('1', 'inny', 5), new Date(4))).toBe(true);
    expect(isUnread(comment('1', 'inny', 4), new Date(4))).toBe(false);
    expect(isUnread(comment('1', 'inny', 5), null)).toBe(false);
});

it('dopisuje liczbę do tytułu karty', () => {
    expect(titleWithCount('Zamówienia TED', 2)).toBe('(2) Zamówienia TED');
    expect(titleWithCount('Zamówienia TED', 0)).toBe('Zamówienia TED');
});
