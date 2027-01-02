import { useEffect, useState } from 'react';
import { useApp } from '../context';
import { send, useData } from '../api';
import { plural, shortDate } from '../format';
import { SiteIcon } from './logos';
import { useInOrderReady } from '../inOrder';

type Kind = 'yours' | 'script' | 'sale' | 'live' | 'empty' | 'free' | 'unknown' | 'checking';

interface DomainRow {
  domain: string;
  ending: string;
  around: boolean;
  kind: Kind;
  created_at: number | null;
  registrar: string;
  record: boolean;
  title: string;
  /** registered in the last two weeks */
  fresh: boolean;
  mark: 'mine' | 'hide' | null;
}

interface DomainsData {
  status: 'private' | 'no_name' | 'busy' | 'checking' | 'done';
  label: string | null;
  rows: DomainRow[];
  hidden: number;
  checked: number;
  total: number;
  taken: number;
  sale: number;
  free: number;
}

/** What each kind is, in a few words, most worth a look first. */
const KINDS: Array<{ kind: Kind; say: string }> = [
  { kind: 'script', say: 'Runs your script' },
  { kind: 'sale', say: 'For sale' },
  { kind: 'live', say: 'A live site' },
  { kind: 'empty', say: 'Taken, nothing on it' },
  { kind: 'yours', say: 'Yours' },
  { kind: 'unknown', say: "Couldn't tell" },
  { kind: 'free', say: 'Free' },
];
const SAY = Object.fromEntries(KINDS.map((k) => [k.kind, k.say])) as Record<Kind, string>;
const ORDER = Object.fromEntries(KINDS.map((k, i) => [k.kind, i])) as Record<Kind, number>;
/** Someone else holds it: these get a row each. */
const OTHERS: Kind[] = ['script', 'sale', 'live', 'empty'];

function sentence(d: DomainsData): string {
  const others = d.rows.filter((r) => OTHERS.includes(r.kind)).length;
  if (d.status === 'busy' && d.checked === 0) return 'Many checks are waiting. Yours start in a few minutes.';
  if (d.checked === 0) return 'Checking who holds your name on each ending…';
  const parts = [
    others
      ? `Someone else holds ${plural(others, 'domain')} with your name`
      : 'Nobody else holds a domain with your name',
  ];
  if (d.sale) parts.push(`${d.sale} for sale`);
  const script = d.rows.filter((r) => r.kind === 'script').length;
  if (script) parts.push(`${script} ${script === 1 ? 'runs' : 'run'} your script`);
  return parts.join(' · ') + '.';
}

/**
 * Your name on other domains: every ending (.com, .io, .ai…) and the look-alikes people buy (getname.com,
 * nameapp.com), each checked in its registry and opened, so you see who holds your name and what they do with
 * it. The strip is the picture: one chip per domain, colored by what it is. Rows below are only the ones
 * someone else holds, each with its exact address.
 */
export function DomainsCard() {
  const { base, canEdit } = useApp();
  const [live, setLive] = useState(true);
  const { data: d, error, reload } = useData<DomainsData>(`${base}/mentions/domains`, live ? 3_000 : 600_000);
  useInOrderReady(Boolean(d || error));
  const [open, setOpen] = useState<string | null>(null);
  const [rowOpen, setRowOpen] = useState<string | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const [allFree, setAllFree] = useState(false);
  const looking = d ? d.status === 'checking' || d.status === 'busy' : true;
  useEffect(() => setLive(looking), [looking]);
  if (!d || d.status === 'private' || d.status === 'no_name') return null;

  const mark = async (domain: string, m: 'mine' | 'hide' | null) => {
    setSending(domain);
    try {
      await send('POST', `${base}/mentions/domains/mark`, { domain, mark: m });
      reload();
    } finally {
      setSending(null);
    }
  };
  // Free endings are the quiet majority: once the check is done they fold into one chip, so the eye lands on
  // the domains someone holds. While it runs, every chip shows, so you watch the strip fill.
  const fold = !looking && !allFree;
  const shown = (rows: DomainRow[]) => (fold ? rows.filter((r) => r.kind !== 'free' || open === r.domain) : rows);
  const freeCount = d.rows.filter((r) => r.kind === 'free').length;
  const name = shown(d.rows.filter((r) => !r.around));
  const around = shown(d.rows.filter((r) => r.around));
  const others = d.rows
    .filter((r) => OTHERS.includes(r.kind))
    .sort(
      (a, b) =>
        Number(b.fresh) - Number(a.fresh) || ORDER[a.kind] - ORDER[b.kind] || (a.created_at ?? 0) - (b.created_at ?? 0),
    );
  const picked = open ? d.rows.find((r) => r.domain === open) : undefined;
  const seen = new Set(d.rows.map((r) => r.kind));

  const more = !looking && freeCount > 0 && (
    <button type="button" onClick={() => setAllFree(!allFree)} aria-expanded={allFree} className="dom-more press">
      {allFree ? 'Show fewer' : `${freeCount} more ${freeCount === 1 ? 'is' : 'are'} free`}
    </button>
  );
  const strip = (rows: DomainRow[], label: (r: DomainRow) => string, tail?: React.ReactNode) => (
    <div className="flex flex-wrap gap-1.5" role="list">
      {rows.map((r) => (
        <button
          key={r.domain}
          type="button"
          role="listitem"
          data-kind={r.kind}
          aria-pressed={open === r.domain}
          onClick={() => setOpen(open === r.domain ? null : r.domain)}
          title={`${r.domain}: ${SAY[r.kind] ?? 'Checking'}`}
          className="dom-chip press"
        >
          {label(r)}
        </button>
      ))}
      {tail}
    </div>
  );

  return (
    <section className="card rise p-3" style={{ '--i': 5 } as React.CSSProperties}>
      <h3 className="mb-1 flex flex-wrap items-baseline justify-between gap-2 px-1 card-h">
        <span>Your name on other domains{d.label && <span className="font-normal text-muted"> · {d.label}</span>}</span>
        {looking && (
          <span className="tnum text-[15px] font-normal text-muted" aria-live="polite">
            {d.checked} of {d.total} checked
          </span>
        )}
      </h3>
      <p className="px-1 pb-2 text-[16px]">{sentence(d)}</p>
      {looking && (
        <div className="dom-progress mx-1 mb-2" aria-hidden>
          <span style={{ width: `${d.total ? Math.round((d.checked / d.total) * 100) : 0}%` }} />
        </div>
      )}

      <div className="space-y-2 px-1">
        {(name.length > 0 || !around.length) && strip(name, (r) => r.ending, around.length ? undefined : more)}
        {around.length > 0 && (
          <>
            <p className="pt-1 text-[15px] text-muted">Look-alikes</p>
            {strip(around, (r) => r.domain, more)}
          </>
        )}
      </div>

      {picked && <Detail row={picked} canEdit={canEdit} busy={sending === picked.domain} onMark={mark} />}

      <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 px-1 text-[15px] text-muted" aria-label="What the colors mean">
        {KINDS.filter((k) => seen.has(k.kind)).map((k) => (
          <li key={k.kind} className="flex items-center gap-1.5">
            <i className="dom-key" data-kind={k.kind} aria-hidden />
            {k.say}
          </li>
        ))}
      </ul>

      {others.length > 0 && (
        <ul className="mt-2 divide-y divide-[var(--border)] border-t border-[var(--border)]">
          {others.map((r) => (
            <li key={r.domain} className="group px-1 py-2 text-[16px]">
              <div className="flex items-center gap-2.5">
                <i className="dom-key shrink-0" data-kind={r.kind} aria-hidden />
                <SiteIcon domain={r.domain} size={18} />
                <span className="min-w-0 flex-1">
                  <a
                    href={`https://${r.domain}`}
                    target="_blank"
                    rel="noreferrer noopener nofollow"
                    className="block truncate font-medium hover:underline"
                  >
                    {r.domain}
                  </a>
                  <span className="block truncate text-[15px] text-muted">
                    {[
                      r.fresh ? 'New' : '',
                      SAY[r.kind],
                      r.title && r.kind === 'live' ? `“${r.title}”` : '',
                      r.created_at ? `since ${shortDate(r.created_at)}` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                {canEdit && (
                  <span className="hidden sm:flex">
                    <Marks row={r} busy={sending === r.domain} onMark={mark} hover />
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setRowOpen(rowOpen === r.domain ? null : r.domain)}
                  aria-expanded={rowOpen === r.domain}
                  aria-label={`More about ${r.domain}`}
                  className="press shrink-0 rounded-full px-2 py-0.5 text-[15px] text-muted hover:bg-hover hover:text-ink sm:hidden"
                >
                  More
                </button>
              </div>
              {rowOpen === r.domain && (
                <div className="sm:hidden">
                  <Detail row={r} canEdit={canEdit} busy={sending === r.domain} onMark={mark} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {d.hidden > 0 && (
        <p className="px-1 pt-1.5 text-[15px] text-muted">
          {plural(d.hidden, 'domain')} you said {d.hidden === 1 ? "isn't" : "aren't"} related.
        </p>
      )}
    </section>
  );
}

function Marks({
  row,
  busy,
  onMark,
  hover,
}: {
  row: DomainRow;
  busy: boolean;
  onMark: (d: string, m: 'mine' | 'hide' | null) => Promise<void>;
  hover?: boolean;
}) {
  const cls = `press shrink-0 rounded-full px-2 py-0.5 text-[15px] text-muted hover:bg-hover hover:text-ink disabled:opacity-50 ${hover ? 'sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100' : ''}`;
  if (row.mark === 'mine')
    return (
      <button type="button" disabled={busy} onClick={() => void onMark(row.domain, null)} className={cls}>
        Not mine
      </button>
    );
  return (
    <span className="flex shrink-0 gap-1">
      <button type="button" disabled={busy} onClick={() => void onMark(row.domain, 'mine')} className={cls}>
        That's mine
      </button>
      <button type="button" disabled={busy} onClick={() => void onMark(row.domain, 'hide')} className={cls}>
        Not related
      </button>
    </span>
  );
}

/** One domain pressed in the strip: what we know, in a line, and the link. */
function Detail({
  row,
  canEdit,
  busy,
  onMark,
}: {
  row: DomainRow;
  canEdit: boolean;
  busy: boolean;
  onMark: (d: string, m: 'mine' | 'hide' | null) => Promise<void>;
}) {
  const facts = [
    row.created_at ? `Registered ${shortDate(row.created_at)}` : '',
    row.registrar,
    row.kind !== 'free' && row.kind !== 'checking' && !row.record
      ? 'Name servers only: its registry has no public record'
      : '',
  ].filter(Boolean);
  return (
    <div className="dom-detail mx-1 mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-2.5 py-2 text-[15px]">
      <i className="dom-key" data-kind={row.kind} aria-hidden />
      <b className="font-medium">{row.domain}</b>
      <span className="text-muted">{SAY[row.kind] ?? 'Checking…'}</span>
      {facts.map((f) => (
        <span key={f} className="text-muted">
          {f}
        </span>
      ))}
      {row.title && <span className="min-w-0 truncate text-muted">“{row.title}”</span>}
      <span className="ml-auto flex items-center gap-1">
        {row.kind !== 'free' && row.kind !== 'checking' && row.kind !== 'unknown' && (
          <a
            href={`https://${row.domain}`}
            target="_blank"
            rel="noreferrer noopener nofollow"
            className="press rounded-full px-2 py-0.5 text-muted hover:bg-hover hover:text-ink"
          >
            Open
          </a>
        )}
        {canEdit && row.kind !== 'free' && row.kind !== 'checking' && (row.kind !== 'yours' || row.mark === 'mine') && (
          <Marks row={row} busy={busy} onMark={onMark} />
        )}
      </span>
    </div>
  );
}
