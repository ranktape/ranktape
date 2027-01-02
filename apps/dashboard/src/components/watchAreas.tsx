import { useEffect, useRef, useState } from 'react';
import { splitWhere, type Where } from '@ranktape/shared/src/areas';
import { send, toast, useData } from '../api';
import { compact } from '../format';
import { Icon } from './icons';
import { Button, ErrorNote, InfoTip, Input, Spinner, Tip, useCopy } from './ui';

/**
 * "What should we watch?" A website is its public pages, and often an app behind a sign-in, with people in
 * different roles. We find the parts ourselves (server: areas/find.ts) and draw them as a little map of the
 * site: the public pages at the root, always on, and each part a branch with its own switch. Every clue is an
 * icon that says where it came from when you point at it. Roles are chips. Recordings follow the same
 * switches.
 */

type Clue = 'robots' | 'links' | 'code' | 'door' | 'visits';
type Kind = 'signin' | 'app' | 'staff' | 'role';
interface FoundArea {
  where: string;
  kind: Kind;
  role: string;
  clues: Clue[];
  views: number;
  people: number;
}
interface Found {
  at: number;
  domain: string;
  model: { kind: 'saas' | 'marketplace' | 'shop' | 'content'; words: string[] } | null;
  areas: FoundArea[];
  roles: Array<{ name: string; people: number }>;
  total: { views: number; people: number };
  read: { robots: boolean; home: boolean; scripts: number; visits: boolean };
}
interface Choice {
  areas: Array<{ where: string; role: string; count: boolean; rec: boolean }>;
  roles: Array<{ name: string; count: boolean }>;
  at: number;
}
interface View {
  choice: Choice | null;
  found: Found | null;
  recordings: boolean;
}
interface Row {
  where: string;
  role: string;
  kind: Kind | 'yours';
  clues: Clue[];
  views: number;
  people: number;
  count: boolean;
  rec: boolean;
}
interface RoleRow {
  name: string;
  people: number;
  count: boolean;
}

const MODEL: Record<NonNullable<Found['model']>['kind'], string> = {
  saas: 'App',
  marketplace: 'Marketplace',
  shop: 'Shop',
  content: 'Blog',
};
const ICON: Record<Row['kind'], string> = { signin: 'key', app: 'user', staff: 'lock', role: 'team', yours: 'edit' };
/** Each clue as an icon, and what it means when you point at it. */
const CLUE: Array<[Exclude<Clue, 'visits'>, string, string]> = [
  ['door', 'lock', 'Asks strangers to sign in'],
  ['code', 'code', "Named in your site's code"],
  ['links', 'links', 'Linked from your home page'],
  ['robots', 'search', 'Hidden from Google by your robots.txt'],
];
const STAFF_ROLE = /^(super ?admin|superadmin|admin|administrator|staff|internal|moderator|mod|ops)$/;
const DAY = 86_400_000;

const plural = (n: number, one: string, many: string) => `${compact(n)} ${n === 1 ? one : many}`;
const snap = (rows: Row[], roles: RoleRow[]) =>
  JSON.stringify({
    a: rows.map(({ where, role, count, rec }) => ({ where, role, count, rec })),
    r: roles.map(({ name, count }) => ({ name, count })),
  });

/**
 * What the switches start at. A new website starts with only its public pages (and signing in) watched. An
 * older one that never chose is shown as it is: everything counted.
 */
function startRows(found: Found | null, choice: Choice | null, fresh: boolean): Row[] {
  const saved = new Map((choice?.areas ?? []).map((a) => [a.where, a]));
  const rows: Row[] = (found?.areas ?? []).map((f) => {
    const s = saved.get(f.where);
    const count = s ? s.count : choice || fresh ? f.kind === 'signin' : true;
    return { ...f, role: s?.role ?? f.role, count, rec: s ? s.rec : count };
  });
  for (const a of choice?.areas ?? [])
    if (!rows.some((r) => r.where === a.where)) rows.push({ ...a, kind: 'yours', clues: [], views: 0, people: 0 });
  return rows;
}
function startRoles(found: Found | null, choice: Choice | null, fresh: boolean): RoleRow[] {
  const saved = new Map((choice?.roles ?? []).map((r) => [r.name, r.count]));
  const rows: RoleRow[] = (found?.roles ?? []).map((r) => ({
    ...r,
    count: saved.get(r.name) ?? (choice || fresh ? !STAFF_ROLE.test(r.name) : true),
  }));
  for (const r of choice?.roles ?? [])
    if (!rows.some((x) => x.name === r.name)) rows.push({ name: r.name, people: 0, count: r.count });
  return rows;
}

/**
 * Is area a inside area b (and not b itself)? "/dashboard/welcome" is in "/dashboard"; "app.x.com/admin" in
 * "app.x.com".
 */
function within(a: Where, b: Where): boolean {
  if (!b.host && !b.path) return false;
  if (b.host && a.host !== b.host) return false;
  if (b.path && !(a.path === b.path || a.path.startsWith(b.path + '/'))) return false;
  return !(a.host === b.host && a.path === b.path);
}

/** The whole website as one bar: each part its share of the last 4 weeks' page views, filled when counted. */
function ShareBar({ total, rows }: { total: Found['total']; rows: Row[] }) {
  const top = rows.filter((r) => !rows.some((o) => o !== r && within(splitWhere(r.where), splitWhere(o.where))));
  const inParts = top.reduce((s, r) => s + r.views, 0);
  const all = Math.max(total.views, inParts);
  const parts = [
    { key: 'public', label: 'Public pages', views: Math.max(0, total.views - inParts), on: true },
    ...top.map((r) => ({ key: r.where, label: `${r.role} · ${r.where}`, views: r.views, on: r.count })),
  ].filter((p) => p.views > 0);
  const counted = parts.filter((p) => p.on).reduce((s, p) => s + p.views, 0);
  const share = Math.round((counted / all) * 100);
  return (
    <div className="flex items-center gap-4">
      <div
        className="flex h-3 min-w-0 flex-1 gap-[2px]"
        role="img"
        aria-label={`${share}% of ${plural(all, 'page view', 'page views')} in 4 weeks counted`}
      >
        {parts.map((p, i) => (
          <span
            key={p.key}
            data-tip={`${p.label}: ${plural(p.views, 'view', 'views')}${p.on ? '' : ', off'}`}
            className={`area-seg tip ${i > 0 && i === parts.length - 1 ? 'tip-end' : ''}`}
            style={{ flexGrow: p.views, flexBasis: 6 }}
          >
            <span className={`area-seg-fill ${p.on ? '' : 'is-off'}`} />
          </span>
        ))}
      </div>
      <span className="shrink-0 text-[16px] text-ink-2" aria-hidden>
        <span className="font-semibold tabular-nums text-ink">{share}%</span> counted
      </span>
    </div>
  );
}

/** What we read, as four small marks. Spinning while we look, never ticked early. */
function WhatWeRead({ read, views, looking }: { read: Found['read'] | null; views: number; looking: boolean }) {
  const wait = (what: string) => (looking ? `Reading ${what}` : 'Not read yet');
  const items: Array<[string, string, boolean | null]> = [
    [
      'robots.txt',
      read ? (read.robots ? 'We read your robots.txt' : 'Your site has no robots.txt') : wait('your robots.txt'),
      read ? read.robots : null,
    ],
    [
      'Home page',
      read ? (read.home ? 'We read your home page' : "Your home page didn't open") : wait('your home page'),
      read ? read.home : null,
    ],
    [
      'Code',
      read
        ? read.scripts
          ? `We read ${plural(read.scripts, "file of your site's code", "files of your site's code")}`
          : 'No code we could read'
        : wait("your site's code"),
      read ? read.scripts > 0 : null,
    ],
    [
      'Visits',
      read
        ? read.visits && views > 0
          ? `${plural(views, 'page view', 'page views')} in the last 4 weeks`
          : 'No visits yet'
        : wait('4 weeks of visits'),
      read ? read.visits && views > 0 : null,
    ],
  ];
  return (
    <ul className="tips-here flex flex-wrap gap-x-4 gap-y-1.5 text-[15px]" aria-label="What we read">
      {items.map(([label, tip, ok]) => (
        <li key={label}>
          <Tip tip={tip} className={`gap-1.5 ${ok === false ? 'text-muted' : 'text-ink-2'}`}>
            {looking ? (
              <Spinner size={13} />
            ) : ok ? (
              <Icon name="check" size={14} strokeWidth={2.5} />
            ) : (
              <Icon name="minus" size={14} />
            )}
            {label}
          </Tip>
        </li>
      ))}
    </ul>
  );
}

/** One part of the site: the whole row is its switch. Clues, the recording switch and Remove sit above it. */
function Part({
  r,
  i,
  recordings,
  onChange,
  onRemove,
}: {
  r: Row;
  i: number;
  recordings: boolean;
  onChange: (r: Row) => void;
  onRemove?: () => void;
}) {
  const clues = CLUE.filter(([c]) => r.clues.includes(c));
  return (
    <div
      className={`area-row tips-here step-in ${r.count ? '' : 'is-off'}`}
      style={{ animationDelay: `${Math.min(i, 8) * 55}ms` }}
    >
      <span className={`area-node ${r.count ? 'is-on' : ''}`} aria-hidden>
        <Icon name={ICON[r.kind]} size={14} />
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-0.5">
        <span className="area-name text-[17px] font-semibold tracking-[-0.01em]">{r.role}</span>
        <span className="min-w-0 truncate font-mono text-[15px] text-muted">{r.where}</span>
        {(clues.length > 0 || r.people > 0) && (
          <span className="flex items-center gap-0.5 text-faint">
            {clues.map(([c, icon, words]) => (
              <Tip
                key={c}
                tip={words}
                className="h-7 w-7 justify-center rounded-full hover:bg-hover hover:text-ink-2 focus:bg-hover focus:text-ink-2"
              >
                <Icon name={icon} size={15} />
              </Tip>
            ))}
            {r.people > 0 && (
              <Tip
                tip={`${plural(r.people, 'person', 'people')} in the last 4 weeks`}
                className="h-7 gap-1 rounded-full px-1.5 text-[15px] tabular-nums hover:bg-hover hover:text-ink-2 focus:bg-hover focus:text-ink-2"
              >
                <Icon name="visitors" size={15} />
                {compact(r.people)}
              </Tip>
            )}
          </span>
        )}
      </div>
      {recordings && r.count && (
        <button
          type="button"
          role="switch"
          aria-checked={r.rec}
          aria-label="Record screens here"
          data-tip={r.rec ? 'Recording screens here' : 'Not recording here'}
          onClick={() => onChange({ ...r, rec: !r.rec })}
          className={`area-rec tip tip-end press relative z-10 ${r.rec ? 'is-on' : ''}`}
        >
          <span className="area-rec-dot" aria-hidden />
          <span className="max-sm:hidden" aria-hidden>
            Rec
          </span>
        </button>
      )}
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${r.where}`}
          data-tip="Remove"
          className="tip tip-end press relative z-10 grid h-8 w-8 place-items-center rounded-full text-faint hover:bg-hover hover:text-ink"
        >
          <Icon name="trash" size={15} />
        </button>
      )}
      <button
        type="button"
        role="switch"
        aria-checked={r.count}
        aria-label={`Watch ${r.role}, ${r.where}`}
        onClick={() => onChange({ ...r, count: !r.count, rec: !r.count ? r.rec || !r.count : false })}
        className="area-switch"
      >
        <span className="area-knob" />
      </button>
    </div>
  );
}

/** Find a part we missed: a quiet "+" branch that opens into two fields. */
function AddPart({ domain, onAdd }: { domain: string; onAdd: (where: string, role: string) => boolean }) {
  const [open, setOpen] = useState(false);
  const [where, setWhere] = useState('');
  const [role, setRole] = useState('');
  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)} className="area-row area-add w-full text-left">
        <span className="area-node is-add" aria-hidden>
          <Icon name="plus" size={14} />
        </span>
        <span className="text-[16px] font-medium">Add a part</span>
      </button>
    );
  return (
    <form
      className="area-row fade-in flex-wrap !items-center"
      onSubmit={(e) => {
        e.preventDefault();
        if (onAdd(where.trim(), role.trim())) {
          setWhere('');
          setRole('');
          setOpen(false);
        }
      }}
    >
      <span className="area-node is-add" aria-hidden>
        <Icon name="plus" size={14} />
      </span>
      <Input
        autoFocus
        aria-label="A part we missed"
        value={where}
        onChange={(e) => setWhere(e.target.value)}
        placeholder={`/members or app.${domain.replace(/:\d+$/, '')}`}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        className="!h-10 min-w-0 flex-[2_1_180px]"
      />
      <Input
        aria-label="Who uses it"
        value={role}
        onChange={(e) => setRole(e.target.value)}
        placeholder="Who uses it"
        className="!h-10 min-w-0 flex-[1_1_130px]"
      />
      <div className="flex items-center gap-1">
        <Button type="submit" size="sm" disabled={!where.trim()}>
          Add
        </Button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label="Cancel"
          className="press grid h-9 w-9 place-items-center rounded-full text-faint hover:bg-hover hover:text-ink"
        >
          <Icon name="x" size={15} />
        </button>
      </div>
    </form>
  );
}

/** The roles your app names, as chips you press. With none yet, the one line that sends them. */
function Roles({
  roles,
  canChange,
  onChange,
}: {
  roles: RoleRow[];
  canChange: boolean;
  onChange: (roles: RoleRow[]) => void;
}) {
  const [copied, copy] = useCopy();
  const line = 'ranktape.identify(id, { role })';
  return (
    <section className="card p-5 sm:p-6">
      <div className="flex items-center gap-0.5">
        <h3 className="text-[17px] font-semibold tracking-[-0.01em]">Roles</h3>
        <InfoTip>Your app names each person's role when they sign in. Choose whose visits count.</InfoTip>
      </div>
      {roles.length ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {roles.map((r, i) => (
            <button
              key={r.name}
              type="button"
              role="switch"
              disabled={!canChange}
              aria-checked={r.count}
              onClick={() => onChange(roles.map((x) => (x.name === r.name ? { ...x, count: !x.count } : x)))}
              className="chip-switch press step-in"
              style={{ animationDelay: `${Math.min(i, 8) * 45}ms` }}
            >
              <span className="chip-switch-mark" aria-hidden>
                <Icon name={r.count ? 'check' : 'plus'} size={13} strokeWidth={2.5} />
              </span>
              <span className="capitalize">{r.name}</span>
              {r.people > 0 && (
                <>
                  <span className="chip-switch-n" aria-hidden>
                    {compact(r.people)}
                  </span>
                  <span className="sr-only">, {plural(r.people, 'person', 'people')}</span>
                </>
              )}
            </button>
          ))}
        </div>
      ) : (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-[15px] text-muted">
          <span>None yet.</span>
          <button
            type="button"
            onClick={() => copy(line)}
            data-tip={copied ? 'Copied' : 'Copy'}
            className="tip press inline-flex h-9 items-center gap-2 whitespace-nowrap rounded-[10px] bg-[var(--sunken)] px-3 font-mono text-[15px] text-ink-2 hover:text-ink"
          >
            {line}
            <Icon name={copied ? 'check' : 'copy'} size={14} />
          </button>
        </div>
      )}
    </section>
  );
}

/**
 * `canChange`: only an admin may choose, or send us to look at the site again; everyone else sees the choice
 * as it stands.
 */
export function WatchChooser({
  base,
  domain,
  fresh = false,
  canChange = true,
  saveLabel,
  onSaved,
  onBack,
}: {
  base: string;
  domain: string;
  fresh?: boolean;
  canChange?: boolean;
  saveLabel: string;
  onSaved?: () => void;
  onBack?: () => void;
}) {
  const v = useData<View>(`${base}/areas`);
  const [found, setFound] = useState<Found | null>(null);
  const [looking, setLooking] = useState(false);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [start, setStart] = useState('');
  const [saving, setSaving] = useState(false);
  const asked = useRef(false);

  const begin = (f: Found | null, choice: Choice | null) => {
    const a = startRows(f, choice, fresh);
    const b = startRoles(f, choice, fresh);
    setRows(a);
    setRoles(b);
    setStart(snap(a, b));
  };

  const look = async (again: boolean) => {
    setLooking(true);
    try {
      const r = await send<{ found: Found }>('POST', `${base}/areas/look${again ? '?again=1' : ''}`);
      setFound(r.found);
      begin(r.found, v.data?.choice ?? null);
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
    setLooking(false);
  };

  // First open: the last look if it's recent, or a new one.
  useEffect(() => {
    if (!v.data || asked.current) return;
    asked.current = true;
    const f = v.data.found;
    if (f && (!canChange || Date.now() - f.at < DAY)) {
      setFound(f);
      begin(f, v.data.choice);
    } else {
      begin(null, v.data.choice);
      if (canChange) void look(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v.data]);

  const choice = v.data?.choice ?? null;
  const now = rows ? snap(rows, roles) : '';
  const dirty = !!rows && now !== start;
  // Before the first choice Save is there at once: pressing it says "yes, count every part". Not with no part
  // to choose, and never for someone who can't save.
  const changed =
    canChange &&
    !!rows &&
    (dirty || (choice ? now !== JSON.stringify({ a: choice.areas, r: choice.roles }) : rows.length + roles.length > 0));

  if (v.error) return <ErrorNote error={v.error} onRetry={v.reload} />;
  if (!v.data || !rows)
    return (
      <div className="grid h-60 place-items-center text-ink-2">
        <Spinner />
      </div>
    );

  const recordings = v.data.recordings;
  const save = async () => {
    setSaving(true);
    try {
      await send('PUT', `${base}/areas`, {
        areas: rows.map(({ where, role, count, rec }) => ({ where, role, count, rec })),
        roles: roles.map(({ name, count }) => ({ name, count })),
      });
      setStart(snap(rows, roles));
      v.reload();
      toast(fresh ? 'Watching' : 'Saved');
      onSaved?.();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
    setSaving(false);
  };
  const undo = () => {
    const s = JSON.parse(start) as {
      a: Array<Pick<Row, 'where' | 'role' | 'count' | 'rec'>>;
      r: Array<Pick<RoleRow, 'name' | 'count'>>;
    };
    const back = new Map(s.a.map((a) => [a.where, a]));
    setRows(rows.filter((r) => back.has(r.where)).map((r) => ({ ...r, ...back.get(r.where)! })));
    setRoles(roles.map((r) => ({ ...r, count: s.r.find((x) => x.name === r.name)?.count ?? r.count })));
  };
  const add = (where: string, role: string) => {
    if (!where) return false;
    if (rows.some((r) => r.where === where)) {
      toast('That part is already on the list', 'bad');
      return false;
    }
    setRows([
      ...rows,
      {
        where,
        role: role || 'Signed-in users',
        kind: 'yours',
        clues: [],
        views: 0,
        people: 0,
        count: false,
        rec: false,
      },
    ]);
    return true;
  };
  const suggest = () => {
    setRows(rows.map((r) => ({ ...r, count: r.kind === 'signin', rec: r.kind === 'signin' })));
    setRoles(roles.map((r) => ({ ...r, count: !STAFF_ROLE.test(r.name) })));
  };
  const everythingCounted =
    canChange &&
    !choice &&
    !fresh &&
    rows.some((r) => r.kind !== 'signin') &&
    rows.every((r) => r.count) &&
    roles.every((r) => r.count);
  const someOff = rows.some((r) => !r.count);
  const scanning = looking && !found;

  return (
    <div className={`space-y-4 ${fresh ? '' : 'pb-24'}`}>
      <section className="card p-5 sm:p-6">
        <div className="flex items-center gap-3">
          <h2 className="min-w-0 truncate text-[19px] font-semibold tracking-[-0.01em]">{domain}</h2>
          {found?.model && (
            <Tip
              tip={`It reads like one: “${found.model.words.join('”, “')}”`}
              className="shrink-0 rounded-full bg-[var(--sunken)] px-2.5 py-0.5 text-[15px] font-medium text-ink-2"
            >
              {MODEL[found.model.kind]}
            </Tip>
          )}
          <span className="flex-1" />
          {canChange && (
            <button
              type="button"
              onClick={() => void look(true)}
              disabled={looking}
              aria-label="Look again"
              data-tip="Look again"
              className="tip tip-end press grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted hover:bg-hover hover:text-ink disabled:opacity-60"
            >
              <span className={`grid place-items-center ${looking ? 'animate-spin' : ''}`}>
                <Icon name="refresh" size={17} />
              </span>
            </button>
          )}
        </div>
        <div className="mt-2">
          <WhatWeRead read={found?.read ?? null} views={found?.total.views ?? 0} looking={looking} />
        </div>
        {found && found.total.views > 0 && (
          <div className="mt-5">
            <ShareBar total={found.total} rows={rows} />
          </div>
        )}
        <p className="sr-only" aria-live="polite">
          {scanning
            ? `Looking at ${domain}`
            : `Found ${plural(rows.length, 'part', 'parts')} and ${plural(roles.length, 'role', 'roles')}`}
        </p>

        {everythingCounted && (
          <div className="fade-in mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[12px] bg-[var(--sunken)] py-2 pl-4 pr-2">
            <span className="min-w-0 flex-1 text-[15px] text-ink-2">Every part counts now.</span>
            <Button
              size="sm"
              onClick={suggest}
              data-tip="Count public pages and sign-in only, so your numbers show who search and AI bring"
              className="tip tip-end"
            >
              Use our suggestion
            </Button>
          </div>
        )}

        <fieldset disabled={!canChange} className="area-tree -mx-2.5 mt-5">
          <div className="area-row is-root">
            <span className="area-node is-on" aria-hidden>
              <Icon name="globe" size={14} />
            </span>
            <span className="area-name min-w-0 flex-1 text-[17px] font-semibold tracking-[-0.01em]">Public pages</span>
            <Tip
              end
              tip="Where Google and AI answers send people, so always on"
              className="text-[15px] font-medium text-muted"
            >
              Always on
            </Tip>
          </div>
          <ul className="area-branches">
            {scanning
              ? [0, 1, 2].map((i) => (
                  <li key={i} className="area-branch">
                    <div className="area-row" aria-hidden>
                      <span className="area-node" />
                      <span
                        className="h-3.5 animate-pulse rounded-full bg-[var(--sunken)]"
                        style={{ width: `${[38, 52, 30][i]}%`, animationDelay: `${i * 150}ms` }}
                      />
                    </div>
                  </li>
                ))
              : rows.map((r, i) => (
                  <li key={r.where} className="area-branch">
                    <Part
                      r={r}
                      i={i}
                      recordings={recordings}
                      onChange={(n) => setRows(rows.map((x) => (x.where === r.where ? n : x)))}
                      onRemove={
                        canChange && r.kind === 'yours'
                          ? () => setRows(rows.filter((x) => x.where !== r.where))
                          : undefined
                      }
                    />
                  </li>
                ))}
            {!scanning && !rows.length && (
              <li className="area-branch">
                <div className="area-row text-[15px] text-muted">
                  <span className="area-node" aria-hidden />
                  No app or admin pages found
                </div>
              </li>
            )}
            {canChange && (
              <li className="area-branch">
                <AddPart domain={domain} onAdd={add} />
              </li>
            )}
          </ul>
        </fieldset>
        {someOff && (
          <p className="fade-in mt-3 flex items-center gap-2.5 pl-[5px] text-[15px] text-muted">
            <span className="area-node !h-[18px] !w-[18px]" aria-hidden />
            Off: no views, clicks or recordings there. Sales and sign-ups still count.
          </p>
        )}
      </section>

      <Roles roles={roles} canChange={canChange} onChange={setRoles} />

      {fresh ? (
        <div className="flex items-center justify-center gap-3 pt-2">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="press h-14 px-4 text-[16px] font-medium text-muted hover:text-ink"
            >
              Back
            </button>
          )}
          <Button
            variant="primary"
            onClick={() => void save()}
            loading={saving}
            disabled={looking}
            className="!h-14 !min-w-[240px] !rounded-[16px] !text-[17px]"
          >
            {saveLabel}
          </Button>
        </div>
      ) : (
        <div className={`save-dock ${changed ? 'is-up' : ''}`} inert={!changed}>
          <div className="pop flex items-center gap-1 !rounded-full p-1.5">
            {dirty && (
              <button
                type="button"
                onClick={undo}
                className="press h-11 rounded-full px-4 text-[16px] font-medium text-ink-2 hover:bg-hover hover:text-ink"
              >
                Undo
              </button>
            )}
            <Button
              variant="primary"
              onClick={() => void save()}
              loading={saving}
              disabled={looking || !changed}
              className="!rounded-full !px-7"
            >
              {saveLabel}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
