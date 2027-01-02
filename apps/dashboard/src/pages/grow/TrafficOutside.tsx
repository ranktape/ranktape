import { useCallback, useState, type CSSProperties, type ReactNode } from 'react';
import { ApiError, send, toast } from '../../api';
import { useApp } from '../../context';
import { compact, timeAgo } from '../../format';
import { Icon } from '../../components/icons';
import { BrandIcon, hasBrand, SiteIcon } from '../../components/logos';
import { Lines } from '../../components/Lines';
import { Panes } from '../../components/Panes';
import { InfoTip } from '../../components/ui';
import { usePhone } from '../../media';
import { useLinkMap } from './LinkMap';
import { CopyPrompt } from './shared';
import { BTN, BTN_ICON, BTN_QUIET, BTN_SOFT, Chevron, pageName, ShowAll } from './trafficKit';
import { senderName } from '@ranktape/shared';
import type { Recommend, TrafficView } from './trafficTypes';

/**
 * The things that really help and that need the owner's name or login. We say where, and give words to start
 * from. We never send anything by ourselves. An owner can hand one to their AI, which works from the rules
 * it's given.
 */

type Tab = Recommend['kind'] | 'earned' | 'sent';
export type OnItem = (id: string, state: 'open' | 'done' | 'skip' | 'ai', proof?: string) => void;

const KINDS: Array<[Recommend['kind'], string, string]> = [
  ['ask-google', 'Ask Google', 'Press Request indexing on each, once. About 10 a day.'],
  ['mention', 'Name you', 'They name you, without a link.'],
  ['list', 'Lists', 'They name your rivals, not you.'],
  ['place', 'Places', 'Free listings search and AI read.'],
  ['thread', 'Talks', 'Reply only with something useful.'],
];

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** Done, not for me, my AI has it: said once, for every list of places. */
export function useItems(reload: () => void): OnItem {
  const { base } = useApp();
  return useCallback(
    async (id, state, proof) => {
      try {
        const r = await send<{ link?: { live?: boolean; named?: boolean } }>('POST', `${base}/grow/traffic/item`, {
          id,
          state,
          proof: proof || undefined,
        });
        if (proof)
          toast(
            r.link?.live
              ? 'The link is there. We keep checking it.'
              : r.link?.named
                ? 'That page names you, without a link yet. We keep checking it.'
                : "We can't see you on that page yet. We keep checking it.",
            r.link?.live ? 'good' : 'info',
          );
        reload();
      } catch (e) {
        if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
      }
    },
    [base, reload],
  );
}

/**
 * `tail`: what stands at the end of its row, instead of the rivals it names. `onLook`: it is being pointed
 * at, or read.
 */
export function Item({
  r,
  canEdit,
  onItem,
  tail: end,
  onLook,
}: {
  r: Recommend;
  canEdit: boolean;
  onItem: OnItem;
  tail?: ReactNode;
  onLook?: (on: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [proof, setProof] = useState('');
  const finished = r.state === 'done' || r.state === 'skip';
  const main = r.kind === 'thread' ? r.title : (r.where ?? r.title);
  const tail =
    end === undefined
      ? r.kind === 'list' || r.kind === 'map'
        ? r.rivals?.join(', ')
        : r.kind === 'thread'
          ? r.where
          : undefined
      : undefined;
  // The map knows the site, not the page: its link is a search that finds the page.
  const home = r.kind === 'map' ? r.links?.[0] : undefined;
  const found = Boolean(home && r.href && hostOf(r.href).endsWith(home.label));
  return (
    <li
      className={finished ? 'opacity-50' : ''}
      onMouseEnter={onLook && (() => onLook(true))}
      onFocus={onLook && (() => onLook(true))}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          onLook?.(!open);
        }}
        className="press line-row line-press"
      >
        {r.href && <SiteIcon domain={hostOf(home?.href ?? r.href)} size={22} />}
        <span className="flex min-w-0 flex-1 items-baseline gap-2.5">
          <span className={`truncate text-[16px] font-medium ${r.about ? 'max-w-full shrink-0 sm:max-w-[60%]' : ''}`}>
            {main}
          </span>
          {r.about && <span className="min-w-0 truncate text-[15px] text-muted max-sm:hidden">{r.about}</span>}
        </span>
        {tail && <span className="hidden min-w-0 max-w-[40%] truncate text-[15px] text-muted sm:block">{tail}</span>}
        {end !== undefined && <span className="shrink-0">{end}</span>}
        {r.state === 'done' && <Icon name="check" size={18} className="shrink-0" aria-label="Done" />}
        {r.state === 'ai' && <Icon name="ai" size={18} className="shrink-0" aria-label="Handed to your AI" />}
        <Chevron open={open} />
      </button>
      {open && (
        <div className="fade-in px-2.5 pb-5 pt-2 sm:pl-[46px]">
          {r.about && <p className="mb-1.5 max-w-[62ch] text-[16px] leading-relaxed">{r.about}</p>}
          <p className="max-w-[62ch] text-[16px] leading-relaxed text-ink-2">
            {r.why} {r.how}
          </p>
          {r.draft && (
            <div className="mt-3 max-w-[62ch] rounded-2xl bg-hover p-4 text-[16px] leading-relaxed">{r.draft}</div>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {r.href && (
              <a href={r.href} target="_blank" rel="noreferrer" className={BTN_SOFT}>
                {r.act ?? (home ? (found ? 'Open the page' : 'Find the page') : 'Open')}{' '}
                <Icon name={home && !found && !r.act ? 'search' : 'external'} size={15} className="text-muted" />
              </a>
            )}
            {home && (
              <a href={home.href} target="_blank" rel="noreferrer" className={BTN_QUIET}>
                {home.label} <Icon name="external" size={15} className="text-muted" />
              </a>
            )}
            {r.draft && (
              <CopyPrompt words text={r.draft} id={r.id} label="Copy the words" done="Copied" className={BTN} />
            )}
            {canEdit && !finished && (
              <>
                {r.state === 'ai' ? (
                  <button type="button" onClick={() => onItem(r.id, 'open')} className={BTN_QUIET}>
                    Take it back
                  </button>
                ) : (
                  <button type="button" onClick={() => onItem(r.id, 'ai')} className={BTN_QUIET}>
                    Let my AI do it
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Done"
                  title="Done"
                  onClick={() => setAsking(true)}
                  className={BTN_ICON}
                >
                  <Icon name="check" size={18} />
                </button>
                <button
                  type="button"
                  aria-label="Not for me"
                  title="Not for me"
                  onClick={() => onItem(r.id, 'skip')}
                  className={BTN_ICON}
                >
                  <Icon name="x" size={18} />
                </button>
              </>
            )}
            {canEdit && finished && (
              <button type="button" onClick={() => onItem(r.id, 'open')} className={BTN_QUIET}>
                Put it back
              </button>
            )}
          </div>
          {asking && (
            <form
              className="fade-in mt-3 flex max-w-xl flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                onItem(r.id, 'done', proof.trim());
                setAsking(false);
              }}
            >
              <input
                aria-label="The address of the page"
                type="url"
                value={proof}
                onChange={(e) => setProof(e.target.value)}
                placeholder="Paste the address, and we'll check it"
                className="rt-field h-11 min-w-[240px] flex-1 bg-hover px-4 text-[17px]"
              />
              <button type="submit" className={BTN_SOFT}>
                {proof.trim() ? 'Check it' : 'Just done'}
              </button>
            </form>
          )}
        </div>
      )}
    </li>
  );
}

/** Google's own button needs the owner signed in: one list of pages, one tap each. */
function AskGoogle({ r, canEdit, onItem }: { r: Recommend; canEdit: boolean; onItem: OnItem }) {
  const done = r.state === 'done';
  return (
    <div className={done ? 'opacity-50' : ''}>
      <ul>
        {(r.links ?? []).map((l) => (
          <li key={l.href}>
            <a href={l.href} target="_blank" rel="noreferrer" className="line-row line-press press">
              <span className="min-w-0 flex-1 truncate text-[16px] font-medium">{pageName(l.label)}</span>
              <Icon name="external" size={16} className="shrink-0 text-muted" />
            </a>
          </li>
        ))}
      </ul>
      {canEdit && (
        <button type="button" onClick={() => onItem(r.id, done ? 'open' : 'done')} className={`${BTN_QUIET} mt-1`}>
          <Icon name="check" size={16} /> {done ? 'Not done' : 'Done'}
        </button>
      )}
    </div>
  );
}

export function OutsidePart({ v, canEdit, onItem }: { v: TrafficView; canEdit: boolean; onItem: OnItem }) {
  const open = (r: Recommend) => r.state !== 'done' && r.state !== 'skip';
  const count = (kind: Recommend['kind']) => {
    const list = v.recommend.filter((r) => r.kind === kind);
    return kind === 'ask-google'
      ? list.filter(open).reduce((a, r) => a + (r.links?.length ?? 0), 0)
      : list.filter(open).length;
  };
  const kinds = KINDS.filter(([k]) => v.recommend.some((r) => r.kind === k));
  // The first part that has something in it.
  const [tab, setTab] = useState<Tab>(
    kinds.find(([k]) => count(k) > 0)?.[0] ??
      (v.links.rows.length === 0 && v.links.sent?.length ? 'sent' : (kinds[0]?.[0] ?? 'earned')),
  );
  const [more, setMore] = useState(false);
  const handed = v.recommend.filter((r) => r.state === 'ai').length;
  const send = `Run \`${v.cli} grow tasks\` for ${v.domain}. It lists the jobs I've handed you, the rules, and the product facts to use. Follow the rules exactly. Ask me for any login or code you need, and use only my own accounts. When a job is done, run \`${v.cli} grow done <id> --proof <address of the page>\`, and RankTape will check it.`;
  const list = v.recommend.filter((r) => r.kind === tab);
  const cut = !more && list.length > 8;
  const hint = KINDS.find(([k]) => k === tab)?.[2];
  const pick = (t: Tab) => {
    setTab(t);
    setMore(false);
  };
  const links = useLinkMap({ v, canEdit, onItem });
  const phone = usePhone();
  const tile = (t: Tab, n: number | null, label: string) => (
    <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => pick(t)} className="heap press">
      <b className="num">{n === null ? '–' : compact(n)}</b>
      <span>{label}</span>
    </button>
  );
  const none = (says: string) => <p className="py-6 text-center text-[16px] text-muted">{says}</p>;
  const mine = (
    <section className="card rise min-w-0 p-4 sm:p-6" style={{ '--i': 2 } as CSSProperties} aria-label="Your links">
      <header className="flex min-h-9 items-center gap-1">
        <h2 className="card-h">Your links</h2>
        {hint && <InfoTip>{hint}</InfoTip>}
        {canEdit && handed > 0 && (
          <CopyPrompt primary text={send} id="send-ai" label={`Send my AI (${handed})`} className="ml-auto" />
        )}
      </header>
      <div
        className="heaps"
        style={{ gridTemplateColumns: `repeat(${Math.min(phone ? 4 : 6, kinds.length + 2)}, minmax(0, 1fr))` }}
        role="tablist"
        aria-label="Links"
      >
        {kinds.map(([k, label]) => tile(k, count(k), label))}
        {tile('earned', v.links.live, 'Earned')}
        {tile('sent', v.links.sentPeople ?? null, 'Sent')}
      </div>
      <div key={tab}>
        {tab === 'ask-google' && list[0] && <AskGoogle r={list[0]} canEdit={canEdit} onItem={onItem} />}
        {tab !== 'ask-google' && tab !== 'earned' && tab !== 'sent' && (
          <>
            {list.length === 0 && none(v.researchedAt ? 'Nothing right now.' : 'Research your site to fill this in.')}
            <ul>
              {(cut ? list.slice(0, 8) : list).map((r) => (
                <Item key={r.id} r={r} canEdit={canEdit} onItem={onItem} />
              ))}
            </ul>
            {cut && <ShowAll n={list.length} onClick={() => setMore(true)} />}
          </>
        )}
        {tab === 'earned' && (
          <Lines
            rows={v.links.rows}
            id={(l) => l.url}
            icon={(l) => <SiteIcon domain={hostOf(l.url)} size={22} />}
            name={(l) => hostOf(l.url)}
            title={(l) => (l.checkedAt ? `Checked ${timeAgo(l.checkedAt)}` : undefined)}
            cols={[
              {
                key: 'state',
                w: 96,
                get: (l) =>
                  l.live ? (
                    <Icon name="check" size={18} className="text-up-good" aria-label="Live" />
                  ) : l.lostAt ? (
                    <span className="text-down-bad">Lost</span>
                  ) : l.named ? (
                    'No link yet'
                  ) : (
                    'Not yet'
                  ),
              },
            ]}
            side={(l) => (
              <a
                href={l.url}
                target="_blank"
                rel="noreferrer"
                aria-label={`Open ${hostOf(l.url)}`}
                title={l.url}
                className="press grid h-10 w-10 shrink-0 place-items-center rounded-xl text-muted hover:bg-hover hover:text-ink"
              >
                <Icon name="external" size={16} />
              </a>
            )}
            empty={canEdit ? 'No link yet. When a place mentions you, paste its address here.' : 'No link yet.'}
          />
        )}
        {tab === 'sent' &&
          (v.links.sent ? (
            <Lines
              rows={v.links.sent}
              id={(s) => s.host}
              icon={(s) => {
                const who = senderName(s.host);
                return who.brand && hasBrand(who.brand) ? (
                  <BrandIcon name={who.brand} size={22} />
                ) : (
                  <SiteIcon domain={s.host} size={22} />
                );
              }}
              name={(s) => senderName(s.host).name}
              title={(s) => s.host}
              bar={(s) => (s.visitors / Math.max(1, ...v.links.sent!.map((x) => x.visitors))) * 100}
              cols={[
                {
                  key: 'n',
                  w: 56,
                  strong: true,
                  get: (s) => compact(s.visitors),
                  title: () => 'People it sent, 28 days',
                },
              ]}
              first={8}
              empty="No site sent anyone in the last 28 days."
            />
          ) : (
            none("Couldn't count this just now. It comes back by itself.")
          ))}
      </div>
    </section>
  );
  const pane = (key: string, label: string, icon: string, body: ReactNode) =>
    body ? { key, label, icon, body } : null;
  return (
    <Panes
      id="links"
      panes={
        phone
          ? [
              pane('map', 'You miss', 'links', links.map),
              pane('write', 'Write to', 'mail', links.write),
              pane('mine', 'Yours', 'check', mine),
            ]
          : [
              pane('map', 'You miss', 'links', links.map),
              pane(
                'rest',
                'Yours',
                'check',
                links.write ? (
                  <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
                    {links.write}
                    {mine}
                  </div>
                ) : (
                  mine
                ),
              ),
            ]
      }
    />
  );
}
