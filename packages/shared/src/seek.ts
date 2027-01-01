export function seek(
  kind: 'press' | 'type' | 'see' | 'mark',
  name: string,
  near?: string,
  turn = true,
): Element | null {
  const now = inSight();
  if (now || !turn) return now;
  for (const pane of document.querySelectorAll<HTMLElement>('[data-pane][hidden]')) {
    const shut = [
      pane,
      ...[...document.querySelectorAll<HTMLElement>('[data-pane][hidden]')].filter(
        (p) => p !== pane && p.contains(pane),
      ),
    ];
    for (const p of shut) p.hidden = false;
    const found = inSight();
    for (const p of shut) p.hidden = true;
    if (!found || !pane.contains(found)) continue;
    for (const p of shut) p.dispatchEvent(new CustomEvent('rt:pane', { bubbles: true, detail: p.dataset.pane }));
    return found;
  }
  return null;

  function inSight(): Element | null {
    const plain = (s: string | null | undefined) =>
      (s ?? '')
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/[\u201c\u201d]/g, '"')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
    const want = plain(name);
    const shown = (e: Element) => {
      const r = e.getBoundingClientRect();
      return (
        r.width > 1 &&
        r.height > 1 &&
        getComputedStyle(e).visibility !== 'hidden' &&
        !e.closest('[aria-hidden="true"],[inert],[data-guide-ring]')
      );
    };
    if (kind === 'mark') return [...document.querySelectorAll(`[data-guide="${name}"]`)].find(shown) ?? null;
    const lines = (e: Element) => (e as HTMLElement).innerText?.split('\n').map(plain).filter(Boolean) ?? [];
    const names = (e: Element): string[] => {
      if (kind === 'type') {
        const box = e as HTMLInputElement;
        return [
          plain(e.getAttribute('aria-label')),
          ...[...(box.labels ?? [])].flatMap((l) => [plain(l.innerText), lines(l)[0] ?? '']),
          plain(box.placeholder),
          plain((e.closest('label') as HTMLElement | null)?.innerText),
        ];
      }
      return [
        plain(e.getAttribute('aria-label')),
        plain((e as HTMLElement).innerText),
        lines(e)[0] ?? '',
        plain(e.getAttribute('title')),
      ];
    };
    const kinds = {
      press: 'button,a,[role=button],[role=tab],[role=switch],[role=menuitem],[role=radio],summary',
      type: 'input,textarea,select,[role=combobox]',
      see: 'h1,h2,h3,h4,[role=heading],legend,label,dt,th',
    };
    const boxes = [...document.querySelectorAll('[role=dialog]')].filter(shown);
    let root = boxes.at(-1) ?? document.body;
    if (near) {
      const head = [...root.querySelectorAll(kinds.see)].find(
        (e) => shown(e) && plain((e as HTMLElement).innerText).startsWith(plain(near)),
      );
      if (!head) return null;
      root = head.closest('section,article,.card,form') ?? head.parentElement!;
    }
    const look = (list: Element[]) => {
      let best: Element | null = null;
      let rank = 9;
      for (let e of list) {
        if (!shown(e)) {
          const cover = e.closest('[aria-hidden="true"]')?.nextElementSibling;
          if (!cover || cover.tagName !== 'BUTTON' || !shown(cover) || !names(e).includes(want)) continue;
          if (rank > 2) [best, rank] = [cover, 2];
          continue;
        }
        const [label = '', ...rest] = names(e);
        const all = [label, ...rest].filter(Boolean);
        const at = all.includes(want)
          ? 0
          : all.some((n) => n.startsWith(want) && !/[\p{L}\p{N}]/u.test(n[want.length] ?? ' '))
            ? 1
            : 9;
        if (at < rank) [best, rank] = [e, at];
      }
      return best;
    };
    const found = look([...root.querySelectorAll(kinds[kind])]);
    if (found || kind !== 'see') return found;
    const said = [...root.querySelectorAll('*')].filter(
      (e) => shown(e) && plain((e as HTMLElement).innerText).includes(want),
    );
    return said.at(-1) ?? null;
  }
}
