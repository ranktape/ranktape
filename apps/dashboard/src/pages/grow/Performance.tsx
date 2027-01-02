import { useState } from 'react';
import { inWords, WAY_NAMES, type Performance } from '@ranktape/engine/performance';
import { send, toast, useData } from '../../api';
import { useApp } from '../../context';
import { DomainSteps, NextMark } from '../../components/DomainSteps';
import { Icon } from '../../components/icons';
import { CountUp } from '../../components/kit';
import { Sign } from '../../components/Sign';
import { Cell } from '../../components/standing';
import { CopyField, IconButton, InfoTip, Modal, Toggle } from '../../components/ui';
import { usePhone } from '../../media';

/**
 * Domain Performance: how many people the domain brings by itself, on a scale where ten points are ten times
 * as many (packages/engine/src/performance.ts). The number with its week, every week as a step up or down,
 * and which way in the people took.
 */

type View = Performance & { badge: { on: boolean; picture: string; page: string } };
const WAYS = Object.keys(WAY_NAMES) as Array<keyof typeof WAY_NAMES>;
const WAY_ICONS: Record<keyof typeof WAY_NAMES, string> = { search: 'search', ai: 'ai', links: 'links', name: 'user' };

/**
 * The number on somebody's own website: off until the owner says so, because it tells everybody how many
 * people come.
 */
function Badge({ v, base, name, onDone }: { v: View; base: string; name: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [on, setOn] = useState(v.badge.on);
  const flip = async (to: boolean) => {
    setBusy(true);
    try {
      await send('PUT', `${base}/widget`, { dp: to });
      setOn(to);
      onDone();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
    setBusy(false);
  };
  const alt = `Domain Performance of ${name}`;
  return (
    <>
      <IconButton icon="share" size={18} label="Show your number" onClick={() => setOpen(true)} />
      <Modal open={open} onClose={() => setOpen(false)} title="Show your number">
        <p className="text-[16px] text-muted">
          For your website or your README. It keeps itself up to date, and tells everybody how many people come.
        </p>
        <div className="mt-5 flex min-h-[32px] items-center justify-between gap-4">
          <Toggle
            checked={on}
            disabled={busy}
            onChange={(to) => void flip(to)}
            label={<span className="text-[17px]">Everybody can see it</span>}
          />
          {on && <img src={`${v.badge.picture}?${v.dp}`} alt={alt} height={24} />}
        </div>
        {on && (
          <div className="mt-5 grid gap-4">
            <CopyField
              label="Website"
              value={`<a href="${v.badge.page}"><img src="${v.badge.picture}" alt="${alt}" height="24"></a>`}
            />
            <CopyField label="README" value={`[![${alt}](${v.badge.picture})](${v.badge.page})`} />
          </div>
        )}
      </Modal>
    </>
  );
}

export function PerformanceCard() {
  const { base, site, isDemo, isAdmin } = useApp();
  const phone = usePhone();
  const q = useData<View>(`${base}/grow/performance`);
  const v = q.data;
  // It says so when it can't be read: a card that is simply gone looks like a website that isn't counted.
  if (!v)
    return q.error ? (
      <section className="card p-5 text-[17px] text-muted sm:p-6">Domain Performance: {q.error}</section>
    ) : (
      <section className="card h-[449px] sm:h-[525px]" aria-busy="true" />
    );
  const { week, grown } = v;
  return (
    <section className="card rise p-4 sm:p-6" aria-label="Domain Performance" data-dp={v.dp}>
      <header className="flex h-9 items-center gap-1">
        <h2 className="card-h">Domain Performance</h2>
        <InfoTip>
          How many people came by themselves in the last 28 days, with ads left out. 10 people are 10, 100 are 20, 1,000
          are 30. Three points more is twice as many people.
        </InfoTip>
        <span className="flex-1" />
        {isAdmin && !isDemo && v.people > 0 && <Badge v={v} base={base} name={site.domain} onDone={q.reload} />}
      </header>
      <div className="stand">
        <span className="stand-now">
          <span className="num">
            <CountUp value={v.dp} format={(x) => x.toFixed(1)} />
          </span>
          {week && (
            <Sign
              now={v.dp}
              before={week.from}
              sure={week.sure}
              points
              than={week.days === 7 ? 'a week ago' : `${week.days} days ago`}
            />
          )}
        </span>
        {v.people > 0 ? (
          <span className="steps-fact" title={inWords(v)}>
            <Icon name="visitors" size={19} className="text-muted" />
            <b className="num">{v.people.toLocaleString('en-US')}</b>
            {grown && (
              <Sign now={v.people} before={grown.before} sure={grown.sure} than={`in the ${grown.days} days before`} />
            )}
          </span>
        ) : (
          <span className="text-[16px] text-muted">{inWords(v)}</span>
        )}
        <span className="stand-end">
          <NextMark v={v} />
        </span>
      </div>
      <DomainSteps v={v} height={phone ? 136 : 224} bare />
      {v.people > 0 && (
        <div className="platforms four mt-3" aria-label="Which way in">
          {WAYS.map((w) => (
            <Cell
              key={w}
              name={phone && w === 'links' ? 'Links' : WAY_NAMES[w]}
              title={WAY_NAMES[w]}
              icon={<Icon name={WAY_ICONS[w]} size={18} />}
              n={v.ways[w]}
              before={grown?.parts.find((p) => p.way === w)?.before ?? null}
              w={(v.ways[w] / Math.max(1, ...WAYS.map((x) => v.ways[x]))) * 100}
            />
          ))}
        </div>
      )}
    </section>
  );
}
