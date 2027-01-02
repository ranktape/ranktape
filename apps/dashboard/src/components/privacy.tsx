import { useState } from 'react';
import { attempt, send } from '../api';
import { useApp } from '../context';
import { Icon } from './icons';
import { CopyField, Toggle } from './ui';

type Who = 'team' | 'link' | 'public';

const WHO: Array<[Who, string, string, string]> = [
  ['team', 'Only my team', 'lock', 'Private. Nobody else can see anything.'],
  ['link', 'Anyone with the link', 'links', "They can look. They can't change anything."],
  ['public', 'Everyone', 'globe', 'Anyone can look. Good for building in public.'],
];

/**
 * Who can see this site's numbers, in one place: private (the default), a private link, or everyone. Outside
 * the team people only ever get totals; the server holds that line (apps/server/src/auth/guest.ts), so what's
 * said here is what happens.
 */
export function WhoSees() {
  const { site, base, me, reloadSites } = useApp();
  const sh = site.shared ?? {
    link: Boolean(site.share_url),
    public: Boolean(site.settings?.public),
    live: false,
    money: false,
  };
  const now: Who = sh.public ? 'public' : sh.link ? 'link' : 'team';
  const [busy, setBusy] = useState<string>('');
  const app = me?.features?.appUrl ?? window.location.origin;
  const url = now === 'public' ? `${app}/share/${site.id}` : now === 'link' ? site.share_url : null;

  const pick = async (to: Who) => {
    if (to === now || busy) return;
    setBusy(to);
    await attempt(
      async () => {
        if (to === 'link' && !sh.link) await send('POST', `${base}/share`);
        if (to === 'team' && sh.link) await send('DELETE', `${base}/share`);
        if ((to === 'public') !== sh.public) await send('PATCH', base, { settings: { public: to === 'public' } });
      },
      to === 'team' ? 'Private again' : to === 'link' ? 'Link ready' : 'Public now',
    );
    reloadSites();
    setBusy('');
  };
  const show = async (k: 'live' | 'money', on: boolean) => {
    setBusy(k);
    await attempt(() => send('PATCH', base, { settings: { share: { [k]: on } } }));
    reloadSites();
    setBusy('');
  };

  return (
    <div>
      <div className="-mx-1.5 space-y-0.5" role="radiogroup" aria-label="Who can see it">
        {WHO.map(([id, label, icon]) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={now === id}
            disabled={Boolean(busy)}
            onClick={() => void pick(id)}
            className="press flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left text-[16px] font-medium text-muted hover:bg-hover hover:text-ink aria-checked:bg-hover-strong aria-checked:text-ink"
          >
            <Icon name={icon} size={19} />
            <span className="min-w-0 flex-1 truncate">{label}</span>
            {now === id && <Icon name="check" size={17} strokeWidth={2.6} />}
          </button>
        ))}
      </div>
      <p className="mt-3 text-[16px] text-muted">{WHO.find(([id]) => id === now)![3]}</p>
      {url && (
        <div className="step-in mt-3 space-y-4">
          <CopyField value={url} />
          <div>
            <div className="text-[16px] font-semibold">What they see</div>
            <ul className="mt-1.5 space-y-0.5 text-[16px]">
              <li className="flex min-h-10 items-center gap-3">
                <span className="min-w-0 flex-1">Visitors, pages, sources, countries</span>
                <Icon name="check" size={17} strokeWidth={2.6} className="mr-2.5 text-muted" />
              </li>
              <li className="flex min-h-10 items-center gap-3">
                <span className="min-w-0 flex-1">
                  Live Earth <span className="text-muted">· people here now, as cartoon faces</span>
                </span>
                <Toggle checked={sh.live} disabled={busy === 'live'} onChange={(v) => void show('live', v)} />
              </li>
              <li className="flex min-h-10 items-center gap-3">
                <span className="min-w-0 flex-1">
                  Money <span className="text-muted">· sales totals, never who paid</span>
                </span>
                <Toggle checked={sh.money} disabled={busy === 'money'} onChange={(v) => void show('money', v)} />
              </li>
            </ul>
          </div>
          <p className="flex items-start gap-2 text-[15px] text-muted">
            <Icon name="lock" size={15} className="mt-[3px] shrink-0" />
            Single visits, people, customers, payments, notes and settings always stay private.
          </p>
        </div>
      )}
    </div>
  );
}
