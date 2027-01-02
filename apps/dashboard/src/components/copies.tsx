import { useState, type CSSProperties, type ReactNode } from 'react';
import { send } from '../api';
import { jobForSpare, spareSays, type OtherAddress } from '../addresses';
import { useApp } from '../context';
import { compact, plural, timeAgo } from '../format';
import { useInOrderReady } from '../inOrder';
import { AskMine, Moved, useAddresses } from './Addresses';
import { Icon } from './icons';
import { SiteIcon } from './logos';
import { AskAiButton } from './setup';

function Row({
  a,
  sub,
  end,
  act,
}: {
  a: OtherAddress;
  sub: ReactNode;
  end?: ReactNode;
  act?: { label: string; go: () => void };
}) {
  return (
    <li className="group flex flex-wrap items-center gap-x-2.5 gap-y-2 rounded-lg px-1 py-2 text-[16px]">
      <SiteIcon domain={a.host} size={18} />
      <span className="min-w-0 flex-1 basis-56">
        <a
          href={a.page || `https://${a.host}/`}
          target="_blank"
          rel="noreferrer noopener nofollow"
          className="block truncate font-medium hover:underline"
        >
          {a.host}
        </a>
        <span className="block text-[15px] text-muted [overflow-wrap:anywhere]">{sub}</span>
      </span>
      {end}
      {act && (
        <button
          type="button"
          onClick={act.go}
          className="press shrink-0 rounded-full px-2 py-0.5 text-[15px] text-muted hover:bg-hover hover:text-ink sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100"
        >
          {act.label}
        </button>
      )}
    </li>
  );
}

const Group = ({ title, note, children }: { title: string; note?: string; children: ReactNode }) => (
  <section className="card rise p-3" style={{ '--i': 4 } as CSSProperties}>
    <h3 className="mb-1 flex flex-wrap items-baseline justify-between gap-2 px-1 card-h">
      {title}
      {note && <span className="text-[15px] font-normal text-muted">{note}</span>}
    </h3>
    {children}
  </section>
);

/**
 * The site's other addresses: its new domain, the free address its host gave it, and copies somebody made.
 * Most sites never see this card.
 */
export function CopiesCard() {
  const { base, site, canEdit } = useApp();
  const { data: d, error, reload } = useAddresses();
  useInOrderReady(Boolean(d || error));
  const [showMine, setShowMine] = useState(false);
  if (!d) return null;
  const mark = async (host: string, mine: boolean) => {
    await send('POST', `${base}/copies/mine`, { host, mine });
    reload();
  };
  const admin = site.role === 'owner' || site.role === 'admin';
  // Nobody but an admin can move the site, and a domain that only forwards to a free address is not a new
  // home.
  const homes = d.moved.filter((m) => m.main && admin);
  const counted = d.moved.filter((m) => !homes.includes(m));
  return (
    <>
      {canEdit && d.maybe.map((a) => <AskMine key={a.host} a={a} onDone={reload} />)}
      {homes.map((a) => (
        <Moved key={a.host} a={a} />
      ))}
      {(d.spare.length > 0 || counted.length > 0) && (
        <Group title="Your other addresses">
          <ul className="divide-y divide-[var(--border)]">
            {counted.map((a) => (
              <Row
                key={a.host}
                a={a}
                sub={`${site.domain} leads here, so its visits are in your numbers`}
                end={<Icon name="check" size={18} className="shrink-0 text-up-good" />}
              />
            ))}
            {d.spare.map((a) => {
              const s = spareSays(site.domain, a);
              return (
                <Row
                  key={a.host}
                  a={a}
                  sub={s.says || 'The free address your host gave you'}
                  end={
                    s.ok
                      ? s.says && <Icon name="check" size={18} className="shrink-0 text-up-good" />
                      : canEdit && <AskAiButton quiet request={jobForSpare(site.domain, a.host)} />
                  }
                  act={canEdit ? { label: 'Not mine', go: () => void mark(a.host, false) } : undefined}
                />
              );
            })}
          </ul>
        </Group>
      )}
      {(d.copies.length > 0 || d.mine.length > 0) && (
        <Group
          title="Copies of your site"
          note={d.copies.length ? 'Carry your tag · never in your numbers' : undefined}
        >
          {d.copies.length > 0 ? (
            <ul className="divide-y divide-[var(--border)]">
              {d.copies.map((c) => (
                <Row
                  key={c.host}
                  a={c}
                  sub={`First seen ${timeAgo(c.first_seen)} · last ${timeAgo(c.last_seen)}`}
                  end={
                    <b className="tnum shrink-0 font-medium" title="Pages opened on the copy">
                      {compact(c.hits)}
                    </b>
                  }
                  act={canEdit ? { label: "That's mine", go: () => void mark(c.host, true) } : undefined}
                />
              ))}
            </ul>
          ) : (
            <p className="px-1 py-2 text-[15px] text-muted">
              No copies of your site. We check every address that runs your tag.
            </p>
          )}
          <div className="flex flex-wrap gap-x-3 px-1 pt-1.5 text-[15px] text-muted">
            {d.unproven > 0 && (
              <span>
                {plural(d.unproven, 'more address', 'more addresses')} ran your tag, but we couldn't open the page to
                prove it.
              </span>
            )}
            {d.mine.length > 0 && (
              <button
                type="button"
                onClick={() => setShowMine(!showMine)}
                className="press hover:text-ink hover:underline"
              >
                {showMine ? 'Hide yours' : plural(d.mine.length, 'address', 'addresses') + ' of yours'}
              </button>
            )}
          </div>
          {showMine && (
            <ul className="mt-1 divide-y divide-[var(--border)] opacity-70">
              {d.mine.map((c) => (
                <Row
                  key={c.host}
                  a={c}
                  sub="Yours, by your word"
                  act={canEdit ? { label: 'Not mine', go: () => void mark(c.host, false) } : undefined}
                />
              ))}
            </ul>
          )}
        </Group>
      )}
    </>
  );
}
