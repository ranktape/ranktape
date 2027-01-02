import { useState, type CSSProperties, type ReactNode } from 'react';
import { send, toast, useData } from '../../api';
import { useApp } from '../../context';
import { timeAgo } from '../../format';
import { useLiveEvent } from '../../live';
import { navigate } from '../../router';
import { Icon } from '../../components/icons';
import { Lines } from '../../components/Lines';
import { IconButton, InfoTip, LiveDot, Spinner } from '../../components/ui';
import { CopyPrompt, useNow } from './shared';

/**
 * The parts of the site only its owner opens (an admin area), beside the pages everyone sees: who opened each
 * one lately, and what a stranger gets there. The full story, with every finding, is in Settings > Private
 * pages.
 */

type Door = 'hidden' | 'locked' | 'sign-in' | 'open' | 'unknown';
interface Area {
  path: string;
  people: number;
  opened: number;
  lastAt: number | null;
  check: { at: number; door: Door; findings: Array<{ id: string; state: 'good' | 'bad' | 'unknown' }> } | null;
}
interface Person {
  id: string;
  area: string;
  who: string;
  lastAt: number;
  visits: number;
  opened: number;
  isNew: boolean;
}
interface View {
  areas: Area[];
  people: Person[];
  ideas: Array<{ path: string; people: number }>;
  most: number;
}

const DOOR: Record<Door, string> = {
  hidden: 'Hidden from strangers',
  locked: 'Locked to strangers',
  'sign-in': 'Strangers must sign in',
  open: 'Open to anyone',
  unknown: 'Not tried yet',
};

/** In it now: opened within this long. */
const NOW_MS = 2 * 60_000;

function tagAsk(domain: string, path: string): string {
  return [
    `On ${domain}, ${path} is the owner's private area. Add the RankTape tag to every page under ${path} (in the layout those pages share), exactly as it is on the other pages, so RankTape can show the owner who opens them. RankTape keeps these visits out of the site's numbers.`,
    "Change nothing else: no design, no layout, no words. Work on a local branch and don't deploy until the owner has looked.",
  ].join('\n\n');
}

function findAsk(domain: string): string {
  return `Find the address of ${domain}'s admin or staff area in its code: the pages only the owner opens, like /admin. Change nothing. Tell me the address, so I can add it in RankTape (Grow > Pages > Private areas).`;
}

/** Its card, for an owner only. */
export function usePrivateAreas(): ReactNode {
  const { base, isAdmin, isDemo, isShare, site } = useApp();
  const can = isAdmin && !isDemo && !isShare;
  const q = useData<View>(can ? `${base}/private` : null);
  const now = useNow(15_000);
  const [typed, setTyped] = useState('');
  const [adding, setAdding] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  // Someone just opened one: the list is asked again (the ping itself says nothing about who).
  useLiveEvent<null>(can ? base : null, 'private', () => q.reload());
  if (!can || !q.data) return null;
  const v = q.data;

  const add = async (path: string) => {
    setAdding(path);
    try {
      await send('POST', `${base}/private`, { path });
      setTyped('');
      q.reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
    setAdding('');
  };
  const leaks = (a: Area) => (a.check?.findings ?? []).filter((f) => f.state === 'bad' && f.id !== 'door').length;
  const bad = (a: Area) => a.check?.door === 'open' || leaks(a) > 0;
  const door = (a: Area) =>
    `${a.check ? DOOR[a.check.door] : DOOR.unknown}${leaks(a) ? `. ${leaks(a)} ${leaks(a) === 1 ? 'thing gives' : 'things give'} it away` : ''}`;
  const inNow = (a: Area) => a.lastAt !== null && now - a.lastAt < NOW_MS;
  // With one of them there is nothing to choose: its people are there at once.
  const shown = open ?? (v.areas.length === 1 ? v.areas[0]!.path : null);

  return (
    <section className="card rise min-w-0 p-4 sm:p-6" style={{ '--i': 1 } as CSSProperties} aria-label="Private areas">
      <header className="flex min-h-9 items-center gap-1">
        <h2 className="card-h">Private areas</h2>
        <InfoTip>
          The pages only you open, like /admin. They are kept out of your numbers, and you hear when someone new gets
          in.
        </InfoTip>
        <span className="flex-1" />
        {v.areas.length > 0 ? (
          <IconButton
            icon="arrowRight"
            size={18}
            label="Everyone who opened them"
            onClick={() => navigate({ view: 'settings', params: { tab: 'private' } })}
          />
        ) : (
          <CopyPrompt icon text={findAsk(site.domain)} id="private-find" label="Ask my AI where it is" />
        )}
      </header>

      {v.areas.length > 0 ? (
        <Lines
          rows={v.areas}
          id={(a) => a.path}
          icon={(a) => <Icon name="lock" size={17} className={bad(a) ? 'text-down-bad' : 'text-ink-2'} />}
          name={(a) => a.path}
          note={(a) => <span className={bad(a) ? 'font-medium text-down-bad' : ''}>{door(a)}</span>}
          title={door}
          cols={[
            {
              key: 'at',
              w: 84,
              phone: 74,
              get: (a) => (inNow(a) ? <LiveDot /> : a.lastAt ? timeAgo(a.lastAt, now) : '–'),
              title: (a) => (a.lastAt ? 'Last opened' : 'Nobody seen yet'),
            },
            { key: 'n', w: 40, phone: 30, strong: true, get: (a) => a.people, title: () => 'People, 30 days' },
          ]}
          onOpen={(a) => setOpen(shown === a.path ? '' : a.path)}
          isOpen={(a) => shown === a.path}
          body={(a) => {
            const here = v.people.filter((p) => p.area === a.path).slice(0, 4);
            return (
              <div className="fade-in px-1.5 pb-3 sm:pl-12 sm:pr-2.5">
                <p className={`text-[15px] sm:hidden ${bad(a) ? 'font-medium text-down-bad' : 'text-muted'}`}>
                  {door(a)}
                </p>
                <ul>
                  {here.map((p) => (
                    <li key={p.id} className="flex min-h-10 items-center gap-3 text-[16px]">
                      <span className="min-w-0 flex-1 truncate">{p.who}</span>
                      {p.isNew && <span className="shrink-0 font-medium">New</span>}
                      {!p.opened && <span className="shrink-0 text-muted">turned away</span>}
                      <span className="tnum shrink-0 text-[15px] text-muted">{timeAgo(p.lastAt, now)}</span>
                    </li>
                  ))}
                </ul>
                {!a.lastAt && (
                  <div className="mt-1 flex items-center gap-2">
                    <p className="min-w-0 flex-1 text-[15px] text-muted">We see only pages with our tag on them.</p>
                    <CopyPrompt text={tagAsk(site.domain, a.path)} id={`private-tag:${a.path}`} label="Put it there" />
                  </div>
                )}
              </div>
            );
          }}
        />
      ) : (
        <>
          <Lines
            rows={v.ideas}
            id={(x) => x.path}
            icon={() => <Icon name="lock" size={17} className="text-muted" />}
            name={(x) => x.path}
            title={() => 'Looks like an admin area'}
            cols={[
              { key: 'n', w: 40, strong: true, get: (x) => x.people, title: () => 'People who opened it this month' },
            ]}
            side={(x) => (
              <button
                type="button"
                disabled={Boolean(adding)}
                onClick={() => void add(x.path)}
                className="press inline-flex h-10 shrink-0 items-center rounded-xl bg-s1 px-3.5 text-[15px] font-medium text-on-s1 disabled:opacity-60"
              >
                {adding === x.path ? 'Adding…' : 'Make it private'}
              </button>
            )}
            empty={null}
          />
          <form
            className="mt-2 flex h-12 items-center gap-2 rounded-[14px] bg-[var(--sunken)] pl-3.5 pr-1.5 focus-within:shadow-[0_0_0_2px_var(--ink)]"
            onSubmit={(e) => {
              e.preventDefault();
              if (typed.trim()) void add(typed.trim());
            }}
          >
            <Icon name="lock" size={17} className="shrink-0 text-muted" />
            <input
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder="/admin"
              aria-label="Address of your admin area"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="go"
              className="bare-input min-w-0 flex-1 bg-transparent text-[16px] outline-none"
            />
            <button
              type="submit"
              disabled={!typed.trim() || Boolean(adding)}
              aria-label="Add"
              title="Add"
              className="press grid h-9 w-9 shrink-0 place-items-center rounded-[10px] bg-s1 text-on-s1 disabled:opacity-25"
            >
              {adding && adding === typed.trim() ? <Spinner /> : <Icon name="plus" size={18} />}
            </button>
          </form>
        </>
      )}
    </section>
  );
}
