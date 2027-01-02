import { useMemo, useState } from 'react';
import { openDoors } from '@ranktape/shared/src/doors';
import { ApiError, send, toast } from '../../api';
import { useApp } from '../../context';
import { timeAgo } from '../../format';
import { Icon } from '../../components/icons';
import { Lines } from '../../components/Lines';
import { LogoTile, OrgIcon } from '../../components/logos';
import { Panes } from '../../components/Panes';
import { InfoTip, Spinner } from '../../components/ui';
import { usePhone } from '../../media';
import { CopyPrompt, SevDot } from './shared';
import type { DoorCheck, DoorRow, Report } from './types';

/** A little door. Open means this crawler got the same page a person gets. */
function DoorIcon({ open, size = 22 }: { open: boolean; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M5 21V4a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v17"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <path d="M3 21h18" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      {open ? (
        <path
          d="M9 21V6.2a.8.8 0 0 1 1-.77l6.4 1.6a.8.8 0 0 1 .6.78V21"
          fill="currentColor"
          fillOpacity="0.12"
          stroke="currentColor"
          strokeWidth="1.6"
        />
      ) : (
        <rect x="8" y="6" width="8" height="15" rx=".6" fill="currentColor" />
      )}
      {open ? (
        <circle cx="11.5" cy="14" r="1" fill="currentColor" />
      ) : (
        <circle cx="13.8" cy="14" r="1" fill="var(--surface)" />
      )}
    </svg>
  );
}

const WHY: Record<DoorRow['door'], string> = {
  open: 'Open',
  robots: 'Closed by robots.txt',
  firewall: 'Refused by your server',
  thin: 'Gets an almost empty page',
  unknown: 'Not tested',
};
const SHORT: Record<DoorRow['door'], string> = {
  open: 'open',
  robots: 'robots.txt',
  firewall: 'your server',
  thin: 'almost empty',
  unknown: 'not tested',
};
const inkOf = (d: DoorRow['door']) =>
  d === 'open' ? 'var(--ring-good)' : d === 'unknown' ? 'var(--faint)' : 'var(--critical)';

/** One company: its mark and its door. Shut as soon as one of its robots can't come in. */
function Company({ name, rows, i }: { name: string; rows: DoorRow[]; i: number }) {
  const worst =
    rows.find((r) => r.door !== 'open' && r.door !== 'unknown') ?? rows.find((r) => r.door === 'unknown') ?? rows[0]!;
  return (
    <li
      className="door-cell"
      style={{ '--i': i } as React.CSSProperties}
      title={rows.map((r) => `${r.label}: ${WHY[r.door]}`).join('\n')}
    >
      <span className="flex items-center justify-between">
        <OrgIcon org={name} size={24} />
        <span role="img" aria-label={`${name}: ${WHY[worst.door]}`} style={{ color: inkOf(worst.door) }}>
          <DoorIcon open={worst.door === 'open'} size={24} />
        </span>
      </span>
      <span className="truncate text-[15px] font-medium">{name}</span>
    </li>
  );
}

export function DoorsTab({
  initial,
  report,
  onChange,
}: {
  initial: DoorCheck | null;
  report: Report | null;
  onChange: () => void;
}) {
  const { base, canEdit, isDemo, site } = useApp();
  const phone = usePhone();
  const [check, setCheck] = useState<DoorCheck | null>(initial);
  const [busy, setBusy] = useState(false);
  const [every, setEvery] = useState(false);

  const start = async () => {
    setBusy(true);
    try {
      setCheck(await send<DoorCheck>('POST', `${base}/grow/doors/check`));
      onChange();
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    }
    setBusy(false);
  };

  const { helpful, training, byCompany, closed } = useMemo(() => {
    const doors = check?.doors ?? [];
    const helpful = doors.filter((d) => d.purpose !== 'training');
    const training = doors.filter((d) => d.purpose === 'training');
    const byCompany = new Map<string, DoorRow[]>();
    for (const d of helpful) byCompany.set(d.company, [...(byCompany.get(d.company) ?? []), d]);
    return {
      helpful,
      training,
      byCompany: [...byCompany],
      closed: helpful.filter((d) => d.door !== 'open' && d.door !== 'unknown'),
    };
  }, [check]);

  const readChecks = (report?.checks ?? []).filter(
    (c) =>
      c.section === 'read' &&
      c.id !== 'ai-robots' &&
      c.id !== 'ai-firewall' &&
      (c.status === 'pass' || c.status === 'warn' || c.status === 'fail'),
  );
  const { open, of: tested } = openDoors(check) ?? { open: 0, of: 0 };
  // What to mend comes first.
  const inside = [...readChecks.filter((c) => c.status !== 'pass'), ...readChecks.filter((c) => c.status === 'pass')];

  if (!check) {
    return (
      <div className="card flex flex-col items-center gap-5 px-6 py-14 text-center">
        <div className="flex items-center gap-1.5">
          {['OpenAI', 'Anthropic', 'Perplexity', 'Google', 'Microsoft'].map((o) => (
            <LogoTile key={o} size={46} className="rounded-[12px]">
              <OrgIcon org={o} size={25} />
            </LogoTile>
          ))}
        </div>
        <div className="text-[26px] font-semibold tracking-tight">Can AI get in?</div>
        {busy ? (
          <Spinner size={22} />
        ) : isDemo ? null : (
          <button
            type="button"
            onClick={() => void start()}
            disabled={!canEdit}
            className="press inline-flex h-11 items-center gap-2 rounded-xl bg-s1 px-5 text-sm font-semibold text-on-s1 disabled:opacity-40"
          >
            <Icon name="play" size={14} /> Knock on every door
          </button>
        )}
      </div>
    );
  }

  const shown = every ? helpful : closed;
  const doors = (
    <section className="card rise p-4 sm:p-6" aria-label="Who can come in">
      <header className="mb-1 flex min-h-9 items-center gap-1">
        <h2 className="card-h">{tested ? 'AI at your door' : 'No door could be tested'}</h2>
        <span className="flex-1" />
        {closed.length > 0 && (
          <CopyPrompt
            icon
            label="Open them with my AI"
            text={`These crawlers can't get into ${site.domain}:\n${closed.map((d) => `- ${d.label} (${d.token}): ${WHY[d.door]}`).join('\n')}\n\nFor anything closed by robots.txt, change robots.txt so they're allowed, and don't touch anything else.${closed.some((d) => d.token === 'Google-Extended') ? ' Letting Google-Extended in also lets Google train on my pages: ask me about that one first.' : ''} For anything refused by the server, tell me exactly where to change it (Cloudflare: Security → Bots), because I have to do that part myself. Work on a local branch and don't deploy.`}
          />
        )}
        {canEdit && !isDemo && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void start()}
            aria-label="Check again"
            title={`Check again. Checked ${timeAgo(check.at)}`}
            className="press grid h-10 w-10 place-items-center rounded-xl text-muted hover:bg-hover hover:text-ink disabled:opacity-40"
          >
            {busy ? <Spinner /> : <Icon name="refresh" size={17} />}
          </button>
        )}
      </header>
      {tested > 0 && (
        <div className="stand one">
          <span className="stand-now">
            <span className="num">{open}</span>
            <span className="text-[20px] font-medium text-muted">of {tested} open</span>
          </span>
        </div>
      )}
      <ul className="doors-grid">
        {byCompany.map(([name, rows], i) => (
          <Company key={name} name={name} rows={rows} i={i} />
        ))}
      </ul>
      <Lines
        rows={shown}
        id={(d) => d.token}
        icon={(d) => <OrgIcon org={d.company} size={19} />}
        name={(d) => d.label}
        title={(d) => `${d.token}: ${WHY[d.door]}${d.status ? ` (${d.status})` : ''}`}
        cols={[
          {
            key: 'why',
            w: 130,
            phone: 104,
            get: (d) => (
              <span style={{ color: d.door === 'open' || d.door === 'unknown' ? undefined : 'var(--critical)' }}>
                {SHORT[d.door]}
              </span>
            ),
          },
        ]}
        first={20}
        empty={null}
      />
      {helpful.length > closed.length && (
        <div className="mt-1 text-center">
          <button
            type="button"
            onClick={() => setEvery(!every)}
            aria-expanded={every}
            className="press inline-flex h-11 items-center gap-1.5 rounded-xl px-4 text-[15px] font-medium text-ink-2 hover:bg-hover"
          >
            {every ? 'Show fewer' : `See all ${helpful.length}`}{' '}
            <Icon name="chevronDown" size={15} className={`transition-transform ${every ? 'rotate-180' : ''}`} />
          </button>
        </div>
      )}
    </section>
  );
  const quote = readChecks.length > 0 && (
    <section
      className="card rise p-4 sm:p-6"
      style={{ '--i': 6 } as React.CSSProperties}
      aria-label="Once inside, can it quote you?"
    >
      <header className="mb-1 flex min-h-9 items-center gap-1">
        <h2 className="card-h">Can it quote you?</h2>
        <InfoTip>Once inside: can an AI read your pages well enough to say something about you.</InfoTip>
        <span className="flex-1" />
        <span className="tnum text-[15px] text-muted">
          {readChecks.filter((c) => c.status === 'pass').length} of {readChecks.length}
        </span>
      </header>
      <Lines
        rows={inside}
        id={(c) => c.id}
        name={(c) => c.title}
        title={(c) => c.title}
        icon={(c) =>
          c.status === 'pass' ? (
            <Icon name="check" size={16} strokeWidth={2.4} className="text-up-good" />
          ) : (
            <SevDot status={c.status} />
          )
        }
        cols={[]}
        wrap
        first={6}
      />
    </section>
  );
  const train = training.length > 0 && (
    <section
      className="card rise p-4 sm:p-6"
      style={{ '--i': 7 } as React.CSSProperties}
      aria-label="Training crawlers"
    >
      <header className="mb-1 flex min-h-9 items-center gap-1">
        <h2 className="card-h">Training: your choice</h2>
        <InfoTip>These only teach AI with your pages. Close the door on them and you stay in answers.</InfoTip>
      </header>
      <Lines
        rows={training}
        id={(d) => d.token}
        icon={(d) => <OrgIcon org={d.company} size={19} />}
        name={(d) => d.token}
        title={(d) => WHY[d.door]}
        cols={[
          {
            key: 'door',
            w: 30,
            get: (d) => (
              <span role="img" aria-label={WHY[d.door]} className="inline-block align-middle text-muted">
                <DoorIcon open={d.door === 'open'} size={19} />
              </span>
            ),
          },
        ]}
        first={6}
      />
    </section>
  );
  if (phone)
    return (
      <Panes
        id="doors"
        panes={[
          { key: 'doors', label: 'Doors', icon: 'key', body: doors },
          quote ? { key: 'quote', label: 'Quote', icon: 'chat', body: quote } : null,
          train ? { key: 'train', label: 'Training', icon: 'learn', body: train } : null,
        ]}
      />
    );
  return (
    <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
      {doors}
      <div className="space-y-4">
        {quote}
        {train}
      </div>
    </div>
  );
}
