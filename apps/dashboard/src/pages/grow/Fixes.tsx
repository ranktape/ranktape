import { useState } from 'react';
import { SECTIONS } from '@ranktape/engine/types';
import { useApp } from '../../context';
import { Icon } from '../../components/icons';
import { Lines } from '../../components/Lines';
import { CodeBlock } from '../../components/ui';
import { WhySource } from '../../components/WhySource';
import { CopyPrompt, SevDot, fixPrompt, useCli } from './shared';
import type { Check, RankedFix, Report, SectionId } from './types';

/** The page a line of proof is about, the way an owner says it: /pricing, not the whole address. */
function pageOf(url: string | undefined): string {
  if (!url) return '';
  try {
    const u = new URL(url);
    return decodeURIComponent(u.pathname) + u.search;
  } catch {
    return url;
  }
}

/** The same words said twice (a page's "robots" line and its "googlebot" line) are shown once. */
function sawOnce(saw: string | undefined): string {
  if (!saw) return '';
  const parts = saw.split(/[\s,]+/).filter(Boolean);
  return parts.length > 1 && parts.every((p) => /^[a-z-]+$/.test(p)) ? [...new Set(parts)].join(', ') : saw;
}

function FixDetail({ fix, check }: { fix: RankedFix; check?: Check }) {
  const { site } = useApp();
  const cli = useCli();
  return (
    // Opens to its own height: the rows under it move down, nothing is drawn over them.
    <div className="open-in">
      <div className="space-y-3 pb-3 pt-1 text-[16px] leading-relaxed">
        {check?.evidence && check.evidence.length > 0 && (
          <ul className="space-y-1.5 rounded-xl bg-[var(--sunken)] p-3 text-[15px] text-ink-2">
            {check.evidence.slice(0, 6).map((e, i) => {
              const page = pageOf(e.url);
              const saw = sawOnce(e.saw);
              return (
                <li key={i} className="flex gap-2">
                  <Icon name="eye" size={13} className="mt-[3px] shrink-0 text-muted" />
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {page && <span className="font-medium text-ink">{page}</span>}
                    {page && saw && <span className="text-muted"> · </span>}
                    {saw && <span className={page ? 'text-muted' : ''}>{saw}</span>}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {check?.sources?.length ? <WhySource ids={check.sources} /> : null}
        <p className="[overflow-wrap:anywhere]">{fix.how}</p>
        {fix.code && (
          <div className="min-w-0">
            {fix.code.file && (
              <div className="mb-1 font-mono text-[15px] text-muted [overflow-wrap:anywhere]">{fix.code.file}</div>
            )}
            <CodeBlock code={fix.code.text} />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {fix.who === 'agent' ? (
            <CopyPrompt primary text={fixPrompt(site.domain, cli, fix)} id={fix.id} />
          ) : (
            <span className="inline-flex items-center gap-1.5 text-[15px] text-muted">
              <Icon name="user" size={13} /> Only you can do this one
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

/** How long it takes, who does it and when it can work, for whoever points at it. */
const says = (f: RankedFix) =>
  `Takes ${f.effort}. ${f.who === 'agent' ? 'Your AI can do it' : 'Only you can do it'}. ${f.speed === 'today' ? 'Works today' : `Works in ${f.speed}`}.`;

const statusOf = (r: Report, f: RankedFix) => r.checks.find((c) => c.id === f.id)?.status ?? 'warn';

/** One thing to do first, big. Everything else is one line until you open it. */
export function FixesTab({
  report,
  section,
  onClear,
}: {
  report: Report;
  section: SectionId | null;
  onClear: () => void;
}) {
  const { site } = useApp();
  const cli = useCli();
  const [open, setOpen] = useState<string | null>(null);
  const list = section ? report.fixes.filter((f) => f.section === section) : report.fixes;
  const [first, ...rest] = list;

  if (!first) {
    return (
      <div className="card flex flex-col items-center gap-3 px-6 py-14 text-center">
        <span className="grid h-12 w-12 place-items-center rounded-full bg-s1 text-on-s1">
          <Icon name="check" size={22} />
        </span>
        <div className="text-[22px] font-semibold tracking-tight">
          {section ? `Nothing to fix under ${SECTIONS[section].title}` : 'Nothing left to fix'}
        </div>
        {section && (
          <button type="button" onClick={onClear} className="text-sm text-muted underline">
            See all fixes
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {section && (
        <div className="flex items-center gap-2 text-[16px]">
          <span className="font-medium">{SECTIONS[section].question}</span>
          <button
            type="button"
            onClick={onClear}
            className="press grid h-9 w-9 place-items-center rounded-full text-muted hover:bg-hover"
            aria-label="Show all"
            title="Show all"
          >
            <Icon name="x" size={15} />
          </button>
        </div>
      )}

      <section className="card rise p-4 sm:p-6" aria-label="Do this first">
        <p className="mb-2 flex items-center gap-2 text-[15px] text-muted">
          <SevDot status={statusOf(report, first)} /> Do this first
        </p>
        <h2 className="max-w-3xl text-balance text-[24px] font-semibold leading-[1.18] tracking-tight sm:text-[28px]">
          {first.what}
        </h2>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {first.who === 'agent' && <CopyPrompt primary text={fixPrompt(site.domain, cli, first)} id={first.id} />}
          <button
            type="button"
            onClick={() => setOpen(open === first.id ? null : first.id)}
            aria-expanded={open === first.id}
            className="press inline-flex h-10 items-center gap-1.5 rounded-xl bg-hover px-4 text-[16px] font-medium"
          >
            How{' '}
            <Icon
              name="chevronDown"
              size={15}
              className={`text-muted transition-transform ${open === first.id ? 'rotate-180' : ''}`}
            />
          </button>
          <span className="ml-1 text-[15px] text-muted" title={says(first)}>
            {first.effort}
          </span>
        </div>
        {open === first.id && (
          <div className="mt-4 max-w-3xl">
            <FixDetail fix={first} check={report.checks.find((c) => c.id === first.id)} />
          </div>
        )}
      </section>

      {rest.length > 0 && (
        <section
          className="card rise p-4 sm:px-6 sm:py-4"
          style={{ '--i': 1 } as React.CSSProperties}
          aria-label="And then"
        >
          <Lines
            rows={rest}
            id={(f) => f.id}
            icon={(f) => <SevDot status={statusOf(report, f)} />}
            name={(f) => f.what}
            title={says}
            wrap
            cols={[
              { key: 'effort', w: 78, phone: 0, get: (f) => f.effort },
              {
                key: 'who',
                w: 28,
                phone: 24,
                get: (f) => (
                  <Icon
                    name={f.who === 'agent' ? 'ai' : 'user'}
                    size={17}
                    className="inline-block align-middle text-muted"
                    aria-label={f.who === 'agent' ? 'Your AI can do it' : 'Only you can do it'}
                  />
                ),
              },
            ]}
            first={8}
            onOpen={(f) => setOpen(open === f.id ? null : f.id)}
            isOpen={(f) => open === f.id}
            body={(f) => (
              <div className="px-2 pb-3 sm:pl-11">
                <FixDetail fix={f} check={report.checks.find((c) => c.id === f.id)} />
              </div>
            )}
          />
        </section>
      )}
    </div>
  );
}
