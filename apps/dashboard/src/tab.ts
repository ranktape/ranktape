/**
 * The name on the browser tab. Normally it says where you are. While the tab is in the background and
 * something worth coming back for happens (a sale, a visitor an AI sent), it says that instead, first, where
 * a narrow tab still shows it: "$29 sale · Dashboard · acme.com". Back on the tab, it says where you are
 * again.
 */

/** What the tab says: the news first (with how many, when more than one), then the place. */
export function tabText(place: string, news: string, count: number): string {
  if (!news || count < 1) return place;
  return `${count > 1 ? `(${count > 99 ? '99+' : count}) ` : ''}${news} · ${place}`;
}

let place = typeof document === 'undefined' ? '' : document.title;
let news = '';
let count = 0;

const show = (): void => {
  document.title = tabText(place, news, count);
};

/** Where the person is now. */
export function tabPlace(name: string): void {
  place = name;
  show();
}

/** Something happened. Said on the tab only while nobody is looking at it. Says whether it was. */
export function tabNews(text: string): boolean {
  if (document.visibilityState !== 'hidden') return false;
  news = text;
  count++;
  show();
  return true;
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !count) return;
    news = '';
    count = 0;
    show();
  });
}
