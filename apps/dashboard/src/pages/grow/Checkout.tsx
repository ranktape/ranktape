import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ApiError, send, toast, useData } from '../../api';
import { useApp } from '../../context';
import { timeAgo } from '../../format';
import { useLiveEvent } from '../../live';
import { Icon } from '../../components/icons';
import { Sign } from '../../components/Sign';
import { CountUp } from '../../components/kit';
import { Spinner } from '../../components/ui';
import { CopyPrompt, useCli } from './shared';
import { BTN } from './trafficKit';

/**
 * Can an AI buy from you? One road, five stops. Where it stops is the whole story. The words only appear when
 * you press a stop.
 */

type StepId = 'door' | 'offer' | 'price' | 'cart' | 'checkout';
type Reason =
  | 'bot_check'
  | 'robots'
  | 'refused'
  | 'unreachable'
  | 'broken_page'
  | 'no_offer'
  | 'no_price'
  | 'sold_out'
  | 'no_button'
  | 'signin_wall'
  | 'needs_browser'
  | 'turned_away';

interface Step {
  id: StepId;
  state: 'pass' | 'fail' | 'unknown';
  reason?: Reason;
  url?: string;
}

interface Check {
  at: number;
  kind: 'shopify' | 'woocommerce' | 'other';
  product: { name: string; price: string | null; currency: string | null; url: string } | null;
  steps: Step[];
  signals: { productData: boolean; ucp: boolean; acp: boolean; llmsTxt: boolean };
  history: Array<{ at: number; passed: number }>;
}

const NAMES: Record<StepId, string> = {
  door: 'Door',
  offer: 'Offer',
  price: 'Price',
  cart: 'Cart',
  checkout: 'Checkout',
};

/** Software has no cart. There, this step is a real button an AI can press. */
const nameOf = (id: StepId, kind: Check['kind']) => (id === 'cart' && kind === 'other' ? 'Button' : NAMES[id]);

const PASSED: Record<StepId, string> = {
  door: 'Open to AI shoppers',
  offer: 'Found something to buy',
  price: 'Read the price',
  cart: 'Went in a cart, as a guest',
  checkout: 'Reached the checkout, stopped before paying',
};

const STOPPED: Record<Reason, [string, string]> = {
  bot_check: [
    'Robot check',
    'Your security settings stop AI shoppers before they see the page. Allow them in your firewall or bot protection.',
  ],
  robots: ['Shut in robots.txt', 'Your robots.txt tells AI shoppers to stay out. Remove those lines.'],
  refused: ['Refused', 'Your server turns AI shoppers away. Allow them.'],
  unreachable: ["Couldn't open", 'The page did not answer.'],
  broken_page: ['Broken page', 'The page answers with an error. A person would be stopped here too.'],
  no_offer: ['Nothing to buy', 'No product or pricing page is linked from your home page.'],
  no_price: [
    'No price',
    "The price isn't in the page's text, so an AI reading it can't see it. Put it in the text, and add Product data.",
  ],
  sold_out: ['Sold out', 'Everything we tried is out of stock.'],
  no_button: ['No button', 'There is no real button or link saying Buy. An AI presses what it can name.'],
  signin_wall: ['Sign-in wall', 'It has to make an account first, and most AIs stop there. Let people buy as a guest.'],
  needs_browser: [
    "Can't tell",
    "This step needs the page's scripts to run, so a plain read can't see it. Many AIs read pages the same way.",
  ],
  turned_away: [
    'Turned away',
    'The site turned our check away just now, even as a plain browser, so this says nothing about AI shoppers yet. Test again later.',
  ],
};

const SIGNALS: Array<[keyof Check['signals'], string, string]> = [
  ['productData', 'Product data', 'A product and price that machines can read'],
  ['llmsTxt', 'AI guide', 'llms.txt'],
  ['ucp', 'Google checkout', 'Universal Commerce Protocol'],
  ['acp', 'ChatGPT checkout', 'Agentic Commerce Protocol'],
];

function Mark({ state, size, blank }: { state: Step['state']; size: number; blank?: boolean }) {
  // Solid greys, never see-through: the road runs underneath.
  if (blank) return <span className="block rounded-full bg-[var(--s1-bar)]" style={{ width: size, height: size }} />;
  if (state === 'pass') {
    return (
      <span className="grid place-items-center rounded-full bg-s1 text-on-s1" style={{ width: size, height: size }}>
        <Icon name="check" size={size * 0.5} strokeWidth={2.6} />
      </span>
    );
  }
  if (state === 'fail') {
    return (
      <span
        className="grid place-items-center rounded-full text-white"
        style={{ width: size, height: size, background: 'var(--down-bad)' }}
      >
        <Icon name="x" size={size * 0.5} strokeWidth={2.6} />
      </span>
    );
  }
  return (
    <span
      className="grid place-items-center rounded-full bg-[var(--s1-bar)] font-semibold text-muted"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }}
    >
      ?
    </span>
  );
}

/**
 * Five stops on one line. They land one after another, and the line between two stops draws in ink once both
 * are passed. While it walks, the stops breathe in turn like footsteps. Each stop is a button: it lifts under
 * the pointer. Each stretch of line sits in the stop after it but reaches back to the one before, so the
 * stops are raised above every line.
 */
function Road({
  steps,
  kind,
  open,
  onOpen,
  walking,
  blank,
}: {
  steps: Step[];
  kind: Check['kind'];
  open: StepId | null;
  onOpen?: (s: StepId) => void;
  walking?: boolean;
  blank?: boolean;
}) {
  return (
    <ol className="mt-8 grid grid-cols-5">
      {steps.map((s, i) => {
        const joined = !walking && i > 0 && steps[i - 1]!.state === 'pass' && s.state === 'pass';
        const mark = (size: number) => <Mark state={s.state} size={size} blank={blank} />;
        return (
          <li key={s.id} className="relative">
            {i > 0 && (
              <span
                aria-hidden
                className="absolute right-1/2 top-[19px] h-[2px] w-full bg-[var(--axis)] sm:top-[27px]"
              />
            )}
            {joined && (
              <span
                aria-hidden
                className="stop-line absolute right-1/2 top-[19px] h-[2px] w-full bg-[var(--d1)] sm:top-[27px]"
                style={{ '--i': i } as CSSProperties}
              />
            )}
            <button
              type="button"
              disabled={!onOpen}
              onClick={() => onOpen?.(s.id)}
              aria-expanded={onOpen ? open === s.id : undefined}
              className="press group relative z-[1] flex w-full cursor-pointer flex-col items-center gap-2.5 disabled:cursor-default"
            >
              <span className="block rounded-full bg-[var(--surface)]">
                <span className={`block ${walking ? 'road-walk' : 'road-stop'}`} style={{ '--i': i } as CSSProperties}>
                  <span
                    className={`block transition-transform duration-200 ease-out ${onOpen ? 'group-hover:scale-110' : ''} ${open === s.id ? 'scale-110' : ''}`}
                  >
                    <span className="hidden sm:block">{mark(56)}</span>
                    <span className="sm:hidden">{mark(40)}</span>
                  </span>
                </span>
              </span>
              <span
                className={`text-[15px] transition-colors sm:text-[17px] ${open === s.id ? 'font-semibold text-ink' : 'text-muted group-hover:text-ink'}`}
              >
                {nameOf(s.id, kind)}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

const WAITING: Step[] = (['door', 'offer', 'price', 'cart', 'checkout'] as StepId[]).map((id) => ({
  id,
  state: 'unknown',
}));

const placeOf = (url: string) => {
  try {
    const u = new URL(url);
    return u.host.replace(/^www\./, '') + (u.pathname === '/' ? '' : u.pathname);
  } catch {
    return url;
  }
};

export function CheckoutTab() {
  const { base, canEdit, isDemo, site } = useApp();
  const cli = useCli();
  const q = useData<{ check: Check | null; running: boolean }>(`${base}/grow/checkout`);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<StepId | null>(null);
  const reload = useRef(q.reload);
  reload.current = q.reload;
  const edit = canEdit && !isDemo;
  const check = q.data?.check ?? null;
  const running = busy || Boolean(q.data?.running);

  const run = async (quiet = false) => {
    setBusy(true);
    try {
      await send('POST', `${base}/grow/checkout`);
      reload.current();
    } catch (e) {
      setBusy(false);
      if (!quiet && !(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    }
  };

  useLiveEvent<{ type: string }>(base, 'grow', (m) => {
    if (m.type === 'checkout') {
      setBusy(false);
      reload.current();
    }
  });

  // The first time someone opens this, walk the road. Nothing to press.
  const started = useRef(false);
  useEffect(() => {
    if (!q.data || q.data.check || q.data.running || !edit || started.current) return;
    started.current = true;
    void run(true);
  }, [q.data, edit]);

  // Without the live stream, still notice when it's done.
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => reload.current(), 4000);
    return () => clearInterval(t);
  }, [running]);
  useEffect(() => {
    if (q.data && !q.data.running) setBusy(false);
  }, [q.data]);

  if (q.error && !q.data) return <div className="grid h-60 place-items-center text-[17px] text-muted">{q.error}</div>;
  // The road is there from the first moment, breathing until its answer lands.
  if (!q.data) {
    return (
      <section className="card p-5 sm:p-8" aria-busy="true">
        <div className="h-14 w-24 rounded-2xl bg-[var(--s1-bar)] motion-safe:animate-pulse sm:h-[88px] sm:w-36" />
        <div className="mt-3 h-6 w-52 max-w-full rounded-lg bg-[var(--s1-bar)] motion-safe:animate-pulse" />
        <Road steps={WAITING} kind="other" open={null} walking blank />
      </section>
    );
  }

  if (!check) {
    return (
      <section className="card rise p-5 sm:p-8">
        <div className="num text-[34px] leading-[1.1] sm:text-[44px]">
          {running ? `Walking ${site.domain}` : 'Can an AI buy from you?'}
        </div>
        {!running && (
          <p className="mt-2 max-w-xl text-[17px] leading-relaxed text-muted">
            People ask ChatGPT to buy for them. We walk the same road and show where it stops.
            {edit ? '' : ' It is walked once someone who can edit opens this page.'}
          </p>
        )}
        <Road steps={WAITING} kind="other" open={null} walking={running} blank />
      </section>
    );
  }

  const passed = check.steps.filter((s) => s.state === 'pass').length;
  const shut = check.steps.some((s) => s.id === 'door' && (s.reason === 'unreachable' || s.reason === 'turned_away'));
  const stop = check.steps.find((s) => s.state !== 'pass');
  const last = stop ? check.steps[check.steps.indexOf(stop) - 1] : undefined;
  const headline = !stop
    ? 'An AI can reach your checkout'
    : stop.state === 'fail' && stop.reason
      ? `Stops at ${nameOf(stop.id, check.kind)}: ${STOPPED[stop.reason][0]}`
      : `Can't see past ${last ? nameOf(last.id, check.kind) : 'the door'}`;
  const shown = check.steps.find((s) => s.id === open) ?? null;
  const reason = shown?.reason ? STOPPED[shown.reason] : null;
  const before = check.history.length > 1 ? check.history[check.history.length - 2]!.passed : null;
  const moved = before === null ? 0 : passed - before;
  const problems = check.steps.filter((s) => s.state !== 'pass' && s.reason);
  const prompt = `Make ${site.domain} easy for shopping AIs to buy from. RankTape walked the road an AI takes and found:\n${check.steps.map((s) => `- ${nameOf(s.id, check.kind)}: ${s.state === 'unknown' && !s.reason ? 'not reached' : s.state}${s.reason ? ` (${STOPPED[s.reason][0]}: ${STOPPED[s.reason][1]})` : ''}${s.url ? ` ${s.url}` : ''}`).join('\n')}\n\nFix what's in this site's code, smallest change first. For what's only in a dashboard, like a firewall, tell me exactly what to press. Never change a price or a product. Then run \`${cli} grow checkout --again\` (or call check_checkout) to see each one pass.`;

  return (
    <div className="space-y-4">
      <section className="card rise p-4 sm:p-6" aria-label="Can an AI buy from you?">
        <div className="flex items-start justify-between gap-x-6 gap-y-4 max-sm:flex-wrap-reverse">
          <div>
            <div className="num flex items-baseline whitespace-nowrap text-[52px] sm:text-[64px]">
              <CountUp key={check.at} value={passed} format={(n) => String(Math.round(n))} />
              <span className="ml-2 text-[22px] font-medium tracking-normal text-muted sm:ml-3 sm:text-[26px]">
                of {check.steps.length}
              </span>
              {before !== null && moved !== 0 && (
                <span className="ml-3 self-center tracking-normal">
                  <Sign now={passed} before={before} as={moved} than="than the time before" />
                </span>
              )}
            </div>
            <div className="mt-2 text-[17px] text-muted" title={`Walked ${timeAgo(check.at)}`}>
              {headline}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {edit && problems.length > 0 && (
              <CopyPrompt primary text={prompt} id="checkout" label="Give it to my AI" className={BTN} />
            )}
            {edit && (
              <button
                type="button"
                onClick={() => void run()}
                disabled={running}
                aria-label="Test again"
                title={`Test again. Walked ${timeAgo(check.at)}`}
                className="press grid h-11 w-11 place-items-center rounded-xl text-muted hover:bg-hover hover:text-ink disabled:opacity-50"
              >
                {running ? <Spinner /> : <Icon name="refresh" size={18} />}
              </button>
            )}
          </div>
        </div>
        <Road
          key={check.at}
          steps={check.steps}
          kind={check.kind}
          open={open}
          walking={running}
          onOpen={(s) => setOpen(open === s ? null : s)}
        />
        {shown && (
          <div className="fade-in mt-6 rounded-2xl bg-hover p-4 sm:p-5">
            <div className="text-[20px] font-semibold tracking-tight">
              {reason
                ? reason[0]
                : shown.state === 'pass'
                  ? shown.id === 'cart' && check.kind === 'other'
                    ? 'Found a button to press'
                    : PASSED[shown.id]
                  : 'Not reached'}
            </div>
            {reason && <p className="mt-1 max-w-[62ch] text-[17px] leading-relaxed text-muted">{reason[1]}</p>}
            {shown.url && (
              <a
                href={shown.url}
                target="_blank"
                rel="noreferrer"
                className="mt-2 block truncate text-[16px] underline-offset-2 hover:underline"
                title={shown.url}
              >
                {shown.url}
              </a>
            )}
          </div>
        )}
      </section>

      <section className="card rise p-4 sm:p-6" style={{ '--i': 1 } as CSSProperties} aria-label="What it read">
        {check.product && (
          <a
            href={check.product.url}
            target="_blank"
            rel="noreferrer"
            className="press mb-4 flex items-baseline justify-between gap-4"
          >
            <span className="min-w-0 truncate text-[17px] font-semibold">
              {check.product.name || placeOf(check.product.url)}
            </span>
            {check.product.price && (
              <span className="num shrink-0 text-[22px]">
                {check.product.currency ? `${check.product.currency} ` : ''}
                {check.product.price}
              </span>
            )}
          </a>
        )}
        <ul className="grid grid-cols-2 gap-x-4 gap-y-3.5 xl:grid-cols-4">
          {SIGNALS.map(([key, label, tech]) => (
            <li
              key={key}
              className="flex items-center gap-2 whitespace-nowrap text-[15px] sm:text-[16px]"
              title={shut ? 'Not tested: the site did not open' : tech}
            >
              {shut ? (
                <span className="w-[18px] text-center text-muted">–</span>
              ) : (
                <Icon
                  name={check.signals[key] ? 'check' : 'x'}
                  size={18}
                  className={check.signals[key] ? '' : 'text-muted'}
                />
              )}
              <span className={check.signals[key] ? 'font-medium' : 'text-muted'}>{label}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
