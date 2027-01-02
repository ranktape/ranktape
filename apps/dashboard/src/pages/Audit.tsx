import { useEffect, useState, type CSSProperties } from 'react';
import { attempt, send, useData } from '../api';
import { useApp } from '../context';
import { compact, money, plural, prettyUrl, shortDate, timeAgo } from '../format';
import { usePhone } from '../media';
import { setParam } from '../router';
import { Icon } from '../components/icons';
import { toneOf } from '../components/kit';
import { Lines } from '../components/Lines';
import { Sign } from '../components/Sign';
import { WhySource } from '../components/WhySource';
import {
  Button,
  Card,
  Drawer,
  Empty,
  ErrorNote,
  Progress,
  Spinner,
  Stat,
  Status,
  type StatusTone,
} from '../components/ui';
import { Dial } from './grow/shared';

type Severity = 'error' | 'warning' | 'notice';
interface Issue {
  type: string;
  severity: Severity;
  title: string;
  fix: string;
  /** the rulebook's claim behind the tip (engine's rulebook.ts) */
  rule?: string;
  count: number;
  priority: number;
  pages: Array<{ url: string; pageviews: number; revenue: number; detail?: string }>;
}
interface AuditRow {
  id: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  trigger: string;
  started_at: number;
  finished_at: number | null;
  pages_crawled: number;
  pages_limit: number;
  score: number | null;
  error: string | null;
}
interface Audit extends AuditRow {
  summary: {
    score?: number;
    pages?: number;
    errors?: number;
    warnings?: number;
    notices?: number;
    issues?: Issue[];
    newIssues?: number;
    fixedIssues?: number;
    sitemapUrls?: number;
    limited?: boolean;
  };
}
interface AuditsData {
  audits: AuditRow[];
  latest: Audit | null;
}
interface PageRow {
  url: string;
  status: number;
  ms: number;
  title: string | null;
  words: number | null;
  in_sitemap: number;
  pageviews: number;
  revenue: number;
  issues: Array<{ type: string; detail?: string }>;
}

const SEV: Record<Severity, { tone: StatusTone; label: string; dot: string }> = {
  error: { tone: 'critical', label: 'Error', dot: 'var(--ring-bad)' },
  warning: { tone: 'warning', label: 'Warning', dot: 'var(--warning)' },
  notice: { tone: 'neutral', label: 'Notice', dot: 'var(--ring-gone)' },
};

function IssuePages({ audit, issue, onClose }: { audit: Audit; issue: Issue | null; onClose: () => void }) {
  const { base, site } = useApp();
  const p = useData<{ total: number; pages: PageRow[] }>(
    issue ? `${base}/audits/${audit.id}/pages?issue=${issue.type}&limit=200` : null,
  );
  return (
    <Drawer open={!!issue} onClose={onClose} title={issue?.title} width={620}>
      {issue && (
        <div className="space-y-4">
          <div className="rounded-lg bg-s1-wash p-3 text-sm">
            <b>How to fix: </b>
            {issue.fix}
          </div>
          {issue.rule && <WhySource ids={[issue.rule]} />}
          {!p.data ? (
            <div className="grid h-40 place-items-center">
              <Spinner />
            </div>
          ) : (
            <>
              <div className="text-xs text-ink-2">{compact(p.data.total)} pages, most visited first</div>
              <ul className="rounded-lg bg-hover">
                {p.data.pages.map((r) => {
                  const detail = r.issues.find((i) => i.type === issue.type)?.detail;
                  return (
                    <li key={r.url} className="px-3 py-2 text-sm">
                      <div className="flex items-center justify-between gap-3">
                        <a
                          href={r.url}
                          target="_blank"
                          rel="noreferrer"
                          className="min-w-0 truncate font-mono text-xs hover:text-s1 hover:underline"
                        >
                          {prettyUrl(r.url)}
                        </a>
                        <span className="tnum shrink-0 text-xs text-ink-2">
                          {r.status >= 400 ? <span className="text-down-bad">{r.status}</span> : null}{' '}
                          {compact(r.pageviews)} views
                          {r.revenue ? ` · ${money(r.revenue, site.currency, { compact: true })}` : ''}
                        </span>
                      </div>
                      {r.title && <div className="truncate text-xs text-muted">{r.title}</div>}
                      {detail && <div className="mt-0.5 break-all text-xs text-ink-2">{detail}</div>}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      )}
    </Drawer>
  );
}

export default function AuditPage() {
  const { base, canEdit, route } = useApp();
  const phone = usePhone();
  const [poll, setPoll] = useState(false);
  const a = useData<AuditsData>(`${base}/audits`, poll ? 3000 : undefined);
  const latest = a.data?.latest ?? null;
  const running = latest?.status === 'queued' || latest?.status === 'running';
  useEffect(() => setPoll(running), [running]);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Issue | null>(null);
  const sev = (route.params.sev as Severity | 'all') || 'all';

  const run = async () => {
    setBusy(true);
    if (await attempt(() => send('POST', `${base}/audits`), 'Checking your pages')) a.reload();
    setBusy(false);
  };

  if (a.error) return <ErrorNote error={a.error} onRetry={a.reload} />;
  if (!a.data)
    return (
      <div className="grid h-60 place-items-center text-ink-2">
        <Spinner />
      </div>
    );

  if (!latest)
    return (
      <div className="card">
        <Empty
          icon="audit"
          title="Find what stops Google from ranking you"
          action={
            canEdit && (
              <Button variant="primary" icon="play" loading={busy} onClick={() => void run()}>
                Check my site
              </Button>
            )
          }
        >
          Broken pages, slow pages and missing titles, biggest first, each with a plain fix.
        </Empty>
      </div>
    );

  const s = latest.summary;
  const issues = (s.issues ?? []).filter((i) => sev === 'all' || i.severity === sev);
  const score = latest.score ?? s.score ?? null;
  const earlier = a.data.audits.find((x) => x.status === 'done' && x.score !== null && x.id !== latest.id);
  const history = a.data.audits
    .filter((x) => x.status === 'done' && x.score !== null)
    .slice(0, 6)
    .reverse();

  return (
    <div className="space-y-3">
      {running ? (
        <Card>
          <div className="flex items-center gap-3">
            <Spinner />
            <div className="flex-1">
              <div className="text-sm font-medium">Checking… {plural(latest.pages_crawled, 'page')}</div>
              <div className="mt-2">
                <Progress value={latest.pages_limit ? (latest.pages_crawled / latest.pages_limit) * 100 : 5} />
              </div>
              <div className="mt-1 text-xs text-muted">It goes on when you leave.</div>
            </div>
          </div>
        </Card>
      ) : latest.status === 'failed' ? (
        <ErrorNote
          error={`The check failed: ${latest.error ?? 'unknown error'}`}
          onRetry={canEdit ? () => void run() : undefined}
        />
      ) : null}

      {latest.status === 'done' || (running && s.issues) ? (
        <>
          <section className="card rise overflow-hidden">
            <div className="flex items-center gap-x-5 p-4 sm:p-6">
              <div title="Problems on your busy pages count more">
                <Dial value={score} size={phone ? 76 : 88} stroke={8} big />
              </div>
              <div className="min-w-0 flex-1">
                <h2 className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[22px] font-semibold tracking-[-0.02em]">
                  {score === null ? 'Site check' : toneOf(score).word}
                  {score !== null && earlier && (
                    <Sign now={score} before={earlier.score} points than="at the check before" />
                  )}
                </h2>
                <p
                  className="mt-1 flex flex-wrap gap-x-3 text-[15px] text-muted"
                  title={`${plural(s.pages ?? latest.pages_crawled, 'page')} checked${s.limited ? ', as many as AUDIT_PAGES allows' : ''}`}
                >
                  <span>{plural(s.pages ?? latest.pages_crawled, 'page')}</span>
                  {latest.finished_at && <span>{timeAgo(latest.finished_at)}</span>}
                  {s.fixedIssues ? <b className="font-semibold text-up-good">{s.fixedIssues} fixed</b> : null}
                  {s.newIssues ? <b className="font-semibold text-down-bad">{s.newIssues} new</b> : null}
                </p>
              </div>
              {history.length > 1 && (
                <div
                  className="flex h-12 items-end gap-1.5 max-sm:hidden"
                  role="img"
                  aria-label={`The last ${history.length} checks: ${history.map((h) => h.score).join(', ')}`}
                >
                  {history.map((h) => (
                    <i
                      key={h.id}
                      title={`${shortDate(h.started_at)}: ${h.score}`}
                      className="w-2.5 rounded-[3px] bg-bar"
                      style={{ height: `${Math.max(6, h.score ?? 0)}%`, opacity: h.id === latest.id ? 1 : 0.4 }}
                    />
                  ))}
                </div>
              )}
              {canEdit &&
                !running &&
                (phone ? (
                  <button
                    type="button"
                    onClick={() => void run()}
                    disabled={busy}
                    aria-label="Check again"
                    className="press grid h-11 w-11 shrink-0 place-items-center rounded-full bg-hover"
                  >
                    {busy ? <Spinner size={16} /> : <Icon name="refresh" size={18} />}
                  </button>
                ) : (
                  <Button icon="refresh" loading={busy} onClick={() => void run()}>
                    Check again
                  </Button>
                ))}
            </div>
            <div className="stats stats-3 border-t border-line">
              {(['error', 'warning', 'notice'] as const).map((k) => {
                const n = (k === 'error' ? s.errors : k === 'warning' ? s.warnings : s.notices) ?? 0;
                return (
                  <Stat
                    key={k}
                    label={<Status tone={n ? SEV[k].tone : 'neutral'}>{SEV[k].label}s</Status>}
                    value={compact(n)}
                    active={sev === k}
                    onClick={() => setParam('sev', sev === k ? null : k)}
                  />
                );
              })}
            </div>
          </section>

          <section className="card rise min-w-0 p-3" style={{ '--i': 1 } as CSSProperties}>
            <h3 className="card-h mb-1 flex min-h-8 items-center justify-between gap-2 px-2">
              What to fix
              {sev !== 'all' && (
                <button
                  type="button"
                  onClick={() => setParam('sev', null)}
                  className="press flex h-9 items-center gap-1.5 rounded-full bg-hover px-3.5 text-[15px] font-medium"
                >
                  {SEV[sev].label}s <Icon name="x" size={13} />
                </button>
              )}
            </h3>
            {issues.length ? (
              // What is wrong, and how much of the site it touches. How to mend it, and where, is one press
              // away.
              <Lines
                rows={issues}
                first={12}
                id={(i) => i.type}
                icon={(i) => (
                  <i
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ background: SEV[i.severity].dot }}
                    title={SEV[i.severity].label}
                  />
                )}
                name={(i) => i.title.replace(/ \([^)]*\)$/, '')}
                bar={(i) => (i.count / Math.max(1, s.pages ?? latest.pages_crawled)) * 100}
                hue={(i) => SEV[i.severity].dot}
                title={(i) =>
                  `${SEV[i.severity].label}: ${i.title}, on ${plural(i.count, 'page')}. Press for how to fix it`
                }
                onOpen={setOpen}
                cols={[
                  { key: 'n', w: 40, strong: true, get: (i) => compact(i.count) },
                  { key: 'go', w: 14, get: () => <Icon name="chevronRight" size={14} className="text-faint" /> },
                ]}
              />
            ) : (
              <div className="py-8 text-center">
                <Status tone="good">No {sev === 'all' ? 'problems' : `${sev}s`} found</Status>
              </div>
            )}
          </section>
        </>
      ) : null}

      <IssuePages audit={latest} issue={open} onClose={() => setOpen(null)} />
    </div>
  );
}
