import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { attempt, send, useData } from '../api';
import type { Addresses, OtherAddress } from '../addresses';
import { useApp } from '../context';
import { compact } from '../format';
import { navigate } from '../router';
import { SiteIcon } from './logos';
import { Icon } from './icons';
import { Button } from './ui';

export const useAddresses = (on = true) => {
  const { base } = useApp();
  return useData<Addresses>(on ? `${base}/copies` : null, 300_000);
};

/** The address people used to open, and where they are now: the line runs from one to the other. */
function Way({ from, to }: { from: string; to: string }) {
  const [seen, setSeen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => e?.isIntersecting && setSeen(true), { threshold: 0.4 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div ref={box} data-seen={seen || undefined}>
      <div className="ghost ghost-way" style={{ '--n': 0 } as CSSProperties}>
        <span className="ghost-gone">
          <SiteIcon domain={from} size={18} />
          <span className="min-w-0 truncate">{from}</span>
        </span>
        <span className="ghost-line" aria-hidden />
        <span className="ghost-real">
          <SiteIcon domain={to} size={18} />
          <span className="min-w-0 truncate">{to}</span>
        </span>
      </div>
    </div>
  );
}

function Strip({
  title,
  sub,
  from,
  to,
  children,
}: {
  title: string;
  sub: string;
  from: string;
  to: string;
  children: ReactNode;
}) {
  return (
    <div className="rise rounded-[16px] bg-surface px-4 py-4 sm:px-5" data-address>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-72">
          <div className="text-[17px] font-semibold tracking-[-0.01em] [overflow-wrap:anywhere]">{title}</div>
          <div className="mt-0.5 text-[15px] text-muted">{sub}</div>
        </div>
        <div className="flex flex-wrap items-center gap-2">{children}</div>
      </div>
      <div className="mt-3.5">
        <Way from={from} to={to} />
      </div>
    </div>
  );
}

/**
 * A domain running the tag of a site that is still at its host's free address. Only its owner knows whose it
 * is.
 */
export function AskMine({ a, onDone }: { a: OtherAddress; onDone: () => void }) {
  const { base, site } = useApp();
  const [busy, setBusy] = useState(false);
  const say = async (mine: boolean) => {
    setBusy(true);
    await attempt(
      () => send('POST', `${base}/copies/mine`, { host: a.host, mine }),
      mine ? `${a.host} is counted from now on` : 'Noted. It stays out of your numbers',
    );
    setBusy(false);
    onDone();
  };
  return (
    <Strip
      title={`Is ${a.host} yours?`}
      sub={`Your site is there too. ${compact(a.hits)} ${a.hits === 1 ? 'page' : 'pages'} opened, not counted yet.`}
      from={site.domain}
      to={a.host}
    >
      <Button variant="primary" loading={busy} onClick={() => void say(true)}>
        Yes, count it
      </Button>
      <Button disabled={busy} onClick={() => void say(false)}>
        Not mine
      </Button>
    </Strip>
  );
}

/**
 * The site's own address leads to its new one: visits there count already. One press makes it the site's
 * address.
 */
export function Moved({ a, onHide }: { a: OtherAddress; onHide?: () => void }) {
  const { base, site, reloadSites } = useApp();
  const [busy, setBusy] = useState(false);
  const move = async () => {
    setBusy(true);
    const ok = await attempt(
      () => send('POST', `${base}/move`, { host: a.host }),
      `This site is ${a.host} now. Everything it had is still here`,
    );
    setBusy(false);
    if (!ok) return;
    reloadSites();
    navigate({ site: a.host }, { replace: true });
  };
  return (
    <Strip
      title={`You’re at ${a.host} now`}
      sub="Its visits are in your numbers. Your tag can stay as it is."
      from={site.domain}
      to={a.host}
    >
      <Button variant="primary" loading={busy} onClick={() => void move()}>
        Use it everywhere
      </Button>
      {onHide && (
        <button
          type="button"
          onClick={onHide}
          aria-label="Hide this"
          title="Hide"
          className="press grid h-9 w-9 place-items-center rounded-full text-muted hover:bg-hover hover:text-ink"
        >
          <Icon name="x" size={16} />
        </button>
      )}
    </Strip>
  );
}

/** On the first screen: said while it matters, one at a time, and only to people who can answer. */
export function AddressStrip() {
  const { site } = useApp();
  const q = useAddresses();
  const key = `rt_address_hidden_${site.id}`;
  const [hidden, setHidden] = useState(() => localStorage.getItem(key) ?? '');
  const admin = site.role === 'owner' || site.role === 'admin';
  const ask = q.data?.maybe[0];
  if (ask) return <AskMine key={ask.host} a={ask} onDone={q.reload} />;
  const moved = admin ? q.data?.moved.find((m) => m.main && m.host !== hidden) : undefined;
  if (!moved) return null;
  return (
    <Moved
      a={moved}
      onHide={() => {
        localStorage.setItem(key, moved.host);
        setHidden(moved.host);
      }}
    />
  );
}
