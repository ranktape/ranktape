import { useEffect, useRef, useState } from 'react';
import { ApiError, send, toast, useData } from '../../api';
import { useApp } from '../../context';
import { useLiveEvent } from '../../live';
import { navigate } from '../../router';
import { GoogleNote } from '../../components/GoogleNote';
import { GoogleSheet, ToGoogle, told } from '../../components/ToGoogle';
import { Icon } from '../../components/icons';
import { GuideStepRows, PlatformMark } from '../../components/setup';
import { CodeBlock, CopyField, LiveDot, Spinner } from '../../components/ui';
import type { ProofWay } from '@ranktape/shared/src/google-proof';
import { CopyPrompt } from './shared';

/**
 * Get found: a new site on Google and Bing. Four steps on one line, each done, next or waiting, with one
 * plain sentence. The owner's own AI does every step but one: the Google sign-in, which is theirs. So that
 * button comes first when it's needed, then the one for the AI.
 */

type StepId = 'sitemap' | 'google' | 'proof' | 'bing';
type StepState = 'done' | 'next' | 'waiting';

interface FoundData {
  steps: Array<{ id: StepId; state: StepState; line: string }>;
  next: StepId | null;
  can_add: boolean;
  property: string | null;
  map: { pages: number; sent: boolean } | null;
  sitemap: { found: boolean; total: number; url: string | null; robots_line: string; sending: boolean };
  proof: {
    way: ProofWay | null;
    file: { name: string; path: string; url: string; contents: string } | null;
    meta: string | null;
    dns: { name: string; type: 'TXT'; value: string; host: { name: string; url: string } | null } | null;
    seen: { at: number; file: string; meta: string; dns: string } | null;
  } | null;
  bing: { indexnow: boolean; said: boolean; start: string; steps: string[] };
}

const LABEL: Record<StepId, string> = { sitemap: 'Pages', google: 'Google', proof: 'Yours', bing: 'Bing' };

const PRIMARY =
  'press inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-xl bg-s1 px-4 text-[16px] font-semibold text-on-s1 hover:opacity-90 disabled:opacity-40';
const QUIET =
  'press inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-hover px-4 text-[16px] font-medium disabled:opacity-40';
const LINK =
  'press inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl px-3 text-[16px] font-medium text-muted hover:bg-hover hover:text-ink';

function Dot({ state }: { state: StepState }) {
  if (state === 'done')
    return (
      <span
        className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-page"
        style={{ background: 'var(--d1)' }}
      >
        <Icon name="check" size={15} />
      </span>
    );
  return (
    <span
      className={`h-7 w-7 shrink-0 rounded-full border-2 ${state === 'next' ? 'border-[var(--d1)]' : 'border-[var(--axis)]'}`}
      aria-hidden="true"
    />
  );
}

/** The prompt that hands every step to the owner's AI. get_found gives it the files; it deploys once. */
const aiPrompt = (domain: string) =>
  `Put ${domain} on Google and Bing with the RankTape tool get_found. Call it, add every file it gives you exactly as given (and the robots.txt line, if it gives one), deploy once, then call get_found again with deployed: true. If it says I have to sign in to Google first, show me its link and wait for me. Don't change anything else.`;

export function FoundTrack() {
  const { me, base, isAdmin, isDemo, site, route } = useApp();
  const [telling, setTelling] = useState(false);
  const warned = me?.features.googleChecking && !told();
  const q = useData<FoundData>(`${base}/found`);
  const [fresh, setFresh] = useState<FoundData | null>(null);
  const d = fresh ?? q.data;
  const [busy, setBusy] = useState('');
  const [open, setOpen] = useState(false);
  const reload = useRef(q.reload);
  reload.current = q.reload;
  const can = isAdmin && !isDemo;

  useEffect(() => {
    if (q.data) setFresh(null);
  }, [q.data]);

  // A sitemap check or a connection finishing changes the steps: read them again.
  useLiveEvent<{ type: string }>(isDemo ? null : base, 'grow', (m) => {
    if (m.type === 'sitemap' || m.type === 'map' || m.type === 'connect') reload.current();
  });
  // A new sitemap is on its way to Google and IndexNow: show it arrive.
  const sending = Boolean(d?.sitemap.sending);
  useEffect(() => {
    if (!sending) return;
    const t = setInterval(() => reload.current(), 5000);
    return () => clearInterval(t);
  }, [sending]);

  // The link the owner's AI sends them goes straight to Google's sign-in: one click, no hunting for a button.
  const wants = route.params.found === 'google';
  useEffect(() => {
    if (!wants || !d) return;
    navigate({ view: 'grow', params: { tab: 'connect' } });
    if (can && d.can_add && d.steps.find((s) => s.id === 'google')?.state === 'next') {
      // Not while Google would meet them with a warning nobody told them about.
      if (warned) setTelling(true);
      else window.location.assign(`${base}/found/google`);
    }
  }, [wants, d, can, base, warned]);

  if (!d) return q.error ? null : <section className="card h-[148px] p-5 motion-safe:animate-pulse" aria-busy="true" />;

  const done = d.steps.filter((s) => s.state === 'done').length;
  const step = (id: StepId) => d.steps.find((s) => s.id === id)!;
  const act = async (name: string, work: () => Promise<void>) => {
    setBusy(name);
    try {
      await work();
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    }
    setBusy('');
  };
  const check = () =>
    act('check', async () => {
      const r = await send<FoundData & { result: string; words: string }>('POST', `${base}/found/check`);
      setFresh(r);
      toast(r.words, r.result === 'verified' || r.result === 'already' ? 'good' : 'info');
    });
  const sitemapLive = () =>
    act('sitemap', async () => {
      const r = await send<FoundData & { live: boolean; why: string | null }>('POST', `${base}/found/sitemap/check`);
      setFresh(r);
      toast(
        r.live ? 'Your sitemap is live. It goes to Google and Bing next.' : (r.why ?? 'Not live yet.'),
        r.live ? 'good' : 'info',
      );
    });
  const bingDone = () =>
    act('bing', async () => {
      setFresh(await send<FoundData>('POST', `${base}/found/bing`));
    });

  const track = (
    <ol className="steps-track" aria-label={`${done} of 4 done`}>
      {d.steps.map((s) => (
        <li key={s.id} data-step={s.id} data-state={s.state} title={s.line}>
          <Dot state={s.state} />
          <span className={s.state === 'next' ? 'font-semibold text-ink' : ''}>{LABEL[s.id]}</span>
          <span className="sr-only">{s.line}</span>
        </li>
      ))}
    </ol>
  );
  if (done === 4) {
    return (
      <section className="card rise p-4 sm:p-6" aria-label="Get found on Google and Bing">
        <h2 className="card-h mb-3 flex h-9 items-center">On Google and Bing</h2>
        {track}
      </section>
    );
  }

  const google = step('google');
  const proof = d.proof;
  const signIn = can && d.can_add && google.state === 'next';
  const way = can && step('proof').state === 'next' ? (proof?.way ?? null) : null;
  // The owner's AI is the way on, unless Google's sign-in or Bing's own page is.
  const first = !way && !signIn && step('bing').state !== 'next';
  const now = d.next ?? d.steps.find((s) => s.state === 'next')?.id ?? null;

  return (
    <section className="card rise p-4 sm:p-6" aria-label="Get found on Google and Bing">
      <header className="mb-3 flex min-h-9 items-center gap-1">
        <h2 className="card-h flex-1">Get found on Google and Bing</h2>
        {!way && !first && <CopyPrompt icon text={aiPrompt(site.domain)} label="Let my AI do it" />}
      </header>
      {track}
      {now && step(now).state === 'next' && <p className="mt-4 text-[16px] text-muted">{step(now).line}</p>}

      {way && <OneLine way={way} />}

      <div className="mt-4 flex flex-wrap items-center gap-2 empty:hidden">
        {signIn && (
          <ToGoogle checking={me?.features.googleChecking} href={`${base}/found/google`} className={PRIMARY}>
            Add to Google
          </ToGoogle>
        )}
        {!way && first && <CopyPrompt primary text={aiPrompt(site.domain)} label="Let my AI do it" />}
        {way && <CopyPrompt primary text={way.ask} id="proof-ask" label="Let my AI add it" />}
        {can && step('proof').state === 'next' && (
          <button type="button" onClick={() => void check()} disabled={busy === 'check'} className={QUIET}>
            {busy === 'check' ? <Spinner /> : <Icon name="refresh" size={15} />} Check
          </button>
        )}
        {can && (step('sitemap').state === 'next' || step('proof').state === 'next') && (
          <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className={LINK}>
            {way ? 'Another way' : 'Do it myself'}{' '}
            <Icon
              name="chevronDown"
              size={16}
              className={`transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
            />
          </button>
        )}
      </div>
      {signIn && <GoogleNote className="mt-3" />}
      <GoogleSheet open={telling} onClose={() => setTelling(false)} href={`${base}/found/google`} />

      {open && can && (
        <div className="fade-in mt-5 grid grid-cols-1 gap-5 lg:grid-cols-2">
          {step('sitemap').state === 'next' && (
            <div className="space-y-3">
              <div className="text-[16px] font-medium">Your sitemap</div>
              <p className="text-[15px] text-muted">
                Put it at the top of your site, then add this line to robots.txt.
              </p>
              <CopyField value={d.sitemap.robots_line} />
              <div className="flex flex-wrap gap-2">
                <a href={`${base}/found/sitemap.xml`} className={QUIET}>
                  <Icon name="download" size={15} /> sitemap.xml
                </a>
                <button
                  type="button"
                  onClick={() => void sitemapLive()}
                  disabled={busy === 'sitemap'}
                  className={QUIET}
                >
                  {busy === 'sitemap' ? <Spinner /> : null} It's live
                </button>
              </div>
            </div>
          )}
          {step('proof').state === 'next' && proof && (
            <div className="space-y-3">
              <div className="text-[16px] font-medium">{way ? 'At your domain company' : "Prove it's yours"}</div>
              {proof.dns && (
                <>
                  <p className="text-[15px] text-muted">
                    Add a TXT record to {proof.dns.name}
                    {proof.dns.host ? ` in ${proof.dns.host.name}` : ''}:
                  </p>
                  <CopyField value={proof.dns.value} />
                </>
              )}
              <div className="flex flex-wrap gap-2">
                {proof.dns?.host && (
                  <a href={proof.dns.host.url} target="_blank" rel="noreferrer" className={QUIET}>
                    Open {proof.dns.host.name} <Icon name="external" size={14} />
                  </a>
                )}
                {proof.file && (
                  <a href={`${base}/found/proof-file`} className={QUIET} title={`Put it at ${proof.file.url}`}>
                    <Icon name="download" size={15} /> Or this file
                  </a>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {step('bing').state === 'next' && (
        <div className="mt-3 space-y-4">
          <ol className="grid grid-cols-1 gap-x-8 gap-y-1.5 text-[16px] lg:grid-cols-3">
            {d.bing.steps.map((line, i) => (
              <li key={line} className="flex gap-2.5">
                <span className="tnum w-3 shrink-0 font-semibold text-[var(--d1-strong)]">{i + 1}</span>
                {line}
              </li>
            ))}
          </ol>
          <div className="flex flex-wrap gap-2">
            <a href={d.bing.start} target="_blank" rel="noreferrer" className={PRIMARY}>
              Add to Bing from Google <Icon name="external" size={14} />
            </a>
            {can && (
              <button type="button" onClick={() => void bingDone()} disabled={busy === 'bing'} className={QUIET}>
                {busy === 'bing' ? <Spinner /> : <Icon name="check" size={15} />} Done
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/** Google's one line, and where it goes in the very thing this site was built with: the place where ours went. */
function OneLine({ way }: { way: ProofWay }) {
  return (
    <div className="step-in mt-7 border-t border-[var(--hover)] pt-6" data-proof={way.platform}>
      <div className="flex items-center gap-3">
        <PlatformMark logo={way.logo} name={way.name} />
        <h3 className="text-[18px] font-semibold tracking-[-0.01em]">
          {way.paste === null
            ? 'Your WordPress plugin shows Google'
            : way.platform === 'html'
              ? 'One line in your code'
              : `One line in ${way.name}`}
        </h3>
      </div>
      {way.paste !== null && (
        <div className="mt-4">
          <CodeBlock code={way.paste} wrap />
        </div>
      )}
      <ol className="mt-4 space-y-3">
        <GuideStepRows steps={way.steps} />
      </ol>
      <p className="mt-5 flex items-center gap-2.5 text-[15px] text-muted">
        <LiveDot /> We look every few minutes. You can close this page.
      </p>
    </div>
  );
}
