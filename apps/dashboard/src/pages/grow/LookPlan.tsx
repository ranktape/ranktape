import type { CSSProperties, ReactNode } from 'react';
import { Icon } from '../../components/icons';
import { Lines as Rows } from '../../components/Lines';
import { BrandIcon, SiteIcon } from '../../components/logos';
import { kindSays, metOn, sitesSay, waySays, type Look, type Near, type Plan, type Way } from './lookSay';
import type { PaneDef } from '../../components/Panes';
import { CopyPrompt } from './shared';

/**
 * What to do about a search, under the two pages it comes from: the page to make, drawn the way it would
 * stand in a browser, easier searches to press, and the pages others wrote where the owner could stand too.
 */

/** Lines of a page nobody has written yet. */
function Lines({ n, seed }: { n: number; seed: number }) {
  return (
    <span aria-hidden className="mt-2 block space-y-1.5">
      {Array.from({ length: n }, (_, i) => (
        <span
          key={i}
          className="lk-line block"
          style={{ width: `${i === n - 1 ? 38 + ((seed * 17) % 30) : 92 - ((seed * 7 + i * 5) % 12)}%` }}
        />
      ))}
    </span>
  );
}

/** The page as it would look, with the owner's own facts as the two gaps only they can fill. */
function Drawn({ p, domain }: { p: Plan; domain: string }) {
  return (
    <div className="lk-page mt-3">
      <p className="flex items-center gap-2 border-b border-[var(--border)] px-4 py-2.5 text-[15px] text-muted">
        <SiteIcon domain={domain} size={16} />
        <span className="min-w-0 truncate">
          {domain}
          <span className="text-ink">{p.page ?? p.address}</span>
        </span>
      </p>
      <div className="px-5 pb-6 pt-5 sm:px-7">
        <p
          className="lk-in text-[23px] font-semibold leading-tight tracking-tight [overflow-wrap:anywhere]"
          style={{ '--i': 0 } as CSSProperties}
        >
          {p.title}
        </p>
        {p.first ? (
          <p className="lk-in mt-2 text-[17px] leading-relaxed text-ink-2" style={{ '--i': 1 } as CSSProperties}>
            {p.first}
          </p>
        ) : (
          <Lines n={2} seed={3} />
        )}
        <ul className="mt-5 grid grid-cols-1 gap-x-8 gap-y-5 sm:grid-cols-2">
          {p.parts.slice(0, 4).map((part, i) => (
            <li key={part} className="lk-in min-w-0" style={{ '--i': i + 2 } as CSSProperties}>
              <span className="block text-[17px] font-medium leading-snug">{part}</span>
              <Lines n={2} seed={i + 1} />
            </li>
          ))}
        </ul>
        <ul className="mt-6 grid grid-cols-1 gap-2 sm:grid-cols-2" aria-label="Only you know">
          {p.bring.map((b, i) => (
            <li key={b} className="lk-in lk-gap" style={{ '--i': i + 6 } as CSSProperties}>
              <Icon name="edit" size={16} className="mt-0.5 shrink-0" />
              <span className="min-w-0">{b}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function Easier({ near, most, onLook }: { near: Near[]; most: number; onLook: ((q: string) => void) | null }) {
  const few = near.some((n) => n.sites !== null && n.sites < 10);
  return (
    <section
      className="card rise p-4 sm:p-6"
      style={{ '--i': 4 } as CSSProperties}
      aria-label={few ? 'Easier to win' : 'People also type'}
    >
      <h2 className="card-h mb-1 flex min-h-9 items-center">{few ? 'Easier to win' : 'People also type'}</h2>
      <Rows
        rows={near.slice(0, most)}
        id={(n) => n.search}
        name={(n) => n.search}
        title={(n) => (n.sites === null ? undefined : `${sitesSay(n.sites)} made a page for exactly this`)}
        cols={[
          {
            key: 'sites',
            head: 'Sites',
            w: 92,
            phone: 58,
            get: (n) => (n.sites === null ? '' : n.sites < 1 ? 'nobody' : n.sites >= 25 ? '25+' : n.sites),
          },
        ]}
        onOpen={onLook ? (n) => onLook(n.search) : undefined}
        wrap
      />
    </section>
  );
}

/** What stands on other people's pages, and what is left on the owner's: a press opens the page. */
function Ways({ l, ways, domain, give }: { l: Look; ways: Way[]; domain: string; give: ReactNode }) {
  const lead = ways[0]!.do === 'lead';
  return (
    <section
      className="card rise min-w-0 p-4 sm:p-6"
      style={{ '--i': 5 } as CSSProperties}
      aria-label="How to get there"
    >
      <header className="mb-1 flex min-h-9 items-center gap-1">
        <h2 className="card-h flex-1">
          {lead ? 'You’re first' : ways.every((w) => w.do === 'be-on') ? 'Get onto these' : 'How to get there'}
        </h2>
        {give}
      </header>
      <ol>
        {ways.map((w, i) => {
          const on = w.do === 'be-on';
          const s = waySays(w, l.ai.state === 'here');
          const href = on ? w.url : 'page' in w ? w.page : '';
          return (
            <li key={i} className="lk-in min-w-0" style={{ '--i': i } as CSSProperties}>
              <a
                href={href || undefined}
                target="_blank"
                rel="noreferrer noopener"
                title={on ? w.title : s.why}
                className="line-row press line-press"
              >
                <span className="grid w-6 shrink-0 place-items-center">
                  <SiteIcon domain={on ? w.host : domain} size={22} />
                </span>
                <span className="flex min-w-0 flex-1 items-baseline gap-2">
                  <span className="truncate text-[16px] font-medium">{on ? w.host : s.what}</span>
                  <span className="min-w-0 truncate text-[15px] text-muted max-sm:hidden">
                    {on ? kindSays(w.kind) : ''}
                  </span>
                </span>
                {on && (
                  <span
                    className="flex shrink-0 items-center gap-1.5"
                    role="img"
                    aria-label={`On ${metOn(l, w.host).join(' and ')}`}
                    title={`On ${metOn(l, w.host).join(' and ')}`}
                  >
                    {metOn(l, w.host).map((x) => (
                      <BrandIcon key={x} name={x} size={16} />
                    ))}
                  </span>
                )}
                {href && <Icon name="external" size={16} className="shrink-0 text-muted" />}
              </a>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** What to do about it, in up to three parts: the page to make, easier searches, and the pages others wrote. */
export function lookPlan({
  l,
  domain,
  prompt,
  canEdit,
  onLook,
}: {
  l: Look;
  domain: string;
  prompt: string;
  canEdit: boolean;
  onLook: ((q: string) => void) | null;
}): Array<PaneDef | null> {
  const plan = l.plan?.state === 'here' ? l.plan.side : null;
  const planning = l.plan?.state === 'asking';
  const first = l.google.state === 'here' && l.google.side.place === 1;
  const near = l.near ?? [];
  // The drawn page says "make" and "better" itself, so the list keeps what stands on other people's pages.
  const drawn = Boolean(plan) && !first;
  const ways = l.ways.filter((w) => !(drawn && (w.do === 'make' || w.do === 'better')));
  const work = l.ways.some((w) => w.do !== 'lead');
  const give = canEdit && work && <CopyPrompt icon text={prompt} id={`look:${l.query}`} label="Give it to my AI" />;
  return [
    drawn && plan
      ? {
          key: 'page',
          label: 'Your page',
          icon: 'edit',
          body: (
            <section
              className="card rise min-w-0 p-4 sm:p-6"
              style={{ '--i': 3 } as CSSProperties}
              aria-label="The page to make"
            >
              <header className="flex min-h-9 items-center gap-1">
                <h2 className="card-h flex-1">{plan.page ? 'Make this page better' : 'Make this page'}</h2>
                {give}
              </header>
              <Drawn p={plan} domain={domain} />
            </section>
          ),
        }
      : planning
        ? {
            key: 'page',
            label: 'Your page',
            icon: 'edit',
            body: (
              <section
                className="card rise min-w-0 p-4 sm:p-6"
                style={{ '--i': 3 } as CSSProperties}
                aria-busy="true"
                aria-label="Working out the page to make"
              >
                <span className="lk-ghost block h-7 w-48" />
                <span className="lk-ghost mt-6 block h-[260px]" />
              </section>
            ),
          }
        : null,
    near.length > 0
      ? { key: 'near', label: 'Easier', icon: 'search', body: <Easier near={near} most={8} onLook={onLook} /> }
      : null,
    ways.length > 0
      ? {
          key: 'ways',
          label: 'Get on',
          icon: 'links',
          body: <Ways l={l} ways={ways} domain={domain} give={!drawn && !planning && give} />,
        }
      : null,
  ];
}
