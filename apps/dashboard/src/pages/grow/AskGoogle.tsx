import { attempt, send } from '../../api';
import { useApp } from '../../context';
import { Icon } from '../../components/icons';
import { Lines } from '../../components/Lines';
import { InfoTip } from '../../components/ui';
import { askedLine, cameOf, tileOf, tookShort, type AskData } from './askSay';
import type { MapData } from './PageMap';

const Tile = ({ stop }: { stop: number | 'held' }) => <span className="map-tile is-key" data-stop={stop} />;

/**
 * The pages worth a "Request indexing" today (server: getfound/asks.ts). Only a person can press that button,
 * on Google's own page; each row opens it on the right one. Below, what came of the ones asked for before.
 */
export function AskGoogle({ d, onAsked }: { d: AskData; onAsked: (m: MapData) => void }) {
  const { base, canEdit, isDemo } = useApp();
  const can = canEdit && !isDemo;
  const now = Date.now();
  // Google opens in a tab of its own. That the page was asked for is written down as they go.
  const pressed = (path: string) =>
    void attempt(async () => onAsked(await send<MapData>('POST', `${base}/found/asked`, { path })));
  return (
    <section className="card rise min-w-0 p-4 sm:p-6" data-ask-google aria-label="Ask Google">
      {d.now.length > 0 && (
        <>
          <header className="flex min-h-9 items-center gap-1">
            <h2 className="card-h">Ask Google today</h2>
            <InfoTip>
              A person has to press this one. Ask opens the page on Google: press Request indexing there, and it comes
              to look.
            </InfoTip>
          </header>
          <p className="mb-1.5 text-[15px] text-muted">On Google, press Request indexing.</p>
          <Lines
            rows={d.now}
            id={(p) => p.path}
            icon={(p) => <Tile stop={tileOf(p.stage)} />}
            name={(p) => p.path}
            first={4}
            cols={[
              {
                key: 'n',
                w: 64,
                phone: 0,
                get: (p) => (p.people > 0 ? p.people.toLocaleString('en-US') : ''),
                title: (p) =>
                  p.people
                    ? `${p.people.toLocaleString('en-US')} ${p.people === 1 ? 'person' : 'people'} came to it`
                    : undefined,
              },
            ]}
            side={(p) =>
              can && (
                <a
                  href={p.href}
                  target="_blank"
                  rel="noreferrer"
                  onClick={() => pressed(p.path)}
                  className="press inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-hover px-3.5 text-[15px] font-medium hover:bg-hover-strong"
                >
                  Ask <Icon name="external" size={14} />
                </a>
              )
            }
          />
        </>
      )}
      {d.asked.length > 0 && (
        <>
          <h2 className={`card-h flex min-h-9 items-center ${d.now.length ? 'mt-3' : ''}`}>{askedLine(d.asked)}</h2>
          <Lines
            rows={d.asked}
            id={(a) => a.path}
            icon={(a) => <Tile stop={tileOf(a.stage)} />}
            name={(a) => a.path}
            title={(a) => cameOf(a, now)}
            first={4}
            cols={[
              {
                key: 'came',
                w: 52,
                get: (a) =>
                  a.came === null ? (
                    a.stage === 'kept' ? (
                      <Icon name="check" size={17} className="text-up-good" />
                    ) : (
                      '–'
                    )
                  ) : (
                    tookShort(a.came)
                  ),
                title: (a) => cameOf(a, now),
              },
            ]}
          />
        </>
      )}
    </section>
  );
}
