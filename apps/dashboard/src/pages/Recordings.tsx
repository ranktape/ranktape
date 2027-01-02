import { useMemo, useState } from 'react';
import { newCode } from '@ranktape/shared/src/seal';
import { send, toast, useData } from '../api';
import { useApp } from '../context';
import { compact, timeAgo } from '../format';
import { Icon } from '../components/icons';
import { useKeys, Watch, type RecordedVisit } from '../components/recordings';
import { KeyHere, PasskeyKeys } from '../components/passkeys';
import { keepKey, keyFile, keyFromCode, rememberCode } from '../recKey';
import { Button, Confirm, Empty, ErrorNote, InfoTip, Modal, Seg, Spinner, Tip } from '../components/ui';

/** Sealed recordings, in Settings. */

interface RecSettings {
  on: boolean;
  key: string;
  keySince: number;
  rate: number;
  text: 'show' | 'hide';
}
interface RecData {
  settings: RecSettings;
  keepDays: number;
  usage: { used: number; limit: number } | null;
  /** the server's disk is nearly full: new recordings wait, visits are still counted */
  waiting?: boolean;
  visits: RecordedVisit[];
}

/** Shares people read as counts ("1 in 4 visits"), not percentages. */
const RATES: Array<[number, string]> = [
  [0.1, '1 in 10'],
  [0.25, '1 in 4'],
  [0.5, '1 in 2'],
  [1, 'Every visit'],
];
const recordingWhat = (r: number) =>
  r >= 1
    ? 'Recording every visit'
    : `Recording ${RATES.find(([x]) => x === r)?.[1] ?? `${Math.round(r * 100)}% of`} visits`;

function HowItTravels() {
  const node = (icon: string, label: string) => (
    <span className="flex min-w-0 flex-col items-center gap-2 max-sm:w-[86px] max-sm:shrink-0">
      <span className="conn-tile" style={{ width: 64, height: 64 }}>
        <Icon name={icon} size={24} />
      </span>
      <span className="text-balance text-center text-[15px] leading-snug text-ink-2">{label}</span>
    </span>
  );
  const line = (later?: boolean) => (
    <span className="conn mt-[31px] max-sm:!min-w-[12px]" aria-hidden>
      <span className={`conn-carry ${later ? 'is-later' : ''}`}>
        <Icon name="lock" size={12} />
      </span>
    </span>
  );
  return (
    <div
      className="flex items-start gap-3 max-sm:gap-1"
      role="img"
      aria-label="A recording leaves the visitor's browser locked, stays locked on our server, and opens only on your screen."
    >
      {node('user', 'Their browser locks it')}
      {line()}
      {node('globe', 'We keep it locked')}
      {line(true)}
      {node('key', 'Only you open it')}
    </div>
  );
}

/**
 * Making the key: shown once, saved by the owner, then recordings turn on (or, with record off, only the key
 * is kept).
 */
function MakeKey({
  open,
  onClose,
  onDone,
  rate,
  record = true,
}: {
  open: boolean;
  onClose: () => void;
  onDone: () => void;
  rate: number;
  record?: boolean;
}) {
  const { site, base, reloadSites } = useApp();
  const code = useMemo(() => (open ? newCode() : ''), [open]);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const download = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([keyFile(site.domain, code)], { type: 'text/plain' }));
    a.download = `ranktape-recording-key-${site.domain}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
    setSaved(true);
  };
  const turnOn = async () => {
    setBusy(true);
    try {
      const key = (await keyFromCode(code))!;
      await keepKey(site.id, key);
      rememberCode(site.id, code);
      await send('PUT', `${base}/recordings`, record ? { on: true, key: key.publicKey, rate } : { key: key.publicKey });
      reloadSites();
      toast(record ? 'Recordings are on' : 'Your key is ready');
      onDone();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={record ? 'Your recording key' : 'Your key'}
      width={620}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            role="checkbox"
            aria-checked={saved}
            onClick={() => setSaved(!saved)}
            className="chip-switch press"
          >
            <span className="chip-switch-mark" aria-hidden>
              {saved && <Icon name="check" size={13} strokeWidth={2.5} />}
            </span>
            I saved it somewhere safe
          </button>
          <Button
            variant="primary"
            icon={record ? 'play' : 'key'}
            disabled={!saved}
            loading={busy}
            onClick={() => void turnOn()}
          >
            {record ? 'Turn on recordings' : 'Keep my key'}
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        <p className="text-[16px] leading-relaxed text-ink-2">
          Only this key opens your recordings and shows who your signed-in users are. We never see it, so we can’t give
          it back if it’s lost.
        </p>
        <div className="rounded-2xl bg-hover px-5 py-4 font-mono text-[19px] font-semibold leading-[1.7] tracking-[0.04em]">
          {code}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button icon="download" onClick={download}>
            Download it
          </Button>
          <CopyCode code={code} onCopied={() => setSaved(true)} />
        </div>
        <p className="text-[15px] text-muted">On a new computer, paste it once.</p>
      </div>
    </Modal>
  );
}

function CopyText({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      size="sm"
      variant="ghost"
      icon={done ? 'check' : 'copy'}
      onClick={() => void navigator.clipboard.writeText(text).then(() => setDone(true))}
    >
      {done ? 'Copied' : 'Copy'}
    </Button>
  );
}

function CopyCode({ code, onCopied }: { code: string; onCopied: () => void }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      icon={done ? 'check' : 'copy'}
      onClick={() =>
        void navigator.clipboard.writeText(code).then(() => {
          setDone(true);
          onCopied();
        })
      }
    >
      {done ? 'Copied' : 'Copy it'}
    </Button>
  );
}

function Notice({ domain, keepDays, hideText }: { domain: string; keepDays: number; hideText: boolean }) {
  const [show, setShow] = useState(false);
  const text = `We record some visits to ${domain} to see where the site is hard to use. A recording shows the pages and where people clicked${hideText ? '; the words on the page are hidden' : ''}. Anything you type is hidden before it leaves your browser. Recordings are locked in your browser, so only we, the owners of this site, can open them; our analytics provider (RankTape) cannot. They are deleted after ${keepDays} days. Browsers that send Global Privacy Control are never recorded.`;
  return (
    <section className="card p-6">
      <div className="flex items-center gap-2">
        <h2 className="text-[17px] font-semibold tracking-[-0.012em]">For your privacy page</h2>
        <InfoTip>Most privacy laws ask you to say that visits are recorded. These words say it.</InfoTip>
        <span className="flex-1" />
        <CopyText text={text} />
        <button
          type="button"
          onClick={() => setShow(!show)}
          aria-expanded={show}
          aria-label={show ? 'Hide the words' : 'Show the words'}
          className="press grid h-9 w-9 place-items-center rounded-full text-muted hover:bg-hover hover:text-ink"
        >
          <Icon
            name="chevronDown"
            size={17}
            className={`transition-transform duration-200 ${show ? 'rotate-180' : ''}`}
          />
        </button>
      </div>
      {show && <p className="fade-in mt-4 rounded-xl bg-[var(--field)] p-4 text-[16px] leading-relaxed">{text}</p>}
    </section>
  );
}

export default function Recordings() {
  const { base, site, isAdmin, reloadSites } = useApp();
  const d = useData<RecData>(`${base}/recordings`);
  const { keys, reload: reloadKeys } = useKeys(site.id);
  const [making, setMaking] = useState(false);
  const [keyOnly, setKeyOnly] = useState(false);
  const [newKey, setNewKey] = useState(false);
  const [watching, setWatching] = useState<string | null>(null);
  const [busy, setBusy] = useState('');

  if (d.error) return <ErrorNote error={d.error} onRetry={d.reload} />;
  if (!d.data || !keys)
    return (
      <div className="grid h-60 place-items-center text-ink-2">
        <Spinner />
      </div>
    );
  const { settings: s, usage, visits, keepDays } = d.data;
  const hasKey = keys.some((k) => k.publicKey === s.key);

  const save = async (patch: Partial<RecSettings>, what: string) => {
    setBusy(what);
    try {
      await send('PUT', `${base}/recordings`, patch);
      reloadSites();
      d.reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy('');
    }
  };

  const facts = (
    <ul className="flex flex-wrap gap-2" aria-label="Always hidden">
      {[
        ['eye', 'Typing hidden', 'What people type is always hidden, in every field.'],
        ['user', 'Opt-outs never recorded', 'Visitors who ask not to be tracked are never recorded.'],
        ['history', `Gone after ${keepDays} days`, `Kept ${keepDays} days, then deleted for good.`],
      ].map(([icon, label, tip], i) => (
        <li key={icon}>
          <Tip
            tip={tip!}
            end={i === 2}
            className="h-9 gap-2 rounded-full bg-[var(--sunken)] px-3.5 text-[15px] font-medium text-ink-2"
          >
            <Icon name={icon!} size={15} />
            {label}
          </Tip>
        </li>
      ))}
    </ul>
  );

  if (!s.on)
    return (
      <div className="space-y-3">
        <section className="card space-y-7 p-6 sm:p-8">
          <div>
            <h2 className="text-[26px] font-semibold tracking-[-0.02em]">Watch real visits</h2>
            <p className="mt-2 max-w-[52ch] text-[17px] leading-relaxed text-ink-2">
              Each visit, like a video. Locked in the visitor’s browser, so only you can open it.
            </p>
          </div>
          <HowItTravels />
          {facts}
          {isAdmin ? (
            <div className="flex flex-wrap gap-2">
              {s.key ? (
                <Button
                  variant="primary"
                  icon="play"
                  loading={busy === 'on'}
                  onClick={() => void save({ on: true }, 'on')}
                >
                  Turn recordings back on
                </Button>
              ) : (
                <>
                  <Button variant="primary" icon="key" onClick={() => setMaking(true)}>
                    Make my key and turn on
                  </Button>
                  <Button icon="user" onClick={() => setKeyOnly(true)}>
                    Only make my key
                  </Button>
                </>
              )}
            </div>
          ) : (
            <p className="text-[16px] text-muted">An admin of this workspace can turn recordings on.</p>
          )}
          {s.key && !hasKey && (
            <div className="space-y-2 border-t border-line pt-5">
              <p className="text-[16px] text-ink-2">
                Your key isn’t on this device yet. Paste it once to see who your signed-in users are here.
              </p>
              <KeyHere onAdded={reloadKeys} expect={s.key} />
            </div>
          )}
        </section>
        <MakeKey
          open={making}
          onClose={() => setMaking(false)}
          onDone={() => (setMaking(false), reloadKeys(), d.reload())}
          rate={s.rate}
        />
        <MakeKey
          open={keyOnly}
          onClose={() => setKeyOnly(false)}
          onDone={() => (setKeyOnly(false), reloadKeys(), d.reload())}
          rate={s.rate}
          record={false}
        />
      </div>
    );

  return (
    <div className="space-y-3">
      <section className="card space-y-5 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-[22px] font-semibold tracking-[-0.02em]">{recordingWhat(s.rate)}</h2>
          <Tip
            end
            tip="Locked with your key. Only you can open them, not even we can."
            className="gap-1.5 text-[15px] text-ink-2"
          >
            <Icon name="lock" size={15} />
            Locked
          </Tip>
        </div>
        {usage && (
          <div className="flex items-center gap-3">
            <div
              className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--sunken)]"
              role="img"
              aria-label={`${compact(usage.used)} of ${compact(usage.limit)} recordings used this month`}
            >
              <div
                className="h-full rounded-full bg-[var(--d1)] transition-[width] duration-500"
                style={{
                  width: `${Math.min(100, (usage.used / Math.max(usage.limit, 1)) * 100)}%`,
                  minWidth: usage.used ? 6 : 0,
                }}
              />
            </div>
            <span className="tnum shrink-0 text-[15px] text-muted" aria-hidden>
              {compact(usage.used)} / {compact(usage.limit)} this month
            </span>
          </div>
        )}
        {d.data?.waiting && (
          <p className="text-[15px] text-ink-2">
            New recordings are waiting: our disk is nearly full. Your visits are still counted.
          </p>
        )}
        {isAdmin && (
          <Seg role="radiogroup" aria-label="How many visits to record">
            {RATES.map(([r, label]) => (
              <button
                key={r}
                type="button"
                role="radio"
                aria-checked={s.rate === r}
                aria-selected={s.rate === r}
                disabled={busy === 'rate'}
                onClick={() => void save({ rate: r }, 'rate')}
              >
                {label}
              </button>
            ))}
          </Seg>
        )}
        <div className="border-t border-[var(--border)] pt-4">
          {hasKey ? (
            <>
              <p className="flex items-center gap-2 text-[16px] text-ink-2">
                <Icon name="check" size={17} className="text-[var(--d1)]" /> This browser can open your recordings.
              </p>
              <PasskeyKeys />
            </>
          ) : (
            <div className="space-y-2.5">
              <p className="flex items-center gap-2 text-[16px] text-ink-2">
                <Icon name="key" size={16} /> Paste your key to watch here.
              </p>
              <KeyHere onAdded={reloadKeys} expect={s.key} />
            </div>
          )}
        </div>
      </section>

      <section className="card p-6">
        <h2 className="mb-3 text-[17px] font-semibold tracking-[-0.012em]">Latest recordings</h2>
        {visits.length ? (
          <ul className="-mx-2">
            {visits.slice(0, 12).map((v, i) => (
              <li key={v.session_id} className="step-in" style={{ animationDelay: `${Math.min(i, 8) * 40}ms` }}>
                <button
                  type="button"
                  onClick={() => setWatching(v.session_id)}
                  className="rec-row press flex w-full items-center gap-3 rounded-2xl px-2 py-2.5 text-left hover:bg-hover"
                >
                  <span className="rec-row-play grid h-9 w-9 shrink-0 place-items-center rounded-full bg-hover text-ink">
                    <Icon name="play" size={14} />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[16px]">{v.path}</span>
                  <span className="tnum shrink-0 text-[15px] text-muted">
                    {v.parts === 1 ? '1 page' : `${v.parts} pages`} · {timeAgo(v.started)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <Empty icon="play" title="No recordings yet">
            New visits show here a few seconds after the page settles.
          </Empty>
        )}
      </section>

      <section className="card space-y-4 p-6">
        <div className="flex items-center gap-0.5">
          <h2 className="text-[17px] font-semibold tracking-[-0.012em]">Always hidden</h2>
          <InfoTip>
            To hide one part of a page, add <code className="font-mono">data-ranktape-mask</code> to it. To leave it out
            as a grey box, add <code className="font-mono">data-ranktape-block</code>.
          </InfoTip>
        </div>
        {facts}
        {isAdmin && (
          <button
            type="button"
            role="switch"
            aria-checked={s.text === 'hide'}
            disabled={busy === 'text'}
            onClick={() => void save({ text: s.text === 'hide' ? 'show' : 'hide' }, 'text')}
            className="chip-switch press disabled:opacity-60"
          >
            <span className="chip-switch-mark" aria-hidden>
              <Icon name={s.text === 'hide' ? 'check' : 'plus'} size={13} strokeWidth={2.5} />
            </span>
            Hide every word on the page too
          </button>
        )}
      </section>

      <Notice domain={site.domain} keepDays={keepDays} hideText={s.text === 'hide'} />

      {isAdmin && (
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <Button variant="ghost" icon="key" onClick={() => setNewKey(true)}>
            Make a new key
          </Button>
          <Button variant="ghost" icon="pause" loading={busy === 'off'} onClick={() => void save({ on: false }, 'off')}>
            Turn off recordings
          </Button>
        </div>
      )}

      <Modal open={Boolean(watching)} onClose={() => setWatching(null)} title="Watch this visit" width={1040}>
        {watching && <Watch session={watching} />}
      </Modal>
      <Confirm
        open={newKey}
        onClose={() => setNewKey(false)}
        title="Make a new key?"
        confirmLabel="Make a new key"
        onConfirm={() => (setNewKey(false), setMaking(true))}
      >
        New recordings will be locked with the new key. Recordings made until now still open with your current key, so
        keep it too.
      </Confirm>
      <MakeKey
        open={making}
        onClose={() => setMaking(false)}
        onDone={() => (setMaking(false), reloadKeys(), d.reload())}
        rate={s.rate}
      />
    </div>
  );
}
