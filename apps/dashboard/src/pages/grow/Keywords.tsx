import { Stats } from '../../components/ui';
import { useMemo, useState } from 'react';
import { useApp } from '../../context';
import { Icon } from '../../components/icons';
import { Lines } from '../../components/Lines';
import { OrgIcon } from '../../components/logos';
import { CopyPrompt, Tally } from './shared';
import { pageName } from './trafficKit';
import type { Keyword, Report } from './types';

type Lens = 'all' | 'specialty' | 'wide' | 'missing';

const ENGINE: Record<string, string> = { google: 'Google', bing: 'Microsoft', duckduckgo: 'DuckDuckGo' };
const INTENT: Record<string, string> = {
  buy: 'Buying',
  compare: 'Comparing',
  learn: 'Learning',
  brand: 'Your name',
  other: '',
};

function buildPrompt(domain: string, k: Keyword): string {
  return `Build a page on ${domain} for the search "${k.text}"${k.suggestPage ? ` at ${k.suggestPage}` : ''}. Use my existing page template and components so the design doesn't change, and run the page locally only. Answer that one search in full in the first screen, using real details from my product. No filler, no made-up numbers or reviews. Add it to the sitemap and link to it from a related page. Don't deploy until I've looked at it.`;
}

/** What people really type, and whether you have a page for it. */
export function KeywordsTab({ report }: { report: Report }) {
  const { site } = useApp();
  const [lens, setLens] = useState<Lens>('all');
  const kw = report.keywords.keywords.filter((k) => k.intent !== 'brand');
  const rows = useMemo(() => {
    const f = lens === 'all' ? kw : lens === 'missing' ? kw.filter((k) => !k.page) : kw.filter((k) => k.reach === lens);
    return [...f].sort((a, b) => b.demand - a.demand);
  }, [kw, lens]);
  const hi = Math.max(...kw.map((k) => k.demand), 1);
  const lo = Math.min(...kw.map((k) => k.demand), hi);
  const width = (d: number) => (hi === lo ? 100 : 12 + ((d - lo) / (hi - lo)) * 88);
  const have = kw.filter((k) => k.page).length;
  const special = kw.filter((k) => k.reach === 'specialty');
  const specialHave = special.filter((k) => k.page).length;
  const questions = report.keywords.questions ?? [];

  if (!kw.length) {
    return (
      <div className="card px-6 py-12 text-center">
        <h2 className="card-h">No searches found yet</h2>
        <p className="mx-auto mt-1 max-w-md text-[16px] text-muted">
          Say what you do in your home page's title, then test again.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <Stats>
        <Tally
          value={`${have}/${kw.length}`}
          label="Have a page"
          onClick={() => setLens('all')}
          active={lens === 'all'}
        />
        <Tally
          value={`${specialHave}/${special.length}`}
          label="Your specialty"
          onClick={() => setLens('specialty')}
          active={lens === 'specialty'}
        />
        <Tally
          value={kw.length - special.length}
          label="Wider"
          onClick={() => setLens('wide')}
          active={lens === 'wide'}
        />
        <Tally
          value={kw.length - have}
          label="No page"
          onClick={() => setLens('missing')}
          active={lens === 'missing'}
        />
      </Stats>

      <section className="card rise p-4 sm:p-6" style={{ '--i': 1 } as React.CSSProperties} aria-label="Searches">
        <Lines
          rows={rows}
          id={(k) => k.text}
          first={12}
          name={(k) => k.text}
          note={(k) => INTENT[k.intent]}
          bar={(k) => width(k.demand)}
          hue={(k) => (k.page ? 'var(--d1)' : 'var(--prev)')}
          cols={[
            {
              key: 'engines',
              w: 58,
              phone: 0,
              get: (k) => (
                <span className="flex items-center gap-1.5">
                  {k.engines.map((e) => (
                    <OrgIcon key={e} org={ENGINE[e] ?? e} size={14} />
                  ))}
                </span>
              ),
              title: (k) =>
                k.engines.length ? `Suggested by ${k.engines.map((e) => ENGINE[e] ?? e).join(', ')}` : undefined,
            },
            {
              key: 'page',
              w: 150,
              phone: 26,
              get: (k) =>
                k.page ? (
                  <span className="inline-flex max-w-full items-center gap-1 text-muted">
                    <Icon name="check" size={15} className="shrink-0 text-up-good" />
                    <span className="truncate max-sm:hidden">{pageName(k.page)}</span>
                  </span>
                ) : (
                  ''
                ),
              title: (k) => k.page ?? 'No page yet',
            },
          ]}
          side={(k) =>
            k.page ? (
              <span className="w-10 shrink-0" />
            ) : (
              <CopyPrompt icon text={buildPrompt(site.domain, k)} id={k.text} label="build this page" done="Copied" />
            )
          }
        />
      </section>

      {questions.length > 0 && (
        <section
          className="card rise p-4 sm:p-6"
          style={{ '--i': 2 } as React.CSSProperties}
          aria-label="Questions people ask"
        >
          <header className="mb-2 flex min-h-9 items-center justify-between gap-2">
            <h3 className="card-h">Questions people ask</h3>
            <CopyPrompt
              text={`Add short, direct answers to these questions on the right pages of ${site.domain}, as a real heading followed by a one or two sentence answer. Only use facts from my product, and ask me if you don't know one. Keep my design.\n\n${questions
                .slice(0, 12)
                .map((q) => `- ${q}`)
                .join('\n')}\n\nWork on a local branch and don't deploy.`}
            />
          </header>
          <ul className="grid grid-cols-1 gap-x-8 gap-y-2 text-[16px] sm:grid-cols-2">
            {questions.slice(0, 12).map((q) => (
              <li key={q} className="truncate" title={q}>
                {q}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
