import type { CSSProperties } from 'react';
import { useData } from '../api';
import { useApp } from '../context';
import { agoShort, compact, dateTime, money } from '../format';
import { channelHue } from '../hues';
import { Lines } from '../components/Lines';
import { postName, type PostInfo } from '../components/posts';
import { AskAiButton } from '../components/setup';
import { shortName, SourceLogo } from '../components/sources';
import { Cell } from '../components/standing';
import { Empty, Spinner } from '../components/ui';
import { navigate, statsQuery } from '../router';
import { shortKey, useWho } from '../who';

interface Person {
  kind: 'user' | 'buyer';
  id: string;
  label: string;
  /** a signed-in person: who they are, locked with the owner's key */
  box?: string;
  at: number;
  source: string;
  channel: string;
  landing: string;
  session_id: string;
  post: PostInfo | null;
  revenue: number;
}

/** A signed-in person's name, opened here with the owner's key; "User 3F9A2C" until it opens. */
function PersonName({ site, id, box }: { site: string; id: string; box?: string }) {
  const who = useWho(site, id, box);
  return <>{who.state === 'open' ? who.name : `User ${shortKey(id)}`}</>;
}

interface Report {
  locked?: boolean;
  total: number;
  capped: boolean;
  people: Person[];
  platforms: Array<{ source: string; channel: string; people: number; revenue: number }>;
  identified_ever: boolean;
}

/** Every new person, and the platform and post that brought them. */
export default function Onboarded() {
  const { base, route, site } = useApp();
  const report = useData<Report>(`${base}/onboarded?${statsQuery(route)}`, 60_000);
  const d = report.data;
  if (!d)
    return (
      <div className="grid h-60 place-items-center text-muted">
        {report.error ? <p className="text-sm">{report.error}</p> : <Spinner />}
      </div>
    );
  const hasMoney = d.people.some((p) => p.revenue > 0);
  const top = d.platforms.slice(0, 8);
  const most = Math.max(1, ...top.map((p) => p.people));
  return (
    <div className="space-y-4">
      {top.length > 0 && (
        <section className="card rise overflow-hidden">
          <h3 className="flex h-[58px] items-center gap-2 px-4 text-[19px] font-semibold tracking-[-0.015em] sm:px-6">
            New people{' '}
            <span className="tnum font-normal text-muted">{d.capped ? `${compact(d.total)}+` : compact(d.total)}</span>
          </h3>
          <div
            className="platforms platforms-three no-scrollbar"
            style={{ '--cells': Math.max(4, top.length) } as CSSProperties}
          >
            {top.map((p) => (
              <Cell
                key={p.source}
                name={shortName(p.source)}
                icon={<SourceLogo source={p.source} channel={p.channel} size={18} />}
                n={p.people}
                made={p.revenue > 0 ? money(p.revenue, site.currency, { compact: true }) : ''}
                w={(p.people / most) * 100}
                hue={channelHue(p.channel)}
              />
            ))}
          </div>
        </section>
      )}

      {d.people.length ? (
        <section className="card rise p-3" style={{ '--i': 1 } as CSSProperties}>
          <Lines
            rows={d.people}
            id={(p) => `${p.kind}|${p.id}`}
            first={12}
            icon={(p) => <SourceLogo source={p.source} channel={p.channel} size={18} />}
            name={(p) => (p.kind === 'user' ? <PersonName site={site.id} id={p.id} box={p.box} /> : p.label)}
            note={(p) =>
              p.post ? (
                postName(p.post)
              ) : p.landing && p.landing !== '/' ? (
                <span className="font-mono">{p.landing}</span>
              ) : (
                p.source
              )
            }
            title={(p) =>
              `${dateTime(p.at)}, from ${p.post ? `${postName(p.post)} on ${p.source}` : p.source}${p.landing ? ` to ${p.landing}` : ''}`
            }
            onOpen={(p) => p.session_id && navigate({ view: 'visitors', params: { session: p.session_id } })}
            cols={[
              ...(hasMoney
                ? [
                    {
                      key: 'm',
                      w: 74,
                      phone: 56,
                      strong: true,
                      get: (p: Person) => (p.revenue ? money(p.revenue, site.currency) : ''),
                    },
                  ]
                : []),
              { key: 'at', w: 44, phone: 34, get: (p) => <span className="text-muted">{agoShort(p.at)}</span> },
            ]}
          />
        </section>
      ) : d.identified_ever ? (
        <section className="card rise p-4">
          <h3 className="text-[16px] font-semibold">Nobody new in these dates</h3>
        </section>
      ) : (
        <section className="card rise">
          <Empty
            icon="user"
            title="See each new signup"
            action={
              <AskAiButton
                request={`On my website ${site.domain}, tell RankTape who signs up. Right after someone signs up or logs in, call this, using the names our code already has for their id, email and name: ranktape.identify(user.id, { email: user.email, name: user.name })`}
              />
            }
          >
            Each new person shows up here with the post that brought them.
          </Empty>
        </section>
      )}
    </div>
  );
}
