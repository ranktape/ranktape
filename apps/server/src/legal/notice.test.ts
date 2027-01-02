import { expect, test } from 'bun:test';
import { FOR_VISITORS, indiaNotice, noticeHtml, noticeText, SWITCH } from './notice';
import { KEPT, NEVER } from './seen';

/**
 * The visitor notice for India's data rules (notice.ts) says what the code keeps, no more and no less: its
 * lines come from KEPT, the list seen.test.ts holds to the real tables.
 */
const base = {
  site: 'shop.example.in',
  owner: 'Acme Store',
  contact: 'privacy@shop.example.in',
  recordings: false,
  privatePages: false,
  payments: false,
  date: '22 December 2026',
};

test('every kept thing has a sentence for visitors: a new one fails here until the notice says it', () => {
  for (const k of KEPT) expect(k.id in FOR_VISITORS, `"${k.id}" needs a line in FOR_VISITORS`).toBe(true);
  for (const id of Object.keys(FOR_VISITORS))
    expect(
      KEPT.some((k) => k.id === id),
      `"${id}" is no longer kept`,
    ).toBe(true);
});

test('on a site with everything on, each kept thing is one line of "What is collected", in the same order', () => {
  const n = indiaNotice({ ...base, recordings: true, privatePages: true, payments: true, posthog: true });
  const collected = n.parts.find((p) => p.heading === 'What is collected')!.lines;
  const said = KEPT.filter((k) => FOR_VISITORS[k.id]);
  expect(collected.length).toBe(said.length);
  expect(collected[0]).toStartWith('A recording of how you used a page');
});

test('the PostHog id is named only on a site that connected PostHog', () => {
  expect(noticeText(indiaNotice(base))).not.toContain('PostHog');
  expect(noticeText(indiaNotice({ ...base, posthog: true }))).toContain('the id PostHog gave your browser');
});

test("a site without recordings, private pages or payments doesn't claim them", () => {
  const n = noticeText(indiaNotice(base));
  expect(n).not.toContain('recording');
  expect(n).not.toContain('private pages');
  expect(n).not.toContain('If you buy');
  // Signing in stays: any site's script can send who signed in.
  expect(n).toContain('If you sign in');
  const all = noticeText(indiaNotice({ ...base, recordings: true, privatePages: true, payments: true }));
  for (const words of [
    'A recording of how you used a page',
    "If you open one of shop.example.in's private pages",
    'If you buy',
    'Recordings, what a recording belongs to: 30 days.',
  ])
    expect(all).toContain(words);
});

test('how long each thing is kept comes from the same list as the tables, never typed twice', () => {
  const lines = indiaNotice({ ...base, recordings: true, privatePages: true }).parts.find(
    (p) => p.heading === 'Where and how long',
  )!.lines;
  for (const k of KEPT.filter((k) => k.days))
    expect(
      lines.some(
        (l) =>
          l.toLowerCase().includes(FOR_VISITORS[k.id]!.name.replace('{owner}', base.owner.toLowerCase())) &&
          l.includes(`${k.days} days`),
      ),
      k.id,
    ).toBe(true);
  expect(lines.at(-1)).toBe('Everything else: until Acme Store deletes it.');
});

test('it has what the Act and Rule 3 ask for: what and why, what it enables, a way to say no, rights, the Board', () => {
  const t = noticeText(indiaNotice(base));
  for (const h of ['What is collected', 'Why', 'What it makes possible', 'Your choice', 'Your rights', 'Complaints'])
    expect(t).toContain(`\n${h}\n`);
  expect(t).toContain('Data Protection Board of India');
  expect(t).toContain('write to privacy@shop.example.in');
  expect(t).toContain('Stop counting my visits');
  // Everything we never keep is said, in the visitor's words.
  expect(NEVER.length).toBe(5);
  expect(t).toContain(
    'Your IP address, the full description your browser sends of itself, what you type or copy, cookies, your name, unless you sign in and shop.example.in sends it.',
  );
});

test("what the owner types can't break the page it is pasted into", () => {
  const html = noticeHtml(
    indiaNotice({ ...base, owner: '<img src=x onerror=alert(1)>', contact: '"><script>x</script>' }),
  );
  expect(html).not.toContain('<img');
  expect(html).not.toContain('<script>x');
  expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  // The only script is the off switch.
  expect(html.match(/<script>/g)?.length).toBe(1);
  expect(html).toContain(SWITCH);
});

test('the off switch flips the flag the tracker reads before every hit', () => {
  const store = new Map<string, string>();
  const button: { textContent: string; onclick: null | (() => void) } = { textContent: '', onclick: null };
  const run = new Function('document', 'localStorage', SWITCH.replace(/^[\s\S]*<script>|<\/script>$/g, ''));
  const localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  run({ getElementById: () => button }, localStorage);
  expect(button.textContent).toBe('Stop counting my visits');
  button.onclick!();
  expect(store.get('rt_ignore')).toBe('true');
  expect(button.textContent).toBe('Count my visits again');
  button.onclick!();
  expect(store.has('rt_ignore')).toBe(false);
});
