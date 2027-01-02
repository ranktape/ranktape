import { useEffect, useState } from 'react';
import { useApp } from '../context';
import { send, useData } from '../api';
import { plural, timeAgo } from '../format';
import { SourceLogo } from './sources';
import { useInOrderReady } from '../inOrder';

type Strength = 'link' | 'cased' | 'plain';

interface Mention {
  url: string;
  source: string;
  name: string;
  strength: Strength;
  title: string;
  quote: string;
  author: string;
  posted_at: number;
  found_at: number;
}

interface SourceState {
  source: string;
  status: string;
  refreshing: boolean;
  found: number;
}

interface MentionsData {
  names: Array<{ name: string; owner: boolean; common: boolean }>;
  items: Mention[];
  hidden: Mention[];
  unsure: number;
  sources: SourceState[];
  google: { status: string; refreshing: boolean; error: string };
}

const SHOW = 8;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The quote with each of the names marked, the same way the server found them. */
function Quote({ text, names }: { text: string; names: string[] }) {
  const words = names
    .map((n) =>
      n
        .toLowerCase()
        .split(/[\s.&'+-]+/)
        .filter(Boolean)
        .map(escapeRe)
        .join('[\\s.\\-_]?'),
    )
    .filter(Boolean);
  if (!words.length) return <>{text}</>;
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(${words.join('|')})(?![\\p{L}\\p{N}])`, 'giu');
  const out: React.ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > at) out.push(text.slice(at, m.index));
    out.push(
      <mark key={m.index} className="said">
        {m[0]}
      </mark>,
    );
    at = m.index! + m[0].length;
  }
  out.push(text.slice(at));
  return <>{out}</>;
}

/** Up to three names, typed by the owner. Empty goes back to the one we read from the site. */
function NamesForm({ now, onDone }: { now: string[]; onDone: (names: string[] | null) => void }) {
  const { base } = useApp();
  const [value, setValue] = useState(now.join(', '));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const save = async () => {
    const names = value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    setSaving(true);
    setError('');
    try {
      await send('PUT', `${base}/mentions/names`, { names });
      onDone(names);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <form
      className="flex flex-wrap items-center gap-2 px-1 pb-2"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <input
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="Your name, other spellings"
        aria-label="Names to look for, separated by commas"
        className="min-w-0 flex-1 rounded-lg border border-[var(--border-strong)] bg-transparent px-2.5 py-1.5 text-[16px] outline-none focus:border-[var(--ink)]"
      />
      <button
        type="submit"
        disabled={saving}
        className="press rounded-lg bg-[var(--s1)] px-3 py-1.5 text-[15px] font-medium text-[var(--on-s1)] disabled:opacity-60"
      >
        {saving ? 'Saving…' : 'Look'}
      </button>
      <button type="button" onClick={() => onDone(null)} className="press px-1 text-[15px] text-muted hover:text-ink">
        Cancel
      </button>
      {error && <p className="w-full text-[15px] text-[var(--critical)]">{error}</p>}
    </form>
  );
}

/** Each place we look, with a ring while it is being searched and its count once it answers. */
function Places({ sources }: { sources: SourceState[] }) {
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {sources.map((s) => (
        <span
          key={s.source}
          className="mention-src"
          data-looking={s.refreshing}
          title={
            s.refreshing
              ? `Looking on ${s.source}`
              : s.status === 'error' || s.status === 'blocked'
                ? `${s.source} didn't answer; we try again later`
                : s.source
          }
        >
          <SourceLogo
            source={s.source}
            channel={s.source === 'Google' ? 'organic_search' : 'organic_social'}
            size={16}
          />
          {!s.refreshing && s.found > 0 && <span className="mention-n tnum text-[15px] text-ink">{s.found}</span>}
        </span>
      ))}
    </span>
  );
}

function Row({ m, names, onHide, hidden }: { m: Mention; names: string[]; onHide?: () => void; hidden?: boolean }) {
  const meta = [m.author, m.posted_at ? timeAgo(m.posted_at) : `found ${timeAgo(m.found_at)}`]
    .filter(Boolean)
    .join(' · ');
  return (
    <li className="group flex items-start gap-2.5 rounded-lg px-1 py-2 text-[16px]">
      <span className="mt-0.5 shrink-0">
        <SourceLogo source={m.source} channel={m.source === 'Google' ? 'organic_search' : 'organic_social'} size={18} />
      </span>
      <span className="min-w-0 flex-1">
        <a
          href={m.url}
          target="_blank"
          rel="noreferrer noopener nofollow"
          className="block truncate font-medium hover:underline"
        >
          {m.title || m.url}
        </a>
        {m.quote && m.quote !== m.title && (
          <span className="mt-0.5 block text-[15px] leading-snug text-ink-2 [overflow-wrap:anywhere]">
            <Quote text={m.quote} names={names} />
          </span>
        )}
        <span className="mt-0.5 block truncate text-[15px] text-muted">
          {m.strength === 'link' ? 'Links to you · ' : ''}
          {meta}
        </span>
      </span>
      {onHide && (
        <button
          type="button"
          onClick={onHide}
          className="press shrink-0 rounded-full px-2 py-0.5 text-[15px] text-muted opacity-100 hover:bg-hover hover:text-ink sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100"
        >
          {hidden ? 'Show' : 'Not me'}
        </button>
      )}
    </li>
  );
}

/**
 * Who says your name: posts, repositories, answers and pages that say it, each with its exact link and the
 * sentence. Every one was checked on the server: its own text says the name as a whole word, or it links the
 * site.
 */
export function MentionsCard() {
  const { base, canEdit } = useApp();
  const [live, setLive] = useState(true);
  const { data: d, error, reload } = useData<MentionsData>(`${base}/mentions`, live ? 4_000 : 300_000);
  useInOrderReady(Boolean(d || error));
  const [editing, setEditing] = useState(false);
  const [all, setAll] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const looking = d ? d.sources.some((s) => s.refreshing) || d.google.refreshing : true;
  useEffect(() => setLive(looking), [looking]);
  if (!d) return null;

  const names = d.names.map((n) => n.name);
  if (d.sources.length > 0 && d.sources.every((s) => s.status === 'private'))
    return (
      <section className="card rise p-3 text-[15px] text-muted" style={{ '--i': 3 } as React.CSSProperties}>
        <h3 className="px-1">Who says your name</h3>
        <p className="px-1 pt-1">We look for it once the site has a public address.</p>
      </section>
    );
  const places = [
    ...d.sources,
    ...(d.google.status === 'off'
      ? []
      : [
          {
            source: 'Google',
            status: d.google.status,
            refreshing: d.google.refreshing,
            found: d.items.filter((m) => m.source === 'Google').length,
          },
        ]),
  ];
  const searching = places.filter((s) => s.refreshing).map((s) => s.source);
  const quiet = places
    .filter((s) => !s.refreshing && (s.status === 'error' || s.status === 'blocked'))
    .map((s) => s.source);
  const hide = async (m: Mention, hidden: boolean) => {
    await send('POST', `${base}/mentions/hide`, { url: m.url, hidden });
    reload();
  };
  const rows = all ? d.items : d.items.slice(0, SHOW);
  const common = d.names.find((n) => n.common);

  return (
    <section className="card rise p-3" style={{ '--i': 3 } as React.CSSProperties}>
      <h3 className="mb-1 flex flex-wrap items-center justify-between gap-2 px-1 card-h">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
          Who says
          {names.length ? names.map((n, i) => <span key={n}>{i ? `, ${n}` : n}</span>) : <span>your name</span>}
          {canEdit && !editing && (
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="press rounded-full px-1.5 text-[15px] text-muted hover:bg-hover hover:text-ink"
            >
              Edit
            </button>
          )}
        </span>
        <Places sources={places} />
      </h3>

      {editing && (
        <NamesForm
          now={d.names.filter((n) => n.owner).map((n) => n.name)}
          onDone={(saved) => {
            setEditing(false);
            if (saved) {
              setLive(true);
              reload();
            }
          }}
        />
      )}

      {rows.length > 0 ? (
        <ul className="divide-y divide-[var(--border)]">
          {rows.map((m) => (
            <Row key={m.url} m={m} names={names} onHide={canEdit ? () => void hide(m, true) : undefined} />
          ))}
        </ul>
      ) : (
        <p className="px-1 py-2 text-[15px] text-muted">
          {!names.length
            ? 'Add your name and we look for everyone who says it.'
            : searching.length
              ? `Looking on ${searching.join(', ')}…`
              : `Nobody says ${names.map((n) => `“${n}”`).join(' or ')} on these places yet. We look again every 12 hours.`}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 pt-1.5 text-[15px] text-muted">
        {d.items.length > SHOW && (
          <button type="button" onClick={() => setAll(!all)} className="press font-medium text-ink hover:underline">
            {all ? 'Fewer' : `All ${d.items.length}`}
          </button>
        )}
        {rows.length > 0 && searching.length > 0 && <span>Still looking on {searching.join(', ')}…</span>}
        {d.unsure > 0 && common && (
          <span>
            {plural(d.unsure, 'more says', 'more say')} “{common.name.toLowerCase()}” in lower case: maybe not you.
          </span>
        )}
        {quiet.length > 0 && <span>{quiet.join(', ')} didn't answer. We try again soon.</span>}
        {d.google.status === 'error' && d.google.error && !d.google.refreshing && <span>Google: {d.google.error}</span>}
        {d.hidden.length > 0 && (
          <button
            type="button"
            onClick={() => setShowHidden(!showHidden)}
            className="press hover:text-ink hover:underline"
          >
            {showHidden ? 'Hide' : `${d.hidden.length} hidden`}
          </button>
        )}
      </div>
      {showHidden && d.hidden.length > 0 && (
        <ul className="mt-1 divide-y divide-[var(--border)] opacity-70">
          {d.hidden.map((m) => (
            <Row key={m.url} m={m} names={names} hidden onHide={canEdit ? () => void hide(m, false) : undefined} />
          ))}
        </ul>
      )}
    </section>
  );
}
