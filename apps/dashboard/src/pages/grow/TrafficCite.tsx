import { useState } from 'react';
import type { Source } from '@ranktape/engine/sources';
import { Icon } from '../../components/icons';
import { Lines } from '../../components/Lines';
import { InfoTip } from '../../components/ui';
import type { TrafficView } from './trafficTypes';

/**
 * What each page was told to rest on. When the owner's AI asks for a writing brief, RankTape reads the pages
 * that rank for that search and keeps the strongest sources they point to: research, public bodies,
 * standards, the maker's own documentation. They show here by themselves, so the owner can see what a page's
 * facts should lead back to. Nothing here is made up: a search whose top pages name no source isn't listed.
 */

/** Where a source lives, short enough to read: its site and the page inside it. */
function placeOf(s: Source): string {
  try {
    const full = `${s.host}${decodeURIComponent(new URL(s.url).pathname).replace(/\/$/, '')}`;
    return full.length > 56 ? `${full.slice(0, 55)}…` : full;
  } catch {
    return s.host;
  }
}

/**
 * A source's own name when we could read it, where it lives when we couldn't. Only ever a web address is
 * opened.
 */
function SourceRow({ s }: { s: Source }) {
  const safe = /^https?:\/\//i.test(s.url);
  const name = s.title || placeOf(s);
  return (
    <li className="py-2">
      {safe ? (
        <a
          href={s.url}
          target="_blank"
          rel="noreferrer noopener nofollow"
          className="group flex items-start gap-2 text-[17px] font-medium leading-snug underline-offset-2 hover:underline"
        >
          <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
          <Icon name="external" size={15} className="mt-1 shrink-0 text-muted" />
        </a>
      ) : (
        <span className="text-[17px] font-medium leading-snug [overflow-wrap:anywhere]">{name}</span>
      )}
      <div className="mt-0.5 text-[16px] leading-snug text-muted">
        {s.label}
        {s.title ? ` · ${s.host}` : ''}
        {s.citedBy > 1 ? ` · ${s.citedBy} top pages point to it` : ''}
        {s.state === 'unchecked' ? ' · open it before you cite it' : ''}
      </div>
    </li>
  );
}

/** Where the owner's own page stands, in a few words. It is read again by itself each time the site goes live. */
const yourLine = (n: number): string =>
  n === 0 ? 'Your page names no source yet' : `Your page names ${n} ${n === 1 ? 'source' : 'sources'}`;

export function CitePart({ v }: { v: TrafficView }) {
  const [open, setOpen] = useState<string | null>(null);
  const rows = (v.briefs ?? []).filter((b) => b.sources.length > 0);
  if (!rows.length) return null;
  return (
    <section className="card rise p-4 sm:p-6" aria-label="What to cite">
      <header className="mb-1 flex h-9 items-center gap-1">
        <h2 className="card-h">What to cite</h2>
        <InfoTip>
          For each search, the strongest sources its top pages point to. A page that names them is easier to believe,
          for people and for AI.
        </InfoTip>
      </header>
      <Lines
        rows={rows}
        id={(b) => b.query}
        first={5}
        name={(b) => b.query}
        note={(b) => b.yours && yourLine(b.yours.sources)}
        cols={[{ key: 'n', w: 44, strong: true, get: (b) => b.sources.length, title: () => 'Sources' }]}
        onOpen={(b) => setOpen(open === b.query ? null : b.query)}
        isOpen={(b) => open === b.query}
        body={(b) => {
          const e = b.evidence;
          return (
            <div className="fade-in px-2.5 pb-5 pt-1">
              <ul className="max-w-[760px]">
                {b.sources.map((s) => (
                  <SourceRow key={s.url} s={s} />
                ))}
              </ul>
              {e && e.of > 0 && (
                <p className="mt-3 flex items-start gap-2 text-[16px] font-medium leading-snug">
                  <Icon
                    name={b.yours && b.yours.sources === 0 && e.citing > 0 ? 'x' : 'check'}
                    size={16}
                    className="mt-0.5 shrink-0"
                  />
                  <span>
                    {e.citing} of {e.of} top pages name a source like these.
                    {b.yours ? ` Your page names ${b.yours.sources === 0 ? 'none' : b.yours.sources}.` : ''}
                  </span>
                </p>
              )}
            </div>
          );
        }}
      />
    </section>
  );
}
