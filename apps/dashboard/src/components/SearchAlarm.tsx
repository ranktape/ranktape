import { useEffect, useState } from 'react';
import { attempt, send, useData } from '../api';
import { useApp } from '../context';
import { compact, timeAgo } from '../format';
import { AskAiButton } from './setup';
import { Button, Drawer } from './ui';
import { pageName } from '../pages/grow/pageName';

/**
 * The site's main pages (the ones people visit, and the first ones in its sitemap) that are dropping out of
 * Google: gone, sent to the home page, or newly hidden. RankTape opens them by itself after every new version
 * of the site and once a week (grow/guard.ts on the server). One red line on the first screen; pressing it
 * shows the pages, why it matters and the one change that fixes it.
 */

interface RiskGroup {
  kind: string;
  title: string;
  why: string;
  fix: string;
  pages: Array<{ path: string; visits: number; since: number }>;
}

interface Risks {
  checked_at: number | null;
  checking: boolean;
  watched: number;
  total: number;
  groups: RiskGroup[];
}

const people = (n: number) => `${compact(n)} ${n === 1 ? 'person' : 'people'}`;

/** The job, written for the owner's AI: every kind of trouble, its fix, and the pages by name. */
function request(domain: string, r: Risks): string {
  const lines = [`On ${domain}, pages that real visitors open are dropping out of Google. Please fix them:`, ''];
  r.groups.forEach((g, i) => {
    lines.push(`${i + 1}. ${g.title}. ${g.fix}`);
    for (const p of g.pages.slice(0, 12))
      lines.push(`   ${p.path}${p.visits ? ` (${p.visits} visitors in 30 days)` : ''}`);
    if (g.pages.length > 12)
      lines.push(
        `   and ${g.pages.length - 12} more: RankTape's get_setup_status lists them all under site_check.risks`,
      );
  });
  lines.push(
    '',
    `Don't deploy until I've said yes. When it's live, call RankTape's mark_deploy if you are connected to RankTape: it opens these pages again and tells you which still need work. If you aren't, tell me and I'll press "Look again" in RankTape.`,
  );
  return lines.join('\n');
}

function Group({ g, domain }: { g: RiskGroup; domain: string }) {
  const [all, setAll] = useState(false);
  const shown = all ? g.pages : g.pages.slice(0, 6);
  return (
    <section>
      <h3 className="text-[20px] font-semibold leading-snug tracking-[-0.02em]">{g.title}</h3>
      <p className="mt-1 text-[16px] leading-relaxed text-muted">{g.why}</p>
      <ul className="mt-3">
        {shown.map((p) => (
          <li key={p.path} className="flex items-baseline justify-between gap-4 py-1.5 text-[16px]">
            <a
              href={`https://${domain}${p.path}`}
              target="_blank"
              rel="noreferrer"
              className="min-w-0 font-medium underline-offset-2 hover:underline [overflow-wrap:anywhere]"
            >
              {pageName(p.path)}
            </a>
            <span className="shrink-0 tabular-nums text-muted">
              {p.visits > 0 ? `${people(p.visits)} a month` : ''}
            </span>
          </li>
        ))}
      </ul>
      {g.pages.length > 6 && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          className="press mt-1 text-[16px] text-muted underline underline-offset-2 hover:text-ink"
        >
          {all ? 'Show fewer' : `${g.pages.length - 6} more`}
        </button>
      )}
      <p className="mt-3 text-[16px] leading-relaxed [overflow-wrap:anywhere]">{g.fix}</p>
    </section>
  );
}

/** Two presses, so a slip of the thumb can't quieten a real alarm. */
function OnPurpose({ n, onYes }: { n: number; onYes: () => void }) {
  const [sure, setSure] = useState(false);
  if (!sure)
    return (
      <button
        type="button"
        onClick={() => setSure(true)}
        className="press text-[16px] text-muted underline underline-offset-2 hover:text-ink"
      >
        I removed {n === 1 ? 'it' : 'these'} on purpose
      </button>
    );
  return (
    <div className="flex flex-wrap items-center gap-2 text-[16px]">
      <span className="text-muted">Stop telling you about {n === 1 ? 'this page' : `these ${n} pages`}?</span>
      <Button size="sm" onClick={onYes}>
        Yes, stop
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setSure(false)}>
        No
      </Button>
    </div>
  );
}

export function SearchAlarm() {
  const { base, site, canEdit } = useApp();
  const [fast, setFast] = useState(false);
  const q = useData<Risks>(`${base}/grow/risks`, fast ? 4000 : 300_000);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // The answer to "Look again" or "on purpose" is shown at once; the next regular read takes over from it.
  const [answer, setAnswer] = useState<Risks | null>(null);
  useEffect(() => setAnswer(null), [q.data]);
  const d = answer ?? q.data;
  if (d && fast !== d.checking) setFast(d.checking);
  if (!d || (!d.total && !open)) return null;

  const act = async (path: string, body?: unknown) => {
    setBusy(true);
    await attempt(async () => setAnswer(await send<Risks>('POST', `${base}/grow/risks/${path}`, body)));
    setBusy(false);
  };
  const top = d.groups[0]?.pages[0];
  const title = d.groups.length === 1 ? d.groups[0]!.title : `${d.total} pages are dropping out of Google`;

  return (
    <>
      {d.total > 0 && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="rise press flex w-full flex-wrap items-center gap-x-4 gap-y-2 rounded-[16px] bg-surface px-4 py-3 text-left sm:px-5"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-[17px] font-semibold tracking-[-0.01em] text-down-bad">{title}</span>
            {top && (
              <span className="mt-0.5 block text-[15px] text-muted [overflow-wrap:anywhere]">
                {pageName(top.path)}
                {top.visits > 0 ? ` · ${people(top.visits)} a month` : ''}
              </span>
            )}
          </span>
          <span className="inline-flex h-9 items-center rounded-[10px] bg-hover px-3 text-[16px] font-medium">
            See {d.total === 1 ? 'it' : 'them'}
          </span>
        </button>
      )}
      <Drawer
        open={open}
        onClose={() => setOpen(false)}
        title={d.total ? 'Dropping out of Google' : 'Pages people visit'}
        name="Pages in trouble"
      >
        {d.total === 0 ? (
          <div className="py-12 text-center">
            <div className="text-[22px] font-semibold tracking-[-0.02em]">Nothing is dropping out of Google</div>
            <div className="mt-2 text-[16px] text-muted">
              {d.watched} {d.watched === 1 ? 'page' : 'pages'}, looked at {timeAgo(d.checked_at)}.
            </div>
          </div>
        ) : (
          <div className="space-y-8 pb-4">
            {d.groups.map((g) => (
              <Group key={g.kind} g={g} domain={site.domain} />
            ))}
            {canEdit && (
              <div className="flex flex-wrap items-center gap-2">
                <AskAiButton request={request(site.domain, d)} />
                <Button loading={busy || d.checking} onClick={() => void act('check')}>
                  Look again
                </Button>
              </div>
            )}
            <p className="text-[15px] leading-relaxed text-muted">
              Looked {timeAgo(d.checked_at)}. RankTape opens your main pages after every new version of your site, and
              once a week. A page that works again leaves this list by itself.
            </p>
            {canEdit && <OnPurpose n={d.total} onYes={() => void act('dismiss', {})} />}
          </div>
        )}
      </Drawer>
    </>
  );
}
