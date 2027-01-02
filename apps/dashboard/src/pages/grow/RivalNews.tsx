import { useRef, useState, type CSSProperties } from 'react';
import { ApiError, send, toast, useData } from '../../api';
import { Icon } from '../../components/icons';
import { Lines } from '../../components/Lines';
import { SiteIcon } from '../../components/logos';
import { Button, InfoTip, Spinner } from '../../components/ui';
import { useApp } from '../../context';
import { plural, timeAgo } from '../../format';
import { useLiveEvent } from '../../live';
import { pageName } from './pageName';
import { CopyPrompt } from './shared';

/**
 * Their pages: what is new on each competitor's list, and the subjects they have a page for that this site
 * doesn't. "New" means not on that list the last time it was read: the lists are read on every run and once a
 * week.
 */

interface TheirPagesData {
  read_at: string | null;
  competitors: Array<{ name: string; site: string; list_of_pages_found: boolean; pages_read: number }>;
  news: {
    window_days: number;
    said: string;
    competitors: Array<{
      name: string;
      site: string;
      watching_since: string | null;
      last_read: string | null;
      new_pages: number;
      rebuilt_at: string | null;
    }>;
    pages: Array<{
      competitor: string;
      page: string;
      kind: string;
      subject: string;
      about_you: boolean;
      found_at: string;
    }>;
  };
  subjects: Array<{ subject: string; kind: string; who: Array<{ name: string; pages: number; example: string }> }>;
  more: number;
  prompt: string;
}

const web = (url: string) => /^https?:\/\//i.test(url);
const host = (url: string) =>
  url
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0]!;

export function TheirPages() {
  const { base, canEdit, isDemo, isShare } = useApp();
  const can = canEdit && !isDemo && !isShare;
  const q = useData<TheirPagesData>(base && !isShare ? `${base}/grow/traffic/gaps?limit=6` : null);
  const [busy, setBusy] = useState(false);
  const reload = useRef(q.reload);
  reload.current = q.reload;

  // A read that finds something says so on the live line: the card asks again a moment later.
  const soon = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useLiveEvent<{ type: string }>(base && !isShare ? base : null, 'grow', (m) => {
    if (m.type !== 'traffic') return;
    clearTimeout(soon.current);
    soon.current = setTimeout(() => reload.current(), 300);
  });

  const d = q.data;
  if (!d || !d.competitors.length) return null;

  const read = async () => {
    setBusy(true);
    try {
      await send('POST', `${base}/grow/traffic/gaps`, {});
      q.reload();
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    }
    setBusy(false);
  };

  const count = d.news.competitors.reduce((n, c) => n + c.new_pages, 0);
  const lastRead =
    d.news.competitors
      .map((c) => c.last_read)
      .filter((x): x is string => Boolean(x))
      .sort()
      .pop() ?? null;
  const rebuilt = d.news.competitors.filter((c) => c.rebuilt_at);
  const siteOf = (name: string) =>
    host(
      d.news.competitors.find((c) => c.name === name)?.site ?? d.competitors.find((c) => c.name === name)?.site ?? name,
    );

  return (
    <div className="min-w-0 space-y-4">
      <section className="card rise p-4 sm:p-6" aria-label="New on their lists">
        <header className="flex h-9 items-center gap-1">
          <h2 className="card-h">Their new pages</h2>
          {d.read_at && <InfoTip>{d.news.said}</InfoTip>}
          <span className="flex-1" />
          {can && d.read_at && (
            <button
              type="button"
              onClick={() => void read()}
              disabled={busy}
              aria-label="Read again"
              title={`Read again. Last read ${timeAgo(lastRead)}`}
              className="press grid h-10 w-10 place-items-center rounded-xl text-muted hover:bg-hover hover:text-ink"
            >
              {busy ? <Spinner /> : <Icon name="refresh" size={18} />}
            </button>
          )}
        </header>
        {d.read_at ? (
          <div className="stand">
            <span className="stand-now">
              <span className="num">{count.toLocaleString('en-US')}</span>
              <span className="text-[16px] text-muted">in {d.news.window_days} days</span>
            </span>
          </div>
        ) : (
          can && (
            <Button variant="primary" onClick={() => void read()} disabled={busy} className="mt-3">
              {busy ? <Spinner /> : <Icon name="search" size={15} />} Read their lists
            </Button>
          )
        )}
        {d.news.pages.length > 0 && (
          <Lines
            rows={d.news.pages}
            id={(p) => p.page}
            icon={(p) => <SiteIcon domain={siteOf(p.competitor)} size={22} />}
            name={(p) => p.subject || pageName(new URL(p.page).pathname)}
            note={(p) => `${p.competitor} · ${p.kind}${p.about_you ? ' · about you' : ''}`}
            wrap
            cols={[{ key: 'when', w: 84, phone: 62, get: (p) => timeAgo(p.found_at) }]}
            first={6}
            side={(p) =>
              web(p.page) && (
                <a
                  href={p.page}
                  target="_blank"
                  rel="noreferrer noopener"
                  aria-label={`Open ${p.subject}`}
                  title={p.page}
                  className="press grid h-10 w-10 shrink-0 place-items-center rounded-xl text-muted hover:bg-hover hover:text-ink"
                >
                  <Icon name="external" size={16} />
                </a>
              )
            }
          />
        )}
        {rebuilt.map((c) => (
          <p key={c.site} className="mt-2 text-[16px] leading-relaxed text-muted">
            {c.name}: its list changed all at once {timeAgo(c.rebuilt_at)}. That reads as a rebuilt site, so none is
            listed.
          </p>
        ))}
      </section>

      {d.subjects.length > 0 && (
        <section
          className="card rise p-4 sm:p-6"
          style={{ '--i': 1 } as CSSProperties}
          aria-label="They have a page for it, and you have none"
        >
          <header className="flex h-9 items-center gap-1">
            <h2 className="card-h">They have it, you don't</h2>
            <span className="flex-1" />
            {can && <CopyPrompt icon text={d.prompt} id="their-pages" label="Give it to my AI" />}
          </header>
          <Lines
            rows={d.subjects}
            id={(s) => s.subject}
            name={(s) => s.subject}
            note={(s) => s.kind}
            wrap
            first={6}
            title={(s) => s.who.map((w) => w.name).join(', ')}
            cols={[
              {
                key: 'who',
                w: 96,
                phone: 78,
                get: (s) => (
                  <span className="flex gap-1.5">
                    {s.who.slice(0, 3).map((w) => (
                      <SiteIcon key={w.name} domain={siteOf(w.name)} size={20} />
                    ))}
                  </span>
                ),
              },
            ]}
          />
          {d.more > 0 && (
            <p className="mt-2 px-1.5 text-[15px] text-muted sm:px-2.5">
              {plural(d.more, 'more subject', 'more subjects')}
            </p>
          )}
        </section>
      )}
    </div>
  );
}
