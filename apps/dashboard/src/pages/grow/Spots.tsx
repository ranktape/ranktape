import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { send, toast, useData } from '../../api';
import { Icon } from '../../components/icons';
import { Panes } from '../../components/Panes';
import { InfoTip, Short } from '../../components/ui';
import { useApp } from '../../context';
import { useLiveEvent } from '../../live';
import { usePhone } from '../../media';
import { setParams } from '../../router';
import { lookNext } from './Look';
import { CopyPrompt, useCli } from './shared';
import { count, headline, manyPages, nth, saySites, spotPrompt, typedSays, type Spot, type SpotsView } from './spotSay';
import { BTN, BTN_SOFT } from './trafficKit';

/**
 * Open spots: what people type about the thing you sell, and how many websites have made that page. The bars
 * say how often it is typed; every dot is a website that has the page, and the green ring is the room left
 * for yours.
 */

const Often = ({ often }: { often: Spot['often'] }) =>
  often === null ? null : (
    <span className="sp-often" role="img" aria-label={typedSays[often]} title={typedSays[often]}>
      {[1, 2, 3].map((k) => (
        <i key={k} data-on={k <= often || undefined} />
      ))}
    </span>
  );

/** Up to nine websites one by one; a crowd is a crowd. */
function Field({ sites }: { sites: number | null }) {
  const n = sites ?? 0;
  return (
    <span className="sp-field" data-crowd={n > 9 || undefined} aria-hidden>
      {n > 9 ? (
        <u style={{ '--n': Math.min(18, Math.ceil(Math.log2(n) * 2)) } as CSSProperties} />
      ) : (
        Array.from({ length: n }, (_, k) => <i key={k} style={{ '--d': k } as CSSProperties} />)
      )}
      {n <= 9 && <b />}
    </span>
  );
}

function Row({
  s,
  open,
  onOpen,
  i,
  canEdit,
  domain,
  cli,
}: {
  s: Spot;
  open: boolean;
  onOpen: () => void;
  i: number;
  canEdit: boolean;
  domain: string;
  cli: string;
}) {
  return (
    <li className="sp-row" data-open={open || undefined} style={{ '--i': Math.min(i, 14) } as CSSProperties}>
      <button
        type="button"
        aria-expanded={open}
        onClick={onOpen}
        className="sp-head press"
        data-near={s.often === null || undefined}
      >
        <Often often={s.often} />
        <span className="sp-what">{s.search}</span>
        <span className="sp-note">
          {s.paid ? <em>They pay you</em> : s.shown ? `You’re ${nth(s.shown.place)}` : ''}
        </span>
        <Field sites={s.sites} />
        <span
          className="sp-count"
          data-room={s.sites !== null && s.sites <= 3 ? '' : undefined}
          title={saySites(s.sites)}
        >
          {count(s.sites)}
        </span>
        <Icon name="chevronDown" size={18} className="sp-turn" />
      </button>
      {open && (
        <div className="sp-more">
          <p className="text-[16px] leading-relaxed text-ink-2">
            {saySites(s.sites)}
            {s.shown && (
              <>
                <br />
                Google showed you {s.shown.times.toLocaleString('en-US')} times, with{' '}
                <span className="font-medium text-ink">{s.shown.page === '/' ? 'your home page' : s.shown.page}</span>
              </>
            )}
            {s.also && (
              <>
                <br />
                <span className="text-muted">Also typed: {s.also.slice(0, 4).join(', ')}</span>
              </>
            )}
          </p>
          <p className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              className={BTN_SOFT}
              onClick={() => {
                lookNext.query = s.search;
                setParams({ tab: 'look', section: null });
              }}
            >
              <Icon name="eye" size={17} /> See it live
            </button>
            {canEdit && (
              <CopyPrompt
                primary
                text={spotPrompt(domain, cli, s)}
                id={`spot:${s.search}`}
                label="Give it to my AI"
                className={BTN}
              />
            )}
          </p>
        </div>
      )}
    </li>
  );
}

export function SpotsTab() {
  const { base, site, canEdit, isDemo, isShare } = useApp();
  const q = useData<SpotsView>(`${base}/grow/spots`);
  const cli = useCli();
  const [text, setText] = useState('');
  const [asked, setAsked] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const phone = usePhone();
  useLiveEvent<{ type: string }>(base, 'grow', (m) => m.type === 'spots' && q.reload());

  const d = q.data;
  const busy = Boolean(d?.busy || asked);
  // Behind a proxy that holds the live line back, the answer is still noticed.
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(q.reload, 2500);
    return () => clearInterval(t);
  }, [busy]);
  useEffect(() => {
    if (asked && d && !d.busy) setAsked(null);
  }, [d]);

  const can = canEdit && !isDemo && !isShare;
  const ask = async (raw: string) => {
    const thing = raw.replace(/\s+/g, ' ').trim();
    if (thing.length < 2) return field.current?.focus();
    setAsked(thing);
    setText('');
    setOpen(null);
    try {
      await send<SpotsView>('POST', `${base}/grow/spots`, { thing });
      q.reload();
    } catch (e) {
      setAsked(null);
      setText(thing);
      toast((e as Error).message, 'bad');
    }
  };

  if (!d) {
    if (q.error) return <div className="grid h-60 place-items-center text-[17px] text-muted">{q.error}</div>;
    return <section className="card h-[132px] p-5 sm:p-8" aria-busy="true" />;
  }
  const s = d.spots;
  const sells = asked ?? s?.thing ?? '';
  const things = [...new Set([...(sells ? [sells] : []), ...d.things])].slice(0, 7);
  const groups = s
    ? (
        [
          ['near', 'Google shows you already', 'search', s.near],
          ['open', 'People type these', 'user', s.open],
        ] as const
      ).filter(([, , , l]) => l.length)
    : [];
  return (
    <div className="space-y-4">
      <section className="card rise p-4 sm:p-6">
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void ask(text);
          }}
        >
          <label className="relative min-w-0 flex-1">
            <span className="sr-only">What do you sell?</span>
            <span className="pointer-events-none absolute inset-y-0 left-4 grid place-items-center text-muted">
              <Icon name="search" size={19} />
            </span>
            <input
              ref={field}
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={60}
              disabled={!can || !d.on}
              placeholder="What do you sell?"
              className="rt-field h-12 w-full rounded-full bg-hover pl-12 pr-4 text-[17px]"
              autoComplete="off"
              enterKeyHint="search"
            />
          </label>
          <button
            type="submit"
            disabled={!can || !d.on || busy}
            className="press btn-ink h-12 shrink-0 rounded-full px-6 text-[16px] font-medium disabled:opacity-50"
          >
            Find
          </button>
        </form>
        {things.length > 0 && (
          <div className="no-scrollbar -mx-4 mt-3 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0">
            {things.map((t) => (
              <button
                key={t}
                type="button"
                aria-pressed={t === sells}
                disabled={t !== sells && (!can || busy)}
                onClick={() => t !== sells && void ask(t)}
                className="lk-chip press shrink-0"
              >
                <span className="truncate">{t}</span>
              </button>
            ))}
          </div>
        )}
      </section>

      {busy && (
        <section className="card rise p-4 sm:p-6" aria-busy="true" style={{ '--i': 1 } as CSSProperties}>
          <p className="lk-shine text-[17px] text-muted" role="status">
            Asking what people type
          </p>
          <ul className="mt-5 space-y-5" aria-hidden>
            {[0, 1, 2, 3, 4, 5].map((r) => (
              <li key={r} className="lk-ghost h-6" style={{ width: `${92 - ((r * 17) % 30)}%` }} />
            ))}
          </ul>
        </section>
      )}

      {!busy && !s && (
        <section
          className="card rise grid place-items-center px-6 py-16 text-center"
          style={{ '--i': 1 } as CSSProperties}
        >
          <p className="max-w-[34ch] text-[20px] font-medium leading-snug">
            {d.why ||
              (d.on
                ? 'Say what you sell. We’ll show what people look for, and where there’s room.'
                : 'The map is off on this server.')}
          </p>
        </section>
      )}

      {!busy && s && (
        <section className="card rise p-4 sm:p-6" style={{ '--i': 1 } as CSSProperties} data-spots>
          <header className="mb-3 flex min-h-9 flex-wrap items-center justify-between gap-x-6 gap-y-1">
            <h2 className="card-h flex items-center gap-1">
              {headline(s)}
              <InfoTip>
                Each dot is a website that made this page already, and the green ring is the room for yours. Counted in{' '}
                {manyPages(s.read)} web addresses. No count sees every page, so look at Google before you write.
              </InfoTip>
            </h2>
            <p className="sp-legend text-[15px] text-muted">
              <i /> has the page <b /> you
            </p>
          </header>
          <Panes
            id="spots"
            className=""
            panes={[
              ...groups.map(([id, title, icon, list]) => ({
                key: id,
                label: id === 'near' ? 'Yours' : 'New',
                icon,
                body: (
                  <div data-group={id} className="sp-group">
                    <p className="sp-title">{title}</p>
                    <Short rows={list} first={phone ? 10 : 8}>
                      {(shown) => (
                        <ul>
                          {shown.map((x, i) => (
                            <Row
                              key={x.search}
                              s={x}
                              i={i}
                              open={open === x.search}
                              onOpen={() => setOpen(open === x.search ? null : x.search)}
                              canEdit={can}
                              domain={site.domain}
                              cli={cli}
                            />
                          ))}
                        </ul>
                      )}
                    </Short>
                  </div>
                ),
              })),
              s.crowded.length > 0 && {
                key: 'crowded',
                label: 'Crowded',
                icon: 'visitors',
                body: (
                  <div data-group="crowded" className="sp-group">
                    <p className="sp-title">Crowded</p>
                    <ul>
                      {s.crowded.map((x) => (
                        <li key={x.search} className="sp-row sp-head sp-full">
                          <Often often={x.often} />
                          <span className="sp-what">{x.search}</span>
                          <span className="sp-note" />
                          <Field sites={x.sites} />
                          <span className="sp-count">{count(x.sites)}</span>
                          <span className="sp-turn" />
                        </li>
                      ))}
                    </ul>
                  </div>
                ),
              },
            ]}
          />
        </section>
      )}
    </div>
  );
}
