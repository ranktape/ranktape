import { useEffect, useRef, useState } from 'react';
import { OLD_TOOLS, oldTool, sumOld, type OldDay, type OldTool } from '@ranktape/shared/src/old/days';
import { ApiError, send, toast } from '../api';
import { useApp } from '../context';
import { shortDate } from '../format';
import { chooseOld, noon, soft, whereTheyShow } from '../old';
import { navigate } from '../router';
import { Mark } from './brand';
import { Icon } from './icons';
import { BrandIcon } from './logos';
import { monotonePath } from './spark';
import { Drawer, Spinner } from './ui';

type Read = { tool: OldTool; days: OldDay[] };

const SURE =
  'press inline-flex h-12 items-center justify-center rounded-xl bg-s1 px-6 text-[17px] font-semibold text-on-s1 disabled:opacity-40';
const QUIET =
  'press inline-flex h-12 items-center rounded-xl px-4 text-[16px] font-medium text-muted hover:bg-hover hover:text-ink';

/**
 * Bring your old numbers: drop the file another tool gave you, see its days drawn, press once, and they stand
 * on the chart. The file is read here, on the owner's computer (packages/shared/src/old/read.ts), and only
 * the days are sent.
 */
export default function BringOld({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { base, site } = useApp();
  const [whose, setWhose] = useState<OldTool | null>(null);
  const [share, setShare] = useState<number | null>(null);
  const [read, setRead] = useState<Read | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  /** the read on screen: one that was left behind (closed, or another file) says nothing any more */
  const turn = useRef(0);
  useEffect(() => {
    if (open) return;
    turn.current++;
    setWhose(null);
    setShare(null);
    setRead(null);
    setWrong(null);
    setOver(false);
  }, [open]);

  const take = async (files: File[]) => {
    if (!files.length) return;
    const mine = ++turn.current;
    setWrong(null);
    setRead(null);
    setShare(0);
    try {
      const { readOldFiles } = await import('@ranktape/shared/src/old/read');
      const r = await readOldFiles(
        files.map((f) => ({ name: f.name, data: f })),
        site.timezone,
        (s) => mine === turn.current && setShare(s),
      );
      if (mine !== turn.current) return;
      setWhose(r.tool);
      setRead(r);
    } catch (e) {
      if (mine !== turn.current) return;
      const { tool } = e as { tool?: OldTool };
      if (tool) setWhose(tool);
      setWrong((e as Error).message);
    }
    setShare(null);
  };

  const keep = async () => {
    if (!read) return;
    setSaving(true);
    try {
      const kept = await send<{ from: string; to: string }>('PUT', `${base}/old/${read.tool}`, { days: read.days });
      chooseOld(site.id, read.tool);
      onClose();
      navigate({ view: 'overview', filters: {}, params: {}, ...whereTheyShow(kept.from, kept.to, site.timezone) });
      toast(`${oldTool(read.tool)!.name} is on your chart.`);
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    }
    setSaving(false);
  };

  const steps = whose && !read ? oldTool(whose)! : null;
  return (
    <Drawer open={open} onClose={onClose} title="Bring your old numbers">
      <input
        ref={input}
        type="file"
        multiple
        accept=".zip,.csv,.tsv,.txt,.gz"
        className="hidden"
        aria-label="The file from your old tool"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          void take(files);
        }}
      />
      {read ? (
        <Found read={read} busy={saving} onKeep={() => void keep()} onOther={() => input.current?.click()} />
      ) : (
        <>
          <button
            type="button"
            disabled={share !== null}
            onClick={() => input.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              if (share === null) void take([...e.dataTransfer.files]);
            }}
            className={`press relative grid min-h-[210px] w-full place-items-center overflow-hidden rounded-2xl bg-surface p-6 text-center outline-dashed outline-[1.5px] -outline-offset-8 transition-[outline-color,background-color] duration-150 ${over ? 'bg-hover outline-[var(--ink)]' : 'outline-[var(--border-strong)] hover:outline-[var(--faint)]'}`}
          >
            <span className="grid justify-items-center gap-1.5">
              {share !== null ? (
                <>
                  <Spinner />
                  <span className="mt-1 text-[18px] font-semibold">Reading your days</span>
                </>
              ) : (
                <>
                  <Icon name="download" size={26} className="text-muted" />
                  <span className="mt-1 text-[18px] font-semibold">
                    <span className="max-sm:hidden">Drop the file here, or choose it</span>
                    <span className="sm:hidden">Choose the file</span>
                  </span>
                </>
              )}
              <span className="max-w-[34ch] text-[15px] leading-snug text-muted">
                It is read on this device. Only the total of each day leaves it.
              </span>
            </span>
            {share !== null && (
              <span
                className="absolute inset-x-0 bottom-0 h-[3px] origin-left bg-[var(--ink)] transition-transform duration-200"
                style={{ transform: `scaleX(${Math.max(0.03, share)})` }}
                aria-hidden
              />
            )}
          </button>
          {wrong && (
            <p role="alert" className="step-in mt-3 rounded-xl bg-surface px-4 py-3 text-[16px] leading-snug">
              {wrong}
            </p>
          )}
          <div className="mt-7 text-[16px] font-semibold">Where do I get the file?</div>
          <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4" role="group" aria-label="Your old tool">
            {OLD_TOOLS.map((t) => (
              <button
                key={t.id}
                type="button"
                aria-pressed={whose === t.id}
                onClick={() => setWhose(whose === t.id ? null : t.id)}
                className={`press flex h-12 items-center justify-center gap-2 rounded-xl text-[16px] font-medium ${whose === t.id ? 'bg-surface shadow-[inset_0_0_0_1.5px_var(--ink)]' : 'bg-surface text-ink-2 hover:text-ink'}`}
              >
                <BrandIcon name={t.name} size={18} />
                {t.name}
              </button>
            ))}
          </div>
          {steps && (
            <div key={steps.id} className="step-in mt-3 rounded-2xl bg-surface p-5">
              <ol className="space-y-3">
                {steps.steps.map((s, i) => (
                  <li key={s} className="flex gap-3 text-[16px] leading-snug">
                    <span className="num grid h-6 w-6 shrink-0 place-items-center rounded-full bg-hover text-[15px]">
                      {i + 1}
                    </span>
                    <span className="pt-px">{bold(s)}</span>
                  </li>
                ))}
              </ol>
              <a
                href={steps.help}
                target="_blank"
                rel="noreferrer"
                className="press mt-4 inline-flex items-center gap-1.5 text-[15px] font-medium text-muted hover:text-ink"
              >
                {steps.name}'s own page <Icon name="external" size={14} />
              </a>
            </div>
          )}
        </>
      )}
    </Drawer>
  );
}

/** The words to press, in the tool's own spelling. */
const bold = (s: string) =>
  s.split('**').map((part, i) =>
    i % 2 ? (
      <b key={i} className="font-semibold">
        {part}
      </b>
    ) : (
      part
    ),
  );

/**
 * What the file holds, before anything is kept: its days as a line that draws itself up to where RankTape
 * takes over.
 */
function Found({
  read,
  busy,
  onKeep,
  onOther,
}: {
  read: Read;
  busy: boolean;
  onKeep: () => void;
  onOther: () => void;
}) {
  const kind = oldTool(read.tool)!;
  const sum = sumOld(read.days)!;
  const [W, H] = [480, 120];
  const points = soft(read.days, 90);
  const max = Math.max(1, ...points);
  const line = monotonePath(
    points.map((v, i) => [(i / Math.max(1, points.length - 1)) * W, H - 4 - (v / max) * (H - 12)]),
  );
  return (
    <div className="step-in rounded-2xl bg-surface p-5 sm:p-6">
      <div className="flex items-center gap-2.5 text-[17px] font-semibold">
        <BrandIcon name={kind.name} size={22} />
        {kind.name}
      </div>
      <div className="num mt-4 text-[44px] leading-none sm:text-[52px]">{sum.visits.toLocaleString('en-US')}</div>
      <div className="mt-2 text-[17px] text-muted">
        visits · {shortDate(noon(sum.from))} to {shortDate(noon(sum.to))}
      </div>
      {points.length > 1 && (
        <div className="relative mt-6 pr-9" aria-hidden>
          <svg
            viewBox={`0 0 ${W} ${H}`}
            preserveAspectRatio="none"
            className="t-reveal block h-[120px] w-full overflow-visible"
          >
            <path
              d={line}
              fill="none"
              stroke="var(--faint)"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          <span
            className="old-here absolute right-0 grid h-9 w-9 place-items-center rounded-full bg-raised shadow-[0_0_0_1px_var(--border)]"
            style={{ top: H - 4 - (points[points.length - 1]! / max) * (H - 12) - 18 }}
          >
            <Mark size={17} />
          </span>
        </div>
      )}
      <p className="mt-6 text-[16px] leading-snug text-muted">
        They stand beside your RankTape numbers and are never added to them.
      </p>
      <div className="mt-5 flex flex-wrap items-center gap-2">
        <button type="button" onClick={onKeep} disabled={busy} className={SURE}>
          {busy ? <Spinner /> : 'Put them on my chart'}
        </button>
        <button type="button" onClick={onOther} disabled={busy} className={QUIET}>
          Another file
        </button>
      </div>
    </div>
  );
}
