import type { ReactNode } from 'react';
import type { BuildWord, LookPicture, PageOneResult, PageOneTile } from '@ranktape/shared';
import { strengthAt } from '@ranktape/shared/src/tape';
import { BrandIcon, hasBrand } from '../../components/logos';
import { Icon } from '../../components/icons';
import { Tape, type OnTape } from './Tape';
import { reach } from './tapeMarks';
import { between, bubbleRows, dayMonth, dayNo, needle, SHEET, sheets, type Sheet } from './weekLines';
import { pageName } from './pageName';

/**
 * The eight pictures of This week, each in two sizes: a stamp on the tape, and the same picture with its
 * numbers on it. All are drawn from what was counted. What isn't known is left out, never drawn as nothing.
 */

const n0 = (n: number) => Math.round(n).toLocaleString('en-US');
type Of<K extends LookPicture['kind']> = Extract<LookPicture, { kind: K }>;

/** Small: the size it has on the tape. */
const W = 148;
const H = 78;

function Svg({ w, h, children }: { w: number; h: number; children: ReactNode }) {
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} className="wk-svg" aria-hidden>
      {children}
    </svg>
  );
}

// did Google move, or did you?

/**
 * Your clicks, a bar a week, over Google's own line: flat while it is quiet, shaking while one of its updates
 * runs.
 */
function Google({ p, w, h, big }: { p: Of<'google'>; w: number; h: number; big?: boolean }) {
  const { weeks } = p;
  const top = big ? 30 : 4;
  const foot = big ? h - 96 : 50;
  const gap = big ? 8 : 3;
  const each = (w - gap * (weeks.length - 1)) / weeks.length;
  const max = Math.max(1, ...weeks.map((x) => x.clicks));
  const from = dayNo(weeks[0]!.from);
  const to = dayNo(weeks.at(-1)!.from) + 7;
  const x = (i: number) => i * (each + gap);
  const sum = (a: number, b: number) => weeks.slice(a, b).reduce((s, k) => s + k.clicks, 0);
  const n = weeks.length;
  const mid = big ? h - 58 : 65;
  const bracket = (a: number, b: number, strong: boolean) => {
    const [l, r] = [x(a), x(b - 1) + each];
    return (
      <g className={strong ? 'wk-now' : 'wk-then'}>
        <path d={`M${l} 24v-5H${r}v5`} fill="none" strokeWidth={1.25} />
        <text x={(l + r) / 2} y={12} textAnchor="middle" className="wk-num">
          {n0(sum(a, b))}
        </text>
      </g>
    );
  };
  const px = w / Math.max(1, to - from);
  // Names under the shakes, as many as fit beside each other: core updates before the others, then the
  // newest.
  const said: Array<{ at: number; half: number; text: string }> = [];
  if (big) {
    const core = (name: string) => Number(/\bcore\b/i.test(name));
    for (const u of [...p.updates].sort((a, b) => core(b.name) - core(a.name) || b.start.localeCompare(a.start))) {
      const text = `${/\bcore\b/i.test(u.name) ? 'Core' : /\bspam\b/i.test(u.name) ? 'Spam' : 'Discover'} ${between(u.start, u.end)}`;
      const half = text.length * 3.9;
      const a = (dayNo(u.start) - from) * px;
      const b = ((u.end ? dayNo(u.end) : to) + 1 - from) * px;
      const at = Math.min(w - half, Math.max(half, (a + b) / 2));
      if (said.every((s) => Math.abs(s.at - at) > s.half + half + 14)) said.push({ at, half, text });
    }
  }
  return (
    <Svg w={w} h={h}>
      {weeks.map((k, i) => {
        const tall = Math.max(k.clicks ? 2 : 0, (k.clicks / max) * (foot - top));
        return (
          <rect
            key={k.from}
            x={x(i)}
            y={foot - tall}
            width={each}
            height={tall}
            rx={big ? 4 : 2}
            className={i >= n - 4 ? 'wk-you' : i >= n - 8 ? 'wk-you-soft' : 'wk-old'}
          >
            {big && <title>{`Week from ${dayMonth(k.from)}: ${n0(k.clicks)} clicks`}</title>}
          </rect>
        );
      })}
      {big && n >= 8 && bracket(n - 8, n - 4, false)}
      {big && n >= 4 && bracket(n - 4, n, true)}
      <path
        d={needle(p.updates, from, to, w, mid, big ? 20 : 9)}
        className="wk-needle"
        strokeWidth={big ? 1.75 : 1.4}
      />
      {said.map((s) => (
        <text key={s.text} x={s.at} y={h - 18} textAnchor="middle" className="wk-word">
          {s.text}
        </text>
      ))}
      {big && !said.length && (
        <text x={0} y={h - 18} className="wk-word">
          Google was quiet
        </text>
      )}
    </Svg>
  );
}

// where do you stand on Google?

const STEP = ['Page 3 on', 'Page 2', 'Page 1', 'Top 3', 'First'];
/** The step a search leaves to get into this one. */
const LEAVES: Record<string, number> = { back: 0, two: 0, one: 1, three: 2, first: 3 };

/** Five steps to first place with your searches on them, and the one closest to the next. */
function Place({ p, w, h, big }: { p: Of<'place'>; w: number; h: number; big?: boolean }) {
  const each = w / 5;
  const foot = big ? h - 26 : h;
  const low = big ? 50 : 20;
  const rise = big ? (foot - 78 - low) / 4 : 10;
  const topOf = (i: number) => foot - low - i * rise;
  const on = p.next ? (LEAVES[p.next.into] ?? null) : null;
  const r = big ? 11 : 6;
  return (
    <Svg w={w} h={h}>
      {p.steps.map((s, i) => (
        <g key={i}>
          <path
            d={`M${i * each} ${foot}V${topOf(i) + (i ? 0 : big ? 8 : 4)}${i ? '' : `q0 ${big ? -8 : -4} ${big ? 8 : 4} ${big ? -8 : -4}`}H${(i + 1) * each - (i === 4 ? (big ? 8 : 4) : 0)}${i === 4 ? `q${big ? 8 : 4} 0 ${big ? 8 : 4} ${big ? 8 : 4}` : ''}V${foot}Z`}
            style={{ fill: `var(--stair-${i + 1})` }}
          />
          <text
            x={(i + 0.5) * each}
            y={foot - (big ? 18 : 5)}
            textAnchor="middle"
            className={big ? 'wk-num' : 'wk-tiny'}
          >
            {n0(s.now)}
          </text>
          {big && (
            <text x={(i + 0.5) * each} y={h - 5} textAnchor="middle" className="wk-word">
              {STEP[i]}
            </text>
          )}
        </g>
      ))}
      {on !== null && (
        <g>
          <path
            d={`M${(on + 0.5) * each} ${topOf(on) - 2 * r - 3}Q${(on + 0.9) * each} ${topOf(on + 1) - (big ? 34 : 13)} ${(on + 1.5) * each} ${topOf(on + 1) - 4}`}
            className="wk-hop"
            strokeWidth={big ? 2 : 1.5}
            strokeDasharray={big ? '1 7' : '0.5 4'}
          />
          <circle cx={(on + 0.5) * each} cy={topOf(on) - r - 1} r={r} className="wk-you" />
          {big && p.next && (
            <text
              x={Math.max(0, (on + 0.5) * each - 24)}
              y={topOf(on) - r + 4}
              textAnchor="end"
              className="wk-word wk-strong"
            >
              {p.next.q.length > 26 ? `${p.next.q.slice(0, 25)}…` : p.next.q}
            </text>
          )}
        </g>
      )}
    </Svg>
  );
}

// do the AI apps name you?

/** A speech bubble, `size` wide, with its tail under it. */
function bubble(x: number, y: number, size: number): string {
  const [tall, r] = [size / 1.06, size * 0.28];
  const b = tall * 0.8;
  return `M${x + r} ${y}h${size - 2 * r}q${r} 0 ${r} ${r}v${b - 2 * r}q0 ${r} ${-r} ${r}h${-(size * 0.42)}l${-(size * 0.2)} ${tall * 0.2}v${-(tall * 0.2)}h${-(size * 0.38 - 2 * r)}q${-r} 0 ${-r} ${-r}v${-(b - 2 * r)}q0 ${-r} ${r} ${-r}z`;
}

/** A line of answers for each AI app: blue where it named you. One app alone gets three lines. */
function Named({ p }: { p: Of<'named'> }) {
  const [one] = p.apps.length === 1 ? bubbleRows(p.apps, 21) : [];
  const rows = one
    ? [0, 7, 14]
        .filter((i) => i < one.cells)
        .map((i) => ({ cells: Math.min(7, one.cells - i), you: Math.max(0, Math.min(7, one.you - i)) }))
    : bubbleRows(p.apps, 7);
  const cols = Math.max(1, ...rows.map((r) => r.cells));
  const gap = 4;
  const [apart, lines] = [8, Math.max(1, rows.length)];
  const size = Math.min((W - (cols - 1) * gap) / cols, ((H - (lines - 1) * apart) / lines) * 1.06, 22);
  const left = (W - (cols * (size + gap) - gap)) / 2;
  const top = (H - (lines * (size / 1.06 + apart) - apart)) / 2;
  return (
    <Svg w={W} h={H}>
      {rows.flatMap((r, i) =>
        Array.from({ length: r.cells }, (_, k) => (
          <path
            key={`${i}-${k}`}
            d={bubble(left + k * (size + gap), top + i * (size / 1.06 + apart), size)}
            className={k < r.you ? 'wk-you' : 'wk-old'}
          />
        )),
      )}
    </Svg>
  );
}

/** Google's own AI has Google's mark; an app we have no mark for gets the plain one. */
export function AppMark({ name }: { name: string }) {
  const brand = name.startsWith('Google AI') ? 'Google AI' : name;
  return hasBrand(brand) ? <BrandIcon name={brand} size={22} /> : <Icon name="ai" size={22} />;
}

/** Each AI app on a line, its answers as bubbles, and in how many it named you. */
function AppRows({ apps, w }: { apps: Of<'named'>['apps']; w: number }) {
  const rows = bubbleRows(apps);
  const cols = Math.max(1, ...rows.map((r) => r.cells));
  // Beside the app's name where there is room, else under it.
  const beside = w >= 420;
  const wide = beside ? w - 250 : w;
  const [gap, size] = [5, Math.min(26, (wide - (cols - 1) * 5) / cols)];
  const tall = size / 1.06;
  return (
    <ul className="space-y-3">
      {apps.map((a, i) => (
        <li key={a.name} className={`flex items-center gap-x-3 gap-y-2 text-[17px] ${beside ? '' : 'flex-wrap'}`}>
          <AppMark name={a.name} />
          <span className={`truncate ${beside ? 'w-[124px] shrink-0' : ''}`} title={a.name}>
            {a.name}
          </span>
          <svg
            viewBox={`0 0 ${wide} ${tall}`}
            width={wide}
            height={tall}
            className={`min-w-0 ${beside ? '' : 'order-last'}`}
            aria-hidden
          >
            {Array.from({ length: rows[i]!.cells }, (_, k) => (
              <path key={k} d={bubble(k * (size + gap), 0, size)} className={k < rows[i]!.you ? 'wk-you' : 'wk-old'} />
            ))}
          </svg>
          <span className="tnum ml-auto shrink-0 whitespace-nowrap">
            <b className="font-semibold">{n0(a.n)}</b> <span className="text-muted">of {n0(a.asked)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function NamedBig({ p, w }: { p: Of<'named'>; w: number }) {
  const all = [...p.others.map((o) => ({ ...o, own: false })), { ...p.you, own: true }].sort(
    (a, b) => b.n - a.n || Number(b.own) - Number(a.own),
  );
  return (
    <div>
      <AppRows apps={p.apps} w={w} />
      {p.others.length > 0 && (
        <ul className="mt-5 space-y-2 border-t border-hover-strong pt-5" aria-label="Who the answers name">
          {all.map((r) => (
            <li key={r.name} className="grid grid-cols-[112px_minmax(0,1fr)_40px] items-center gap-3 text-[16px]">
              <span className={`truncate ${r.own ? 'font-semibold' : 'text-muted'}`}>{r.own ? 'You' : r.name}</span>
              <span
                className="h-2 rounded-full"
                style={{
                  width: `${r.n ? Math.max(1.5, (r.n / p.asked) * 100) : 0}%`,
                  background: r.own ? 'var(--d1)' : 'var(--prev)',
                }}
              />
              <span className={`tnum text-right ${r.own ? 'font-semibold' : 'text-muted'}`}>{n0(r.n)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// is your domain getting stronger?

/**
 * A piece of the tape measure of the web: how far you reach, your rivals over it, and how far the next link
 * would pull it.
 */
function Links({ p }: { p: Of<'links'> }) {
  const at = (place: number) => strengthAt(place, p.of);
  const you = p.place === null ? 0 : at(p.place);
  const next = p.next ? at(p.next.place) : 0;
  const to = reach([you, next, ...p.rivals.map((r) => at(r.place))]);
  const px = (W - 8) / to;
  const [y, tall] = [44, 26];
  // One link moves you by a hair on this scale: it gets three pixels, so it can be seen.
  const more = Math.max(next * px, you * px + 5);
  return (
    <Svg w={W} h={H}>
      <rect x={0} y={y} width={W} height={tall} rx={5} className="wk-paper" />
      {next > you && (
        <path d={`M${you * px} ${y}h${more - you * px}v${tall}h${-(more - you * px)}z`} className="wk-more" />
      )}
      <path
        d={`M5 ${y}H${you * px}v${tall}H5q-5 0 -5 -5v${-(tall - 10)}q0 -5 5 -5z`}
        className="wk-you-soft"
        opacity={you ? 1 : 0}
      />
      <path
        d={Array.from(
          { length: Math.floor(to / 2) },
          (_, i) => `M${((i + 1) * 2 * px).toFixed(1)} ${y + tall}v${(i + 1) % 5 ? -5 : -10}`,
        ).join('')}
        className="wk-line"
      />
      {p.rivals.map((r) => (
        <g key={r.host}>
          <path d={`M${at(r.place) * px} ${y}v-9`} className="wk-line" />
          <circle cx={at(r.place) * px} cy={y - 14} r={5} className="wk-them" />
        </g>
      ))}
      {you > 0 && (
        <g>
          <path d={`M${you * px} ${y}v-13`} className="wk-line" />
          <circle cx={you * px} cy={y - 21} r={7} className="wk-you" />
          <rect x={you * px - 2} y={y - 3} width={4} height={tall + 6} rx={2} className="wk-you" />
        </g>
      )}
    </Svg>
  );
}

function LinksBig({ p, domain }: { p: Of<'links'>; domain: string }) {
  const at = (place: number) => strengthAt(place, p.of);
  const hash = (place: number) => `#${n0(place)}`;
  const you = p.place === null ? null : at(p.place);
  const marks: OnTape[] = [
    ...(you === null ? [] : [{ key: 'you', name: 'You', host: domain, at: you, you: true, says: '' }]),
    ...p.rivals.map((r) => ({ key: r.host, name: r.name, host: r.host, at: at(r.place), says: hash(r.place) })),
  ];
  return (
    <Tape
      of={p.of}
      to={reach([...marks.map((m) => m.at), p.next ? at(p.next.place) : 0])}
      you={you}
      was={p.before === null ? null : at(p.before)}
      marks={marks}
      ghost={p.next ? { at: at(p.next.place), says: `${hash(p.next.place)} with ${p.next.name}` } : null}
      looked={null}
      onLook={() => {}}
      label=""
    />
  );
}

// which pages went out of date?

/** A sheet of paper with a corner folded over. */
const sheet = (x: number, y: number, w: number, h: number, fold: number) =>
  `M${x + 4} ${y}H${x + w - fold}L${x + w} ${y + fold}V${y + h - 4}q0 4 -4 4H${x + 4}q-4 0 -4 -4V${y + 4}q0 -4 4 -4z`;
const text = (x: number, y: number, widths: number[], step: number, tall: number, className = 'wk-ink-line') =>
  widths.map((w, i) => (
    <rect key={i} x={x} y={y + i * step} width={w} height={tall} rx={tall / 2} className={className} />
  ));

/** One sheet for a site that is up to date; the old year struck through on those that aren't. */
function Old({ p }: { p: Of<'old'> }) {
  const old = p.pages.slice(0, 3);
  const n = Math.max(1, old.length);
  const x = (i: number) => W / 2 - 26 + (i - (n - 1) / 2) * 40;
  return (
    <Svg w={W} h={H}>
      {Array.from({ length: n }, (_, i) => n - 1 - i).map((i) => {
        const year = old[i]?.says.slice(0, 4);
        return (
          <g key={i} transform={n > 1 ? `rotate(${(i - (n - 1) / 2) * 5} ${x(i) + 26} ${H})` : undefined}>
            <path d={sheet(x(i), 4, 52, 70, 12)} className="wk-paper wk-edge" />
            {year ? (
              <>
                <text x={x(i) + 26} y={32} textAnchor="middle" className="wk-year">
                  {year}
                </text>
                <path d={`M${x(i) + 7} 28.5h38`} className="wk-strike" />
                {text(x(i) + 9, 44, [34, 26, 30], 8, 3)}
              </>
            ) : (
              text(x(i) + 9, 22, [22, 34, 30, 34, 18], 9, 3)
            )}
          </g>
        );
      })}
    </Svg>
  );
}

/**
 * A page from far away: a block and some lines, each its own way. Numbers are x, y, width (and height) on a
 * sheet of 36 by 46.
 */
const LAYOUTS: Array<{ blocks: Array<[number, number, number, number]>; lines: Array<[number, number, number]> }> = [
  {
    blocks: [[6, 9, 15, 8]],
    lines: [
      [6, 23, 24],
      [6, 29, 18],
      [6, 35, 22],
    ],
  },
  {
    blocks: [[6, 16, 24, 12]],
    lines: [
      [6, 9, 13],
      [6, 33, 24],
      [6, 38, 14],
    ],
  },
  {
    blocks: [[6, 17, 9, 21]],
    lines: [
      [6, 9, 14],
      [18, 18, 12],
      [18, 24, 9],
      [18, 30, 12],
      [18, 36, 7],
    ],
  },
  {
    blocks: [],
    lines: [
      [6, 9, 14],
      [6, 17, 24],
      [6, 22, 21],
      [6, 27, 24],
      [6, 32, 18],
      [6, 37, 23],
    ],
  },
  {
    blocks: [
      [6, 17, 7, 9],
      [14.5, 17, 7, 9],
      [23, 17, 7, 9],
    ],
    lines: [
      [6, 9, 11],
      [6, 31, 24],
      [6, 37, 17],
    ],
  },
  {
    blocks: [[6, 27, 24, 12]],
    lines: [
      [6, 9, 13],
      [6, 15, 24],
      [6, 21, 19],
    ],
  },
  {
    blocks: [[18, 17, 12, 21]],
    lines: [
      [6, 9, 12],
      [6, 18, 9],
      [6, 24, 9],
      [6, 30, 7],
      [6, 36, 9],
    ],
  },
  {
    blocks: [],
    lines: [
      [6, 9, 14],
      [6, 18, 8],
      [20, 18, 10],
      [6, 24, 8],
      [20, 24, 8],
      [6, 30, 8],
      [20, 30, 10],
      [6, 36, 8],
      [20, 36, 6],
    ],
  },
  {
    blocks: [[6, 9, 11, 11]],
    lines: [
      [6, 25, 24],
      [6, 31, 24],
      [6, 37, 13],
    ],
  },
  {
    blocks: [
      [6, 16, 11, 9],
      [19, 16, 11, 9],
      [6, 28, 11, 9],
      [19, 28, 11, 9],
    ],
    lines: [[6, 9, 14]],
  },
  {
    blocks: [[6, 21, 24, 8]],
    lines: [
      [6, 9, 9],
      [6, 15, 22],
      [6, 34, 24],
      [6, 39, 11],
    ],
  },
];

/** The ones with a title on their first line, for a page whose title is old. */
const TITLED = [1, 3, 5, 2, 6, 4];

/**
 * One sheet of a site. A copy is its pile's sheet with one word swapped; an old one has its first line in
 * red.
 */
function Page({ s, old }: { s: Sheet; old?: boolean }) {
  const { blocks, lines } = LAYOUTS[old ? TITLED[s.nth % TITLED.length]! : s.nth % LAYOUTS.length]!;
  return (
    <g transform={`translate(${s.x} ${s.y})`}>
      <path d={sheet(0.5, 0.5, SHEET.w - 1, SHEET.h - 1, 9)} className="wk-paper wk-edge" />
      {s.pile === null ? (
        <>
          {blocks.map(([x, y, w, h]) => (
            <rect key={`${x}-${y}`} x={x} y={y} width={w} height={h} rx={1.75} className="wk-you-soft" />
          ))}
          {lines.map(([x, y, w], i) => (
            <rect
              key={`${x}-${y}`}
              x={x}
              y={y}
              width={w}
              height={2.5}
              rx={1.25}
              className={old && !i ? 'wk-swap' : 'wk-ink-line'}
            />
          ))}
        </>
      ) : (
        <>
          <rect x={6} y={9} width={6} height={3} rx={1.5} className="wk-ink-line" />
          <rect x={14} y={7.5} width={[8, 6, 9, 7][s.nth % 4]} height={6} rx={1.75} className="wk-swap" />
          {[24, 21, 24, 18, 23].map((w, i) => (
            <rect key={i} x={6} y={18 + i * 5} width={w} height={2.5} rx={1.25} className="wk-ink-line" />
          ))}
        </>
      )}
    </g>
  );
}

/** Every page that was read, as a sheet of its own; copies on their piles. */
function Pages({
  read,
  piles = [],
  old = 0,
  w,
  h,
}: {
  read: number;
  piles?: number[];
  old?: number;
  w: number;
  h: number;
}) {
  const all = sheets(read, piles, w, h);
  const tall = Math.ceil(all.h * all.k);
  return (
    <div>
      <svg viewBox={`0 0 ${w} ${tall}`} width={w} height={tall} className="wk-svg" aria-hidden>
        <g transform={`scale(${all.k})`}>
          {all.sheets.map((s) => (
            <Page key={`${s.pile ?? 'own'}-${s.nth}`} s={s} old={s.pile === null && s.nth < old} />
          ))}
        </g>
        {all.piles.map((l) => (
          <text key={l.x + l.y * w} x={l.x * all.k} y={(l.y + SHEET.h) * all.k + 19} className="wk-word wk-strong">
            {n0(l.n)} copies
          </text>
        ))}
      </svg>
      {all.left > 0 && <p className="mt-2 text-[15px] text-muted">{n0(all.left)} more</p>}
    </div>
  );
}

/** The words as they stand on the page, the old year struck out in them. */
function Struck({ line, says }: { line: string; says: string }) {
  const at = line.lastIndexOf(says);
  if (at < 0) return <>{line}</>;
  return (
    <>
      {line.slice(0, at)}
      <s className="wk-year-word font-semibold">{says}</s>
      {line.slice(at + says.length)}
    </>
  );
}

function OldBig({ p, w }: { p: Of<'old'>; w: number }) {
  const most = 4;
  return (
    <div>
      <Pages read={p.read} old={p.pages.length} w={w} h={p.pages.length ? 64 : 190} />
      {p.pages.length > 0 && (
        <ul className="mt-5 space-y-3.5">
          {p.pages.slice(0, most).map((x) => {
            const day = /^\d{4}-\d\d-\d\d$/.test(x.says) ? dayMonth(x.says) : null;
            return (
              <li key={x.path} className="min-w-0">
                <p className="break-words text-[18px] leading-snug">
                  <Struck line={x.line ?? (day ? `Last updated ${day}` : `It says ${x.says}`)} says={day ?? x.says} />
                </p>
                <p className="mt-0.5 truncate text-[15px] text-muted" title={x.path}>
                  {pageName(x.path)}
                </p>
              </li>
            );
          })}
          {p.pages.length > most && <li className="text-[15px] text-muted">{n0(p.pages.length - most)} more</li>}
        </ul>
      )}
    </div>
  );
}

// are your pages copies of each other?

/** Three sheets, fanned out. Copies are the same sheet with one word swapped; pages of their own look like it. */
function Made({ p }: { p: Of<'made'> }) {
  const same = p.groups.length > 0;
  const own = [
    [34, 28, 34, 16],
    [22, 34, 20, 30],
    [30, 18, 34, 26],
  ];
  return (
    <Svg w={W} h={H}>
      {[0, 1, 2].map((i) => {
        const x = 14 + i * 34;
        return (
          <g key={i} transform={`rotate(${(i - 1) * 4} ${x + 26} ${H})`}>
            <path d={sheet(x, 5, 52, 69, 12)} className="wk-paper wk-edge" />
            {same ? (
              <>
                {text(x + 9, 20, [18], 0, 4)}
                <rect x={x + 30} y={18} width={[13, 9, 11][i]} height={8} rx={2.5} className="wk-swap" />
                {text(x + 9, 34, [34, 30, 34, 20], 9, 3)}
              </>
            ) : (
              <>
                <rect
                  x={x + 9}
                  y={[17, 30, 17][i]}
                  width={34}
                  height={[10, 16, 22][i]}
                  rx={3}
                  className="wk-you-soft"
                />
                {text(x + 9, [34, 17, 46][i]!, own[i]!.slice(0, [4, 1, 3][i]), 9, 3)}
                {i === 1 && text(x + 9, 53, own[i]!.slice(1, 3), 9, 3)}
              </>
            )}
          </g>
        );
      })}
    </Svg>
  );
}

// what do people do after the click?

/** Who came, who stayed, who looked at the prices, who paid: each bar a part of the first. */
function After({ p, w, h, big }: { p: Of<'after'>; w: number; h: number; big?: boolean }) {
  const rows = [
    { says: 'came', n: p.came, of: 'wk-you-soft' },
    { says: 'stayed', n: p.stayed, of: 'wk-you' },
    ...(p.looked === null ? [] : [{ says: 'saw the prices', n: p.looked, of: 'wk-you' }]),
    ...(p.paid === null ? [] : [{ says: 'paid', n: p.paid, of: 'wk-money' }]),
  ];
  const step = h / rows.length;
  const tall = big ? 14 : Math.min(13, step - 6);
  return (
    <Svg w={w} h={h}>
      {rows.map((r, i) => {
        const y = i * step;
        const wide = Math.max(r.n ? 3 : 0, (r.n / Math.max(1, p.came)) * w);
        return (
          <g key={r.says}>
            {big && (
              <>
                <text x={0} y={y + 18} className="wk-num">
                  {n0(r.n)}
                  <tspan className="wk-word" dx={7}>
                    {r.says}
                  </tspan>
                </text>
                <text x={w} y={y + 18} textAnchor="end" className="wk-word">
                  {i ? `${Math.max(1, Math.round((r.n / Math.max(1, p.came)) * 100))}%` : ''}
                </text>
              </>
            )}
            <rect
              x={0}
              y={big ? y + 27 : y + (step - tall) / 2}
              width={wide}
              height={tall}
              rx={Math.min(4, wide / 2)}
              className={r.of}
            />
          </g>
        );
      })}
    </Svg>
  );
}

// what should you build next?

/** One result of Google's page one, as a sheet with the thing itself on it. */
const TILE = { w: 26, h: 36 };

/** What stands on the sheet: a calculator has keys, a list has dots. `fg` draws, `bg` cuts out of it. */
function Drawn({ is, word, fg, bg }: { is: PageOneTile; word: BuildWord | null; fg: string; bg: string }) {
  const bars = (r: number, ...list: Array<[number, number, number, number]>) =>
    list.map(([x, y, w, h]) => <rect key={`${x}-${y}`} x={x} y={y} width={w} height={h} rx={r} className={fg} />);
  const line = (d: string) => (
    <path d={d} fill="none" className={`${fg} wk-pen`} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />
  );
  switch (is) {
    case 'tool':
      if (word === 'calculator')
        return (
          <>
            {bars(1.5, [4, 4, 18, 7])}
            {[0, 1, 2].flatMap((r) =>
              bars(
                1.3,
                ...[0, 1, 2].map((c): [number, number, number, number] => [4 + c * 6.8, 14.5 + r * 6.8, 4.4, 4.4]),
              ),
            )}
          </>
        );
      if (word === 'converter')
        return (
          <>
            {bars(2, [4, 4.5, 18, 8], [4, 23.5, 18, 8])}
            {line('M13 15.5v4.6m-2.6 -2.2l2.6 2.6 2.6 -2.6')}
          </>
        );
      if (word === 'checker')
        return (
          <>
            {bars(2, [4, 5, 18, 8])}
            {line('M8 24l3.7 3.7 7 -8')}
          </>
        );
      if (word === 'generator')
        return (
          <>
            {bars(2, [4, 4.5, 18, 6.5])}
            {bars(2.5, [4, 14, 11, 5])}
            {bars(1, [4, 23.5, 18, 2.2], [4, 28.5, 12, 2.2])}
          </>
        );
      return (
        <>
          {bars(2, [4, 4.5, 18, 6.5], [4, 14, 18, 6.5])}
          {bars(3, [4, 24.5, 11, 6.5])}
        </>
      );
    case 'template':
      return (
        <>
          {bars(
            1.2,
            [4, 4.5, 10, 2.6],
            [4, 10.5, 11, 4.4],
            [16.5, 10.5, 5.5, 4.4],
            [4, 16.4, 11, 4.4],
            [16.5, 16.4, 5.5, 4.4],
            [4, 22.3, 11, 4.4],
            [16.5, 22.3, 5.5, 4.4],
            [14, 29.6, 8, 2.6],
          )}
        </>
      );
    case 'list':
      return (
        <>
          {[0, 1, 2, 3].flatMap((r) => bars(1.7, [4, 5 + r * 7.4, 3.6, 3.6]))}
          {[12, 9, 11, 7].flatMap((w, r) => bars(1.1, [10, 5.7 + r * 7.4, w, 2.2]))}
        </>
      );
    case 'text':
      return (
        <>
          {bars(1.3, [4, 4.5, 12, 3])}
          {bars(1, [4, 11.5, 18, 2.2], [4, 16.3, 16, 2.2], [4, 21.1, 18, 2.2], [4, 25.9, 17, 2.2], [4, 30.7, 9, 2.2])}
        </>
      );
    case 'talk':
      return (
        <>
          <path d={bubble(3.5, 5, 14)} className={fg} />
          <path d={bubble(11, 20, 11.5)} className={fg} />
        </>
      );
    case 'video':
      return (
        <>
          {bars(3, [4, 9, 18, 14])}
          <path d="M11 12.6v6.8l5.6 -3.4z" className={bg} />
          {bars(1.1, [4, 27, 13, 2.2])}
        </>
      );
    case 'shop':
      return (
        <>
          {bars(2, [4, 4, 18, 15])}
          {bars(1.1, [4, 22.5, 13, 2.2])}
          {bars(2.2, [4, 27.6, 9, 4.4])}
        </>
      );
    case 'app':
      return (
        <>
          {bars(3.6, [7, 5, 12, 12])}
          {bars(1.1, [6, 21.5, 14, 2.2])}
          {bars(2.2, [8, 27, 10, 4.4])}
        </>
      );
  }
}

/** It is the thing people wish for. */
const isIt = (r: PageOneResult, word: BuildWord) => r.is === (word === 'template' ? 'template' : 'tool');

/**
 * The things people wish for stand out in grey, one of yours in blue; everything else on page one is a pale
 * sheet.
 */
function Result({ r, word, x, y, k = 1 }: { r: PageOneResult; word: BuildWord; x: number; y: number; k?: number }) {
  const on = isIt(r, word);
  return (
    <g transform={`translate(${x} ${y}) scale(${k})`}>
      <rect
        width={TILE.w}
        height={TILE.h}
        rx={4}
        className={r.you ? 'wk-you' : on ? 'wk-them' : 'wk-paper wk-edge'}
        vectorEffect="non-scaling-stroke"
      />
      <Drawn
        is={r.is}
        word={on ? word : null}
        fg={on || r.you ? 'wk-paper' : 'wk-ink-line'}
        bg={on || r.you ? 'wk-them' : 'wk-paper'}
      />
    </g>
  );
}

/** Page one as ten sheets, first place first. */
function PageOne({ p }: { p: Of<'build'> }) {
  return (
    <Svg w={W} h={H}>
      {p.tiles.slice(0, 10).map((r, i) => (
        <Result key={i} r={r} word={p.word} x={(i % 5) * (TILE.w + 4.5)} y={Math.floor(i / 5) * (TILE.h + 6)} />
      ))}
    </Svg>
  );
}

/** "#639", "#32k", "#7.2M": a place among all websites, in short. */
const inShort = (place: number): string => {
  const [n, unit] = place < 1000 ? [place, ''] : place < 999_500 ? [place / 1000, 'k'] : [place / 1e6, 'M'];
  return `#${n < 9.95 && unit ? n.toFixed(1).replace('.0', '') : Math.round(n)}${unit}`;
};

/**
 * The same ten in one row, and at its end the place that is empty: yours. Under each, how strong its website
 * is, with a line at yours, so it can be seen who you would stand among. Without a map of the web only the
 * row is drawn.
 */
function PageOneBig({ p, w }: { p: Of<'build'>; w: number }) {
  const all = p.tiles.slice(0, 10);
  const there = all.some((r) => r.you);
  const n = all.length + (there ? 0 : 1);
  // The empty place stands a little apart from the ten.
  const apart = there ? 0 : w >= 420 ? 14 : 8;
  const gap = w >= 420 ? 7 : 4;
  const wide = Math.min(46, (w - apart - gap * (n - 1)) / n);
  const k = wide / TILE.w;
  const tall = TILE.h * k;
  const x = (i: number) => i * (wide + gap) + (!there && i === n - 1 ? apart : 0);
  const [row, long] = [58, w >= 420 ? 88 : 70];
  const foot = row + tall + 44 + long;
  /** the word fits on the empty place itself; on a phone it stands under it */
  const inside = wide >= 33;
  const { map, people } = p;
  // The search is whole wherever it can be: its number gives way first.
  const beside = (note: string) => Math.floor((w - 60 - (note ? note.length * 7.2 + 18 : 0)) / 7.4);
  const notes = !people
    ? ['']
    : people.as === 'typed'
      ? [`${n0(people.n)} a month`, '']
      : [`shown ${n0(people.n)} times`, `${n0(people.n)} times`, ''];
  const note = notes.find((x) => p.q.length <= beside(x)) ?? '';
  const fits = beside(note);
  const strong = (place: number | null) => (map && place !== null ? Math.max(1, strengthAt(place, map.of)) : 0);
  const places = [...all.map((r) => r.place), ...(there ? [] : [map?.you ?? null])];
  const most = Math.max(1, ...places.map(strong));
  const high = (place: number | null) => (strong(place) / most) * long;
  const mine = map ? foot - high(map.you) : 0;
  return (
    <Svg w={w} h={map ? foot + 22 : row + tall + 2}>
      <rect x={0.5} y={0.5} width={w - 1} height={39} rx={19.5} className="wk-paper wk-edge" />
      <path
        d="M27 19.5a5.6 5.6 0 1 0 -11.2 0 5.6 5.6 0 0 0 11.2 0zm-1.7 4l4 4"
        className="wk-needle"
        strokeWidth={1.75}
        strokeLinecap="round"
      />
      <text x={41} y={25} className="wk-word wk-strong">
        {p.q.length > fits ? `${p.q.slice(0, fits - 1).trimEnd()}…` : p.q}
      </text>
      <text x={w - 18} y={25} textAnchor="end" className="wk-word">
        {note}
      </text>
      {all.map((r, i) => (
        <g key={i}>
          <title>{`${r.host}${r.place === null ? '' : `, ${inShort(r.place)} of all websites`}`}</title>
          <Result r={r} word={p.word} x={x(i)} y={row} k={k} />
          {map && (
            <rect
              x={x(i)}
              y={foot - high(r.place)}
              width={wide}
              height={high(r.place)}
              rx={Math.min(4, high(r.place) / 2)}
              className={r.you ? 'wk-you' : isIt(r, p.word) ? 'wk-them' : 'wk-old'}
            />
          )}
        </g>
      ))}
      {!there && (
        <g>
          <rect
            x={x(n - 1) + 1}
            y={row + 1}
            width={wide - 2}
            height={tall - 2}
            rx={4 * k}
            className="wk-hop"
            strokeWidth={1.75}
            strokeDasharray="0.5 5"
          />
          {inside && (
            <text x={x(n - 1) + wide / 2} y={row + tall / 2 + 5} textAnchor="middle" className="wk-word wk-strong">
              You
            </text>
          )}
          {map && (
            <rect
              x={x(n - 1)}
              y={mine}
              width={wide}
              height={high(map.you)}
              rx={Math.min(4, high(map.you) / 2)}
              className="wk-you"
            />
          )}
        </g>
      )}
      {map && (
        <g>
          {map.you !== null && (
            <path
              d={`M1 ${mine}H${x(n - 1) - (there ? -wide : 6)}`}
              className="wk-hop"
              strokeWidth={1.75}
              strokeDasharray="0.5 6"
            />
          )}
          <text x={0} y={row + tall + 25} className="wk-word">
            {map.you === null ? 'How strong each website is. Nobody links to yours yet.' : 'How strong each website is'}
          </text>
          {map.you !== null && (
            <text x={w} y={foot + 18} textAnchor="end" className="wk-word">
              <tspan className="wk-strong">{inside && !there ? '' : 'You '}</tspan>
              {inShort(map.you)}
            </text>
          )}
        </g>
      )}
    </Svg>
  );
}

// both sizes

export function Stamp({ p }: { p: LookPicture }) {
  switch (p.kind) {
    case 'google':
      return <Google p={p} w={W} h={H} />;
    case 'place':
      return <Place p={p} w={W} h={H} />;
    case 'named':
      return <Named p={p} />;
    case 'links':
      return <Links p={p} />;
    case 'old':
      return <Old p={p} />;
    case 'made':
      return <Made p={p} />;
    case 'after':
      return <After p={p} w={W} h={H} />;
    case 'build':
      return <PageOne p={p} />;
  }
}

/** The same picture with its numbers, `w` wide. */
export function Figure({ p, w, domain }: { p: LookPicture; w: number; domain: string }) {
  switch (p.kind) {
    case 'google':
      return <Google p={p} w={w} h={250} big />;
    case 'place':
      return <Place p={p} w={w} h={230} big />;
    case 'named':
      return <NamedBig p={p} w={w} />;
    case 'links':
      return <LinksBig p={p} domain={domain} />;
    case 'old':
      return <OldBig p={p} w={w} />;
    case 'made':
      return <Pages read={p.read} piles={p.groups} w={w} h={190} />;
    case 'after':
      return <After p={p} w={w} h={p.looked === null || p.paid === null ? 168 : 224} big />;
    case 'build':
      return <PageOneBig p={p} w={w} />;
  }
}

/** The shape each picture will have. Drawn in grey and without a number, so nobody reads it as an answer. */
const SHAPE: { [K in LookPicture['kind']]: Extract<LookPicture, { kind: K }> } = {
  google: {
    kind: 'google',
    weeks: [6, 7, 8, 7, 8, 6, 6, 7, 7, 8, 9, 10].map((clicks, i) => ({
      from: new Date(Date.UTC(2026, 0, 5 + i * 7)).toISOString().slice(0, 10),
      clicks,
    })),
    updates: [],
  },
  place: { kind: 'place', steps: Array.from({ length: 5 }, () => ({ now: 0, before: 0 })), next: null },
  named: {
    kind: 'named',
    asked: 21,
    you: { name: '', n: 0 },
    apps: ['1', '2', '3'].map((name) => ({ name, asked: 7, n: 0 })),
    others: [],
  },
  links: { kind: 'links', of: 126_131_366, place: null, before: null, rivals: [], next: null },
  old: { kind: 'old', read: 1, pages: [] },
  made: { kind: 'made', read: 3, groups: [] },
  after: { kind: 'after', came: 100, stayed: 76, looked: 42, paid: 14 },
  build: {
    kind: 'build',
    q: '',
    word: 'calculator',
    people: null,
    tiles: (['tool', 'tool', 'text', 'tool', 'list', 'tool', 'video', 'tool', 'text', 'tool'] as const).map((is) => ({
      is,
      host: '',
      url: '',
      place: null,
    })),
    map: null,
    at: 0,
  },
};

/** Nothing known yet: only the shape of the picture that will stand here. */
export function Ghost({ kind }: { kind: LookPicture['kind'] }) {
  return (
    <span className="wk-ghost">
      <Stamp p={SHAPE[kind]} />
    </span>
  );
}
