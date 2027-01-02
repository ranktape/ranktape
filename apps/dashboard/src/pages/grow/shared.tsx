import { useEffect, useState, type ReactNode } from 'react';
import { useApp } from '../../context';
import { CountUp, RingArc, toneOf } from '../../components/kit';
import { Icon } from '../../components/icons';
import { useCopy } from '../../components/ui';
import { useAgent } from '../../components/agent';

/** A score as a ring, its colour saying good, fair or not yet. The eye reads it before the words. */
export function Dial({
  value,
  size = 64,
  stroke = 5,
  label,
  big,
}: {
  value: number | null;
  size?: number;
  stroke?: number;
  label?: ReactNode;
  big?: boolean;
}) {
  return (
    <div
      className="relative shrink-0"
      style={{ width: size, height: size }}
      role="img"
      aria-label={value === null ? 'Not measured' : `${value} out of 100`}
    >
      <RingArc
        value={value}
        size={size}
        stroke={stroke}
        track="var(--s1-bar)"
        ink={value === null ? 'var(--s1-bar)' : toneOf(value).ink}
      />
      <div className="absolute inset-0 grid place-items-center">
        <span className={`num ${big ? '' : 'font-semibold'}`} style={{ fontSize: big ? size * 0.36 : size * 0.3 }}>
          {value === null ? '–' : <CountUp value={Math.round(value)} format={(n) => String(n)} />}
        </span>
      </div>
      {label && <div className="absolute inset-x-0 top-full mt-1.5 text-center text-[15px] text-muted">{label}</div>}
    </div>
  );
}

/** The main action of this page: hand a ready prompt to your own AI. */
export function CopyPrompt({
  text,
  label = 'Copy for my AI',
  done = 'Copied. Paste it to your AI.',
  primary,
  id = 'p',
  className = '',
  words = false,
  icon = false,
  onUsed,
}: {
  onUsed?: () => void;
  icon?: boolean;
  text: string;
  label?: string;
  done?: string;
  primary?: boolean;
  id?: string;
  className?: string;
  words?: boolean;
}) {
  const [copied, copy] = useCopy();
  const { name: ai, handOver } = useAgent();
  const name = words ? null : ai;
  const [sent, setSent] = useState(false);
  // With an AI connected, the job goes onto its list (it does it the next time they talk to it) instead of a
  // copy.
  const on = name ? sent : copied === id;
  if (icon) {
    const says = name ? (on ? `On ${name}'s list` : `Ask ${name}: ${label}`) : on ? done : label;
    return (
      <button
        type="button"
        data-guide="to-ai"
        disabled={Boolean(name && sent)}
        aria-label={says}
        title={says}
        onClick={(e) => {
          e.stopPropagation();
          if (name) void handOver(text).then(() => setSent(true));
          else copy(text, id);
          onUsed?.();
        }}
        className={`press grid h-10 w-10 shrink-0 place-items-center rounded-xl hover:bg-hover ${on ? 'text-up-good' : 'text-muted hover:text-ink'} ${className}`}
      >
        <Icon name={on ? 'check' : name ? 'ai' : 'copy'} size={17} />
      </button>
    );
  }
  return (
    <button
      type="button"
      data-guide="to-ai"
      disabled={Boolean(name && sent)}
      title={name ? `${name} does it the next time you talk to it` : undefined}
      onClick={() => {
        if (name) void handOver(text).then(() => setSent(true));
        else copy(text, id);
        onUsed?.();
      }}
      className={`press inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-xl px-4 text-[16px] font-medium ${primary ? 'btn-ink' : 'bg-hover'} ${className}`}
    >
      <Icon name={on ? 'check' : name ? 'ai' : 'copy'} size={15} />
      {name ? (on ? `On ${name}'s list` : `Ask ${name}`) : on ? done : label}
    </button>
  );
}

export const fixPrompt = (
  domain: string,
  cli: string,
  f: { what: string; how: string; code?: { text: string; file?: string } },
): string =>
  [
    `Fix this on ${domain}: ${f.what}.`,
    f.how,
    f.code ? `Start from this${f.code.file ? ` (${f.code.file})` : ''}:\n${f.code.text}` : '',
    `Keep my design exactly as it is. Work on a local branch. Don't deploy. When it's done, run \`${cli} test http://localhost:<your port> --site ${domain}\` and show me the score.`,
  ]
    .filter(Boolean)
    .join('\n\n');

export const masterPrompt = (domain: string, track: string, cli: string): string =>
  `Help ${domain} get found on Google and in AI answers, with RankTape. RankTape's command is \`${cli}\`. Run it with \`brain\`: it brings the steps for each job, and checks your work before you call it done (\`brain off\` takes it out). Then follow the ranktape-grow skill from the start, starting every command with that line. Run it with \`connect\` once and wait for me to approve it. Keep my design. Work on a local branch and don't deploy until I say so. Show me this link in your chat so I can follow along: ${track}`;

/** The start of every line an AI can really run. It comes from the server: `ranktape` isn't on npm yet. */
export function useCli(): string {
  return useApp().me?.features?.cli || `npx --yes ${window.location.origin}/cli/ranktape.tgz`;
}

export function trackLink(siteId: string): string {
  return `${window.location.origin}/?site=${encodeURIComponent(siteId)}&view=grow&tab=agent`;
}

/** Colored dot: only ever means something is wrong or could be better. */
export function SevDot({ status }: { status: string }) {
  const color =
    status === 'fail'
      ? 'var(--critical)'
      : status === 'warn'
        ? 'var(--ring-fair)'
        : status === 'pass'
          ? 'var(--good)'
          : 'var(--faint)';
  return (
    <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: color }} aria-label={status} />
  );
}

/** A big number with a quiet word over it: one cell of a Stats row (ui.tsx). */
export function Tally({
  value,
  label,
  onClick,
  active,
  dim,
  icon,
}: {
  value: ReactNode;
  label: ReactNode;
  onClick?: () => void;
  active?: boolean;
  dim?: boolean;
  icon?: ReactNode;
}) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      aria-pressed={onClick ? active : undefined}
      className={`stat flex min-w-0 flex-col items-start gap-1.5 text-left ${onClick ? 'press hover:bg-hover' : ''} ${active ? '!bg-[var(--invert)]' : ''} ${dim ? 'opacity-60' : ''}`}
    >
      <span className="flex w-full items-center justify-between gap-2 text-[15px] text-muted">
        <span className="truncate">{label}</span>
        {icon}
      </span>
      <span className="num text-[30px]">{value}</span>
    </Tag>
  );
}

/** The time since something, updating by itself. */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}
