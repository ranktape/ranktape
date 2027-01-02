import { useState } from 'react';
import { attempt, send, useData } from '../api';
import { useApp } from '../context';
import { timeAgo } from '../format';
import { Mark } from './brand';
import { Icon } from './icons';
import { SiteIcon } from './logos';
import { Button, CopyField, InfoTip, Input, Modal, Seg } from './ui';

type Coming =
  | { state: 'none' }
  | { state: 'coming'; rows: number; of: number; again: boolean }
  | { state: 'stopped'; why: string }
  | { state: 'here'; from: string; at: number; events: number; here: Record<string, number> };

const n = (x: number) => x.toLocaleString('en-US');

/**
 * Two homes and the website's numbers on their way between them. The line behind them is how far they have
 * come.
 */
function Road({ domain, back, far, moving }: { domain: string; back: boolean; far: number; moving: boolean }) {
  return (
    <div className="along" data-back={back} data-moving={moving} aria-hidden="true">
      <span className="along-home">{back ? <Mark size={26} /> : <SiteIcon domain={domain} size={28} />}</span>
      <span className="along-way">
        <i style={{ transform: `scaleX(${far})` }} />
        {[0, 1, 2, 3, 4].map((i) => (
          <b key={i} style={{ animationDelay: `${i * -0.52}s` }} />
        ))}
      </span>
      <span className="along-home">{back ? <SiteIcon domain={domain} size={28} /> : <Mark size={26} />}</span>
    </div>
  );
}

/**
 * A website goes to another RankTape with everything it has, or comes from one (apps/server/src/move). The
 * owner's own press.
 */
export default function Along({ onClose }: { onClose: () => void }) {
  const { site, base, reloadSites } = useApp();
  const [way, setWay] = useState<'take' | 'bring'>('take');
  const [made, setMade] = useState<{ link: string; until: number } | null>(null);
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [going, setGoing] = useState(false);
  const s = useData<Coming>(`${base}/along`, going ? 1_000 : undefined);
  const now = s.data;
  const coming = now?.state === 'coming' || (going && now?.state === 'none');
  if (going && now && (now.state === 'here' || now.state === 'stopped')) {
    setGoing(false);
    if (now.state === 'here') reloadSites();
  }
  if (now?.state === 'coming' && !going) setGoing(true);

  const press = async (work: () => Promise<unknown>) => {
    setBusy(true);
    await attempt(work);
    setBusy(false);
  };
  const back = way === 'bring' || coming;
  const far =
    now?.state === 'here' && back ? 1 : now?.state === 'coming' && now.of ? Math.min(1, now.rows / now.of) : 0;

  return (
    <Modal open onClose={onClose} title={`Move ${site.domain}`} width={480}>
      <div className="space-y-5">
        <Seg role="tablist" aria-label="Which way">
          {(
            [
              ['take', 'Take it along'],
              ['bring', 'Bring it here'],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={back === (k === 'bring')}
              disabled={coming}
              onClick={() => setWay(k)}
            >
              {label}
            </button>
          ))}
        </Seg>
        <Road domain={site.domain} back={back} far={far} moving={coming || (!back && Boolean(made))} />
        {!back &&
          (made ? (
            <div className="space-y-2">
              <CopyField value={made.link} label="Paste it in the other RankTape" />
              <p className="flex items-center text-[15px] text-muted">
                Works for a day. Keep it to yourself.
                <InfoTip>
                  Whoever has this link can read everything this website has. Nothing is taken away here.
                </InfoTip>
              </p>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-3">
              <span className="flex items-center text-[16px]">
                Everything goes
                <InfoTip>
                  Visits, sales, customers, links, goals, notes and recordings. Connections, alerts and keys belong to
                  this RankTape: set them up again over there.
                </InfoTip>
              </span>
              <Button
                variant="primary"
                loading={busy}
                onClick={() =>
                  void press(async () =>
                    setMade(await send<{ link: string; until: number }>('POST', `${base}/along/link`)),
                  )
                }
              >
                Make the link
              </Button>
            </div>
          ))}
        {back && coming && (
          <p className="tnum text-[16px]" role="status">
            {now?.state === 'coming' && now.of ? `${n(now.rows)} of ${n(now.of)}` : 'Starting…'}
            <span className="text-muted"> · you can close this</span>
          </p>
        )}
        {back && !coming && now?.state === 'here' && (
          <p className="flex items-center gap-2 text-[16px]">
            <Icon name="check" size={18} className="text-up" />
            <span className="tnum">
              {n(now.events)} events from {now.from}, {timeAgo(now.at)}
            </span>
            {(now.here.events ?? 0) > 0 && (
              <InfoTip>
                {n(now.here.events!)} of them are from hours this RankTape had counted by itself. Those stay as they
                were, so nobody counts twice.
              </InfoTip>
            )}
          </p>
        )}
        {back && !coming && now && now.state !== 'here' && (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              void press(async () => {
                await send('POST', `${base}/along`, { link });
                setGoing(true);
                s.reload();
              });
            }}
          >
            <div className="flex gap-2">
              <Input
                aria-label="The link from the other RankTape"
                placeholder="https://…/api/move/…"
                value={link}
                onChange={(e) => setLink(e.target.value)}
                className="font-mono !text-[16px]"
              />
              <Button type="submit" variant="primary" disabled={!link.trim()} loading={busy}>
                Bring it
              </Button>
            </div>
            <p className={`flex items-center text-[15px] ${now.state === 'stopped' ? 'text-down-bad' : 'text-muted'}`}>
              {now.state === 'stopped' ? now.why : 'Made in the other one, in this same place.'}
              {now.state === 'none' && (
                <InfoTip>
                  In the other RankTape: Settings, Website, Move, Take it along. Hours both counted are never counted
                  twice.
                </InfoTip>
              )}
            </p>
          </form>
        )}
      </div>
    </Modal>
  );
}
