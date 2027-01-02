import { useEffect, useRef, useState } from 'react';
import { getJSON } from '../api';
import type { Dawn as Scene } from './mountain';
import { listen, tell, type GoogleToday } from './tell';

const longDay = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const plain = (name: string) => name.replace(/^(\w+) \d{4} /, '$1 ');

/** One thing worth knowing before work starts, and where it comes from. */
export function today(g: GoogleToday | null): { says: string; more: string; url: string } | null {
  if (g?.state === 'moving' && g.update)
    return {
      says: 'Google is changing its rankings',
      more: `The ${plain(g.update.name)} started ${longDay(g.update.start)}. Judge your numbers after it ends.`,
      url: g.update.url,
    };
  if (g?.state !== 'quiet') return null;
  const month = g.coming && /^(\w+) \d{4}/.exec(g.coming.name)?.[1];
  const from = g.coming ?? g.update;
  return from
    ? {
        says: 'Google is quiet today',
        more:
          g.coming && month
            ? `Its next core update is set for ${month}.`
            : g.update?.end
              ? `Its last update ended ${longDay(g.update.end)}.`
              : '',
        url: from.url,
      }
    : null;
}

/**
 * The mountain under the form (mountain.ts). It comes after the form, so the form never waits for it. `back`:
 * somebody who was here before is told what Google does today; `mine`: somebody new has a needle of their own
 * from the start.
 */
export function Dawn({ kind }: { kind: 'back' | 'new' }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const me = useRef<HTMLDivElement>(null);
  const scene = useRef<Scene | null>(null);
  const [google, setGoogle] = useState<GoogleToday | null>(null);
  const [name, setName] = useState('');
  const [on, setOn] = useState(false);
  /** This browser can't draw it: a picture of it stands in. */
  const [flat, setFlat] = useState(false);

  useEffect(() => {
    getJSON<{ google: GoogleToday }>('/api/auth/today')
      .then((d) => setGoogle(d.google))
      .catch((e: Error) => console.warn('[sign in] what Google is doing today could not be read:', e.message));
  }, []);

  useEffect(() => {
    let gone = false;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const start = async () => {
      const { dawn } = await import('./mountain');
      if (gone || !canvas.current || !top.current || !me.current) return;
      scene.current = dawn(canvas.current, { top: top.current, me: me.current }, still);
      if (scene.current) setOn(true);
      else setFlat(true);
    };
    const run = () =>
      start().catch((e: Error) => {
        console.warn('[sign in] the picture could not start:', e.message);
        setFlat(true);
      });
    // After the form is up and the browser has a moment.
    const idle = 'requestIdleCallback' in window;
    const later = idle ? requestIdleCallback(() => void run(), { timeout: 600 }) : setTimeout(() => void run(), 120);
    return () => {
      gone = true;
      if (idle) cancelIdleCallback(later as number);
      else clearTimeout(later);
      scene.current?.stop();
      scene.current = null;
      tell({ won: false });
    };
  }, []);

  // What the form tells: the website behind the address, and that they are in.
  useEffect(() => {
    if (!on) return;
    let won = false;
    return listen((t) => {
      setName(t.name || (kind === 'new' ? 'You' : ''));
      if (t.won && !won) scene.current?.win();
      won = Boolean(t.won);
    });
  }, [on, kind]);
  useEffect(() => {
    if (on) scene.current?.name(name);
  }, [on, name]);
  const says = kind === 'back' ? today(google) : null;
  const moving = kind === 'back' && google?.state === 'moving';
  useEffect(() => {
    if (on) scene.current?.moves(moving);
  }, [on, moving]);

  return (
    <div className="door-land">
      <canvas ref={canvas} aria-hidden="true" data-on={on} />
      {flat && <img src="/assets/door.v2.webp" alt="" className="door-still" />}
      <div ref={top} className="door-pin" data-on={Boolean(says) && (on || flat)}>
        {says && (
          <a href={says.url} target="_blank" rel="noopener">
            <b>{says.says}</b>
            {says.more && <span>{says.more}</span>}
          </a>
        )}
      </div>
      <div ref={me} className="door-pin mine" data-on="false" aria-hidden="true">
        <p>{name}</p>
      </div>
    </div>
  );
}
