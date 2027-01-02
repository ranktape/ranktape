import { useState, type CSSProperties } from 'react';
import { ApiError, send, useData, type Row } from '../../api';
import { useApp } from '../../context';
import { compact, money, timeAgo } from '../../format';
import { LAUNCH_KIT, trackedLink } from '../../launchKit';
import { CodeBlock, IconButton, InfoTip, Tabs, useCopy } from '../../components/ui';
import { Lines } from '../../components/Lines';
import { BrandIcon, SiteIcon } from '../../components/logos';
import { CopyPrompt } from './shared';
import { Icon } from '../../components/icons';
import { Panes } from '../../components/Panes';
import { usePhone } from '../../media';
import { FirstLinksCard } from './FirstLinks';
import { RuleQuote, ShieldCard, type ShieldView } from './Shield';

interface IndexNow {
  key: string | null;
  keyFileUrl: string | null;
  verified: boolean;
  lastSubmitAt: number | null;
  lastStatus: string | null;
  knownPages: number;
  pending: number;
  recent: Array<{ path: string; submitted_at: number | null }>;
  ok?: boolean;
  message?: string;
}

function IndexNowCard() {
  const { base, isAdmin, canEdit, isDemo } = useApp();
  const st = useData<IndexNow>(`${base}/indexnow`);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [byHand, setByHand] = useState(false);
  const s = st.data;
  const act = async (path: 'key' | 'verify' | 'resubmit') => {
    setBusy(path);
    setMsg(null);
    try {
      const r = await send<IndexNow>('POST', `${base}/indexnow/${path}`);
      if (path === 'verify')
        setMsg(
          r.ok
            ? { text: 'Verified. New pages are now sent by themselves.', ok: true }
            : { text: r.message ?? 'Not verified yet.', ok: false },
        );
      if (path === 'resubmit')
        setMsg({ text: `All ${compact(r.knownPages)} pages go to Bing again within a few minutes.`, ok: true });
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'demo')) setMsg({ text: (e as Error).message, ok: false });
    }
    setBusy('');
    st.reload();
  };

  if (!s) return <section className="card h-40 motion-safe:animate-pulse" aria-busy="true" />;
  const verified = Boolean(s.key && s.verified);

  return (
    <section className="card rise min-w-0 p-4 sm:p-6" style={{ '--i': 3 } as CSSProperties} aria-label="Bing">
      <header className="flex min-h-9 items-center gap-2.5">
        <BrandIcon name="Bing" size={20} />
        <h2 className="card-h flex items-center gap-1">
          {verified ? 'Bing knows your new pages' : 'Tell Bing about new pages'}
          <InfoTip>
            {verified
              ? `New pages go to Bing by themselves${s.lastSubmitAt ? `, last ${timeAgo(s.lastSubmitAt)}` : ''}. `
              : ''}
            Bing feeds Copilot, DuckDuckGo and ChatGPT search.
          </InfoTip>
        </h2>
        {verified && canEdit && !isDemo && (
          <button
            type="button"
            disabled={busy === 'resubmit'}
            onClick={() => void act('resubmit')}
            aria-label="Send all again"
            title="Send all again, after a big change to your site"
            className="press ml-auto grid h-10 w-10 place-items-center rounded-xl text-muted hover:bg-hover hover:text-ink disabled:opacity-40"
          >
            <Icon name="refresh" size={18} />
          </button>
        )}
      </header>

      {!s.key ? (
        isAdmin && !isDemo ? (
          <button
            type="button"
            disabled={busy === 'key'}
            onClick={() => void act('key')}
            className="press mt-3 inline-flex h-11 items-center gap-2 rounded-xl bg-s1 px-5 text-[16px] font-semibold text-on-s1 disabled:opacity-40"
          >
            Set it up
          </button>
        ) : (
          <p className="mt-2 text-[16px] text-muted">An admin of this workspace can set this up.</p>
        )
      ) : !verified ? (
        <div className="mt-3">
          <div className="flex flex-wrap gap-2">
            <CopyPrompt
              primary
              text={`Add a text file named ${s.key}.txt at the root of the website, so it opens at ${s.keyFileUrl}, containing only this line:\n${s.key}\n\nIt is the IndexNow key that lets RankTape tell Bing about new pages. Change nothing else on the site. Deploy it the way this site is usually deployed (ask me first if you're not allowed to deploy), then tell me it's live.`}
              label="Give it to my AI"
            />
            {isAdmin && !isDemo && (
              <button
                type="button"
                disabled={busy === 'verify'}
                onClick={() => void act('verify')}
                title="When the file is live"
                className="press inline-flex h-10 items-center gap-2 rounded-xl bg-hover px-4 text-[16px] font-medium disabled:opacity-40"
              >
                <Icon name="check" size={14} /> Check
              </button>
            )}
            <button
              type="button"
              aria-expanded={byHand}
              aria-label="By hand"
              title="By hand"
              onClick={() => setByHand(!byHand)}
              className="press grid h-10 w-10 place-items-center rounded-xl text-muted hover:bg-hover hover:text-ink"
            >
              <Icon name="chevronDown" size={16} className={`transition-transform ${byHand ? 'rotate-180' : ''}`} />
            </button>
          </div>
          {byHand && (
            <ol className="fade-in mt-4 space-y-3 text-[16px]">
              <li className="min-w-0">
                <span className="font-semibold">1.</span> A file named{' '}
                <code className="break-all font-mono text-[15px]">{s.key}.txt</code> with only this inside:
                <div className="mt-2 min-w-0">
                  <CodeBlock code={s.key} />
                </div>
              </li>
              <li className="min-w-0">
                <span className="font-semibold">2.</span> Live at{' '}
                <a href={s.keyFileUrl!} target="_blank" rel="noreferrer" className="break-all underline">
                  {s.keyFileUrl}
                </a>
              </li>
            </ol>
          )}
        </div>
      ) : (
        <>
          <div className="stand">
            <span className="stand-now">
              <span className="num">{compact(s.knownPages)}</span>
              <span className="text-[16px] text-muted">{s.knownPages === 1 ? 'page' : 'pages'}</span>
            </span>
            {s.pending > 0 && (
              <span className="steps-fact" title="Waiting to be sent">
                <Icon name="history" size={19} className="text-muted" />
                <b className="num">{compact(s.pending)}</b>
              </span>
            )}
          </div>
          <Lines
            rows={s.recent}
            id={(r) => r.path}
            name={(r) => r.path}
            first={4}
            empty={null}
            cols={[
              {
                key: 'sent',
                w: 30,
                get: (r) => (
                  <Icon
                    name={r.submitted_at ? 'check' : 'history'}
                    size={17}
                    className={r.submitted_at ? 'text-up-good' : 'text-muted'}
                  />
                ),
                title: (r) => (r.submitted_at ? `Sent ${timeAgo(r.submitted_at)}` : 'Waiting to be sent'),
              },
            ]}
          />
        </>
      )}
      {msg && (
        <p className="mt-3 text-[16px]" style={{ color: msg.ok ? 'var(--up-good)' : 'var(--down-bad)' }}>
          {msg.text}
        </p>
      )}
    </section>
  );
}

const GROUPS = ['All', 'Communities', 'Launch platforms', 'Directories', 'Local & India'] as const;
/** As short as a tab wants them. */
const GROUP: Record<(typeof GROUPS)[number], string> = {
  All: 'All',
  Communities: 'Talk',
  'Launch platforms': 'Launch',
  Directories: 'Lists',
  'Local & India': 'Local',
};

/** What a place brings, as the line it draws: one tall day, a slow climb, people nearby, or a link that stays. */
const SHAPES: Record<string, string> = {
  Spike: 'M1 15H9L13 2L17 15H33',
  Steady: 'M1 14C9 13 14 10 20 7S29 3 33 2',
  Backlink: 'M1 15H12V7H33',
  Local: 'M1 15H8V9H16V12H24V6H33',
};
const EFFORT = ['Low', 'Medium', 'High'];
function Brings({ gives, effort }: { gives: string; effort: string }) {
  return (
    <span className="flex items-center gap-3" title={`${gives}, ${effort.toLowerCase()} effort`}>
      <svg
        width="34"
        height="17"
        viewBox="0 0 34 17"
        fill="none"
        stroke="var(--d1)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        role="img"
        aria-label={gives}
      >
        <path d={SHAPES[gives] ?? SHAPES.Steady} />
      </svg>
      <span className="flex gap-1 max-sm:hidden" role="img" aria-label={`${effort} effort`}>
        {EFFORT.map((e, i) => (
          <i
            key={e}
            className={`h-2 w-2 rounded-full ${i <= EFFORT.indexOf(effort) ? 'bg-[var(--ink-2)]' : 'bg-[var(--s1-bar)]'}`}
          />
        ))}
      </span>
    </span>
  );
}

function LaunchKitCard() {
  const { base, site } = useApp();
  const results = useData<Row[]>(`${base}/breakdown?dim=utm_source&limit=100&period=90d&f.utm_medium=launch-kit`);
  const byId = new Map((results.data ?? []).map((r) => [r.name, r]));
  const [group, setGroup] = useState<(typeof GROUPS)[number]>('All');
  const [copied, copy] = useCopy();
  const [openPlace, setOpenPlace] = useState<string | null>(null);
  // Each place's own written rules (the Shield), quoted with their page.
  const shield = useData<ShieldView>(`${base}/shield`);
  const places = LAUNCH_KIT.filter((p) => group === 'All' || p.group === group).sort(
    (a, b) => (byId.get(b.id)?.visitors ?? 0) - (byId.get(a.id)?.visitors ?? 0),
  );
  const visitors = (results.data ?? []).reduce((a, r) => a + r.visitors, 0);
  const revenue = (results.data ?? []).reduce((a, r) => a + r.revenue, 0);

  return (
    <section
      className="card rise min-w-0 p-4 sm:p-6"
      style={{ '--i': 1 } as CSSProperties}
      aria-label="Where to post it"
    >
      <header className="flex min-h-9 items-center gap-1">
        <h2 className="card-h">Where to post it</h2>
        <InfoTip>
          Each place has a link of its own, so you see which one brought visitors and buyers. Read a place's rules
          first: spam gets accounts banned.
        </InfoTip>
        {visitors > 0 && (
          <span className="ml-auto flex items-center gap-2 text-[16px]" title="Brought in 90 days">
            <Icon name="visitors" size={18} className="text-muted" />
            <b className="num">{compact(visitors)}</b>
            {revenue > 0 && <span className="tnum text-muted">{money(revenue, site.currency, { compact: true })}</span>}
          </span>
        )}
      </header>
      <Tabs value={group} onChange={setGroup} options={GROUPS.map((g) => [g, GROUP[g]])} />
      <Lines
        rows={places}
        id={(p) => p.id}
        icon={(p) => <SiteIcon domain={new URL(p.url).hostname} size={22} />}
        name={(p) => p.name}
        first={8}
        cols={[
          ...(visitors > 0
            ? [
                {
                  key: 'n',
                  w: 52,
                  phone: 44,
                  strong: true,
                  get: (p: (typeof places)[number]) => (byId.get(p.id) ? compact(byId.get(p.id)!.visitors) : ''),
                  title: (p: (typeof places)[number]) =>
                    byId.get(p.id)?.revenue ? money(byId.get(p.id)!.revenue, site.currency) : undefined,
                },
              ]
            : []),
          { key: 'gives', w: 92, phone: 40, get: (p) => <Brings gives={p.gives} effort={p.effort} /> },
        ]}
        onOpen={(p) => setOpenPlace(openPlace === p.id ? null : p.id)}
        isOpen={(p) => openPlace === p.id}
        side={(p) => (
          <IconButton
            icon={copied === p.id ? 'check' : 'copy'}
            size={17}
            label={copied === p.id ? 'Copied' : `Copy the link for ${p.name}`}
            onClick={() => copy(trackedLink(site.domain, p.id), p.id)}
          />
        )}
        body={(p) => {
          const rules = shield.data?.places[p.id] ?? [];
          return (
            <div className="fade-in max-w-[640px] px-1.5 pb-4 pt-1 text-[16px] leading-relaxed text-ink-2 sm:pl-12 sm:pr-2.5">
              {p.how}
              {rules.length > 0 && (
                <div data-their-rules={p.id} className="mt-3 space-y-2.5">
                  <div className="font-medium text-ink">Their rules</div>
                  {rules.map((x) => (
                    <RuleQuote key={x.id} rule={x} />
                  ))}
                </div>
              )}
              <a
                href={p.url}
                target="_blank"
                rel="noreferrer"
                className="press mt-3 inline-flex h-10 items-center gap-2 rounded-xl bg-hover px-3.5 text-[15px] font-medium text-ink"
              >
                Open {p.name} <Icon name="external" size={14} />
              </a>
            </div>
          );
        }}
      />
    </section>
  );
}

/**
 * The day you show it to people: who links to new websites first, where to post it, what never to do, and
 * Bing.
 */
export function LaunchTab() {
  const phone = usePhone();
  const [links, post, check, bing] = [
    <FirstLinksCard key="links" />,
    <LaunchKitCard key="post" />,
    <ShieldCard key="check" />,
    <IndexNowCard key="bing" />,
  ];
  if (!phone)
    return (
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        <div className="min-w-0 space-y-4">
          {links}
          {check}
        </div>
        <div className="min-w-0 space-y-4">
          {post}
          {bing}
        </div>
      </div>
    );
  return (
    <Panes
      id="launch"
      panes={[
        { key: 'links', label: 'First links', icon: 'links', body: links },
        { key: 'post', label: 'Post it', icon: 'share', body: post },
        { key: 'check', label: 'Check', icon: 'lock', body: check },
        { key: 'bing', label: 'Bing', icon: 'globe', body: bing },
      ]}
    />
  );
}
