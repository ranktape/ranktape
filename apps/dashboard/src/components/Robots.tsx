import { useState, type CSSProperties } from 'react';
import { send, toast } from '../api';
import { useApp } from '../context';
import { compact, countryName } from '../format';
import { Face } from './face';
import { Icon } from './icons';
import { Flag } from './logos';

/**
 * One robot, many names (apps/server/src/robots/keepout.ts). The people it pretended to be stand around it
 * with the faces they had on the live map; then the strings appear, the faces turn grey, and the robot that
 * held them is there. The picture that is left says it without a word: one robot, all these names.
 */
interface Disguise {
  id: string;
  name: string;
  at: number;
  country: string;
  city: string;
  page: string;
}
export interface Robot {
  ids: string[];
  shape: 'burst' | 'walk';
  visits: number;
  pages: number;
  countries: string[];
  device: string;
  browser: string;
  os: string;
  first: number;
  last: number;
  faces: Disguise[];
}

const W = 340;
const H = 168;
/** Where the faces stand around the robot, in the order the places fill: any number of them looks even. */
const SPOTS: Array<[number, number]> = [
  [114, 24],
  [226, 144],
  [226, 24],
  [114, 144],
  [26, 84],
  [314, 84],
  [170, 20],
  [170, 148],
  [58, 34],
  [282, 134],
  [282, 34],
  [58, 134],
  [84, 84],
  [256, 84],
];

/** "37 seconds", "19 days": how long it took, in one word people know. */
export function took(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  const say = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  if (s < 120) return say(s, 'second');
  if (s < 7200) return say(Math.round(s / 60), 'minute');
  if (s < 172_800) return say(Math.round(s / 3600), 'hour');
  return say(Math.round(s / 86_400), 'day');
}

const whereAndWhen = (r: Robot): string =>
  `${r.countries.length > 1 ? `${r.countries.length} countries` : r.countries[0] ? countryName(r.countries[0]) : `${r.pages} pages`}, ${took(r.last - r.first)}`;

function Stage({ robot }: { robot: Robot }) {
  const faces = robot.faces.slice(0, SPOTS.length);
  return (
    <div className="unmask relative mx-auto" style={{ width: W, height: H }} aria-hidden>
      <svg viewBox={`0 0 ${W} ${H}`} className="absolute inset-0 h-full w-full">
        {faces.map((f, i) => {
          const [x, y] = SPOTS[i]!;
          return (
            <line
              key={f.id + i}
              x1={W / 2}
              y1={H / 2}
              x2={x}
              y2={y}
              pathLength={1}
              className="unmask-string"
              style={{ '--i': i } as CSSProperties}
            />
          );
        })}
      </svg>
      {faces.map((f, i) => {
        const [x, y] = SPOTS[i]!;
        return (
          <span
            key={f.id + i}
            className="unmask-face absolute"
            style={{ left: x - 17, top: y - 17, '--i': i } as CSSProperties}
            title={`${f.name}, ${countryName(f.country)}`}
          >
            <Face seed={f.id} size={34} />
            <span className="absolute -bottom-0.5 -right-1 overflow-hidden rounded-full shadow-[0_0_0_2px_var(--surface)]">
              <Flag code={f.country} size={14} round />
            </span>
          </span>
        );
      })}
      <span
        className="unmask-robot absolute grid place-items-center rounded-full bg-ink text-surface"
        style={{ left: W / 2 - 27, top: H / 2 - 27, width: 54, height: 54 }}
      >
        <Icon name="robot" size={30} />
      </span>
    </div>
  );
}

/** Opened from the receipt's line about them (Receipt.tsx), and `onBack` leads there again. */
export function Robots({ robots, onBack }: { robots: Robot[]; onBack: () => void }) {
  const { base, canEdit } = useApp();
  const [at, setAt] = useState(0);
  const [busy, setBusy] = useState(false);
  // All at once from many countries tells it best, so those come first.
  const all = [...robots].sort((a, b) => Number(b.shape === 'burst') - Number(a.shape === 'burst'));
  const robot = all[Math.min(at, all.length - 1)];
  if (!robot) return null;
  const back = async () => {
    setBusy(true);
    try {
      const { visits } = await send<{ visits: number }>('POST', `${base}/robots/people`, { ids: robot.ids });
      if (all.length === 1) onBack();
      setAt(0);
      toast(`${visits} ${visits === 1 ? 'visit is' : 'visits are'} back in your numbers.`);
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
    setBusy(false);
  };
  return (
    <section aria-label="Robots under many names" className="fade-in p-4 pb-3 text-[15px]">
      <button
        type="button"
        autoFocus
        onClick={onBack}
        className="press -ml-2 -mt-1.5 mb-1 inline-flex h-9 items-center gap-1 rounded-lg pl-1 pr-2.5 text-[15px] font-medium text-muted hover:bg-hover hover:text-ink"
      >
        <Icon name="chevronLeft" size={17} /> Receipt
      </button>
      <Stage key={robot.ids[0]} robot={robot} />
      <div className="mt-2 text-center">
        <div className="text-[18px] font-semibold">
          One robot, <span className="tnum">{robot.visits.toLocaleString('en-US')}</span>{' '}
          {robot.visits === 1 ? 'name' : 'names'}
        </div>
        <div className="mt-0.5 text-muted">{whereAndWhen(robot)}. Not one stayed.</div>
        {canEdit && (
          <button
            type="button"
            onClick={() => void back()}
            disabled={busy}
            className="press mt-2 inline-flex h-9 items-center rounded-full bg-hover px-3.5 text-[15px] font-medium disabled:opacity-60"
            title="Puts these visits back into every number"
          >
            No, these are people
          </button>
        )}
      </div>
      {all.length > 1 && (
        <div className="mt-3 grid gap-0.5" role="radiogroup" aria-label="Robots found">
          {all.slice(0, 6).map((r, i) => (
            <button
              key={r.ids[0]}
              type="button"
              role="radio"
              aria-checked={r === robot}
              onClick={() => setAt(i)}
              className={`press flex h-9 items-center gap-2 rounded-lg px-2 text-left ${r === robot ? 'bg-hover' : 'hover:bg-hover'}`}
            >
              <Icon name="robot" size={17} />
              <span className="min-w-0 flex-1 truncate">{whereAndWhen(r)}</span>
              <span className="tnum text-muted">{compact(r.visits)} names</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
