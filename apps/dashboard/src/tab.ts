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

export function tabPlace(name: string): void {
  place = name;
  show();
}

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
