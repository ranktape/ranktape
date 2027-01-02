import { useEffect, useState, type ReactNode } from 'react';
import { useData, type Timeseries } from '../api';
import { useApp } from '../context';
import { channelLabel, compact, money, shortDate, timeAgo } from '../format';
import { setParam, setParams, statsQuery } from '../router';
import { ChannelIcon, DimIcon } from '../components/logos';
import { PaymentGrid, type SetupStatus } from '../components/setup';
import { Button, Card, Drawer, Empty, Short, Spinner, Stat } from '../components/ui';
import { Gains } from '../components/Gains';
import { Icon } from '../components/icons';
import { HeaderButton, RowBar } from '../components/kit';
import { openPayments } from '../components/open';
import { Panes } from '../components/Panes';
import { PaymentGlance, type Payment } from '../components/visit';
import { Sign } from '../components/Sign';
import { SourceLogo } from '../components/sources';
import { usePhone } from '../media';

interface RevenueReport {
  currency: string;
  new: { n: number; amount: number };
  renewals: { n: number; amount: number };
  refunds: { n: number; amount: number };
  net: number;
  /** the same in the days these are held against; missing when nobody was counting for all of them */
  before?: { net: number; new: number; renewals: number; refunds: number };
  subscriptions30d: { amount: number; customers: number };
  bySource: Array<{ channel: string; source: string; payments: number; amount: number }>;
  byProduct?: Array<{ name: string; payments: number; renewals?: number; refunded?: number; amount: number }>;
  ltvByFirstChannel: Array<{ channel: string; customers: number; revenue: number; avg_ltv: number }>;
  /** which places bring customers who pay again (server: revenue/stay.ts) */
  stay?: { stay_days: number; sources: StaySource[] };
  attribution: { payments: number; matchedPct: number; how: Array<{ attributed: string; n: number }> };
  recent: Array<{
    provider: string;
    kind: string;
    name: string;
    amount: number;
    currency: string;
    amount_site: number;
    at: number;
    channel: string;
    source: string;
    attributed: string;
  }>;
  source: 'client' | 'server';
  /** each payment company set up here, and what has really arrived from it */
  connected: Array<{
    provider: string;
    name?: string;
    status: string;
    last_event_at: number | null;
    receiving?: boolean;
    sales?: number;
    waiting_since?: number | null;
    has_secret?: boolean;
    problem?: string | null;
    tested_at?: number | null;
    ignored?: string | null;
  }>;
}

const MATCH: Record<string, string> = {
  return: 'Back from paying',
  timing: 'Likely, by timing',
  ref: 'Exact visit (checkout ref)',
  customer: 'Returning customer',
  email: 'Matched by email',
  landing: 'Store landing page',
  none: 'Not tied to a visit',
};

export default function Revenue() {
  const { route, isShare } = useApp();
  // Outside the team only the totals open, whatever the address says.
  const tab = isShare ? 'overview' : (route.params.tab as 'overview' | 'payments' | 'connect') || 'overview';
  return (
    <div className="space-y-4">
      {tab === 'overview' && <RevenueOverview />}
      {tab === 'payments' && <Payments />}
      {tab === 'connect' && <Connect />}
    </div>
  );
}

/**
 * No money in these dates. Why matters: a payment company that is sending (and nobody bought), one that has
 * never sent anything since it was set up, one that is failing, or none set up at all. Each says only what we
 * really know.
 */
function NoMoney({ connected }: { connected: RevenueReport['connected'] }) {
  const name = (c: RevenueReport['connected'][number]) => c.name ?? c.provider;
  const check = (provider: string) => setParams({ tab: 'connect', pay: provider });
  const broken = connected.find((c) => c.status === 'error');
  const receiving = connected
    .filter((c) => c.receiving)
    .sort((a, b) => (b.last_event_at ?? 0) - (a.last_event_at ?? 0))[0];
  const silent = connected.find((c) => c.has_secret && !c.receiving && c.status !== 'error');
  const fix = (provider: string, label: string) => (
    <Button variant="primary" onClick={() => check(provider)}>
      {label}
    </Button>
  );
  return (
    <Card>
      {broken ? (
        <Empty icon="revenue" title={`${name(broken)} isn't working`} action={fix(broken.provider, 'Fix it')}>
          {broken.problem ?? "Its last event couldn't be read, so sales from it aren't counted until this is fixed."}
        </Empty>
      ) : receiving ? (
        <Empty icon="revenue" title="No payments in this period">
          {receiving.sales
            ? `${name(receiving)} is sending: the last payment came ${timeAgo(receiving.last_event_at)}.`
            : receiving.ignored
              ? receiving.ignored
              : receiving.tested_at
                ? `${name(receiving)} is connected (a test arrived ${timeAgo(receiving.tested_at)}). No real sale yet.`
                : `${name(receiving)} reaches RankTape. No sale yet.`}
        </Empty>
      ) : silent ? (
        <Empty
          icon="revenue"
          title={`Nothing from ${name(silent)} yet`}
          action={fix(silent.provider, 'Check the connection')}
        >
          {`Waiting since ${shortDate(silent.waiting_since ?? Date.now())}. No sale and no test has arrived, so there's nothing to count yet.`}
        </Empty>
      ) : (
        <Empty
          icon="revenue"
          title="See what earns you money"
          action={
            <Button variant="primary" onClick={() => setParam('tab', 'connect')}>
              Connect payments
            </Button>
          }
        >
          Which sources bring buyers, with renewals and refunds.
        </Empty>
      )}
    </Card>
  );
}

function RevenueOverview() {
  const { base, qs, site } = useApp();
  const phone = usePhone();
  const [how, setHow] = useState(false);
  const r = useData<RevenueReport>(`${base}/revenue?${qs}`);
  const series = useData<Timeseries>(`${base}/timeseries?${qs}&compare=1`);
  const cur = site.currency;
  const d = r.data;
  if (r.error)
    return (
      <Card>
        <Empty icon="revenue" title="Revenue isn't available">
          {r.error}
        </Empty>
      </Card>
    );
  // Still coming: the shape of the page, quietly breathing, never a blank screen.
  if (!d)
    return (
      <div className="space-y-4" aria-busy="true" aria-label="Loading">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="card h-[92px] animate-pulse" />
          ))}
        </div>
        <div className="card h-[300px] animate-pulse" />
      </div>
    );
  const noMoney = !d.attribution.payments && !d.net;
  const maxSource = Math.max(...d.bySource.map((s) => Math.abs(s.amount)), 1);
  const maxProduct = Math.max(...(d.byProduct ?? []).map((s) => Math.abs(s.amount)), 1);
  const sameName = repeated(d.bySource);

  if (noMoney) return <NoMoney connected={d.connected ?? []} />;

  const short = (v: number) => money(v, cur, { compact: true });
  const was = d.before;
  const sign = (now: number, before: number | undefined, n: number, upIsGood = true) =>
    before !== undefined && <Sign now={now} before={before} sure={n >= 10} format={short} upIsGood={upIsGood} />;
  /** Every payment tied to the visit that brought it, or what to do about the rest. */
  const matched = (
    <ul className="space-y-3 text-[16px]">
      {[...d.attribution.how]
        .sort((a, b) => b.n - a.n)
        .map((h) => (
          <li key={h.attributed}>
            <div className="flex justify-between">
              <span>{MATCH[h.attributed] ?? h.attributed}</span>
              <b className="tnum">{compact(h.n)}</b>
            </div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[var(--s1-bar)]">
              <div
                className={`h-full rounded-full ${h.attributed === 'none' ? 'bg-[var(--prev)]' : 'bg-bar'}`}
                style={{ width: `${(h.n / d.attribution.payments) * 100}%` }}
              />
            </div>
          </li>
        ))}
      {d.attribution.matchedPct < 80 && (
        <li className="pt-1 text-ink-2">
          Ask your AI to link your checkout, so every sale shows the visit it came from.{' '}
          <button
            type="button"
            className="font-medium text-ink hover:underline"
            onClick={() => setParam('tab', 'connect')}
          >
            How
          </button>
        </li>
      )}
    </ul>
  );

  return (
    <div className="space-y-4">
      <Panes
        id="money"
        panes={[
          {
            key: 'money',
            label: 'Money',
            icon: 'money',
            body: (
              <section className="card rise overflow-hidden" aria-label="Money">
                <div className="stats">
                  <Stat
                    label="Net"
                    value={short(d.net)}
                    delta={sign(d.net, was?.net, d.attribution.payments)}
                    hint={`After refunds, in ${cur}. Other currencies are converted with daily rates.`}
                  />
                  <Stat
                    label="New sales"
                    value={short(d.new.amount)}
                    delta={sign(d.new.amount, was?.new, d.new.n)}
                    hint={`${compact(d.new.n)} payments`}
                  />
                  {d.renewals.n > 0 && (
                    <Stat
                      label="Renewals"
                      value={short(d.renewals.amount)}
                      delta={sign(d.renewals.amount, was?.renewals, d.renewals.n)}
                      hint={`${compact(d.renewals.n)} payments`}
                    />
                  )}
                  {d.refunds.n > 0 && (
                    <Stat
                      label="Refunds"
                      value={short(d.refunds.amount)}
                      delta={sign(d.refunds.amount, was?.refunds, d.refunds.n, false)}
                      hint={`${compact(d.refunds.n)} ${d.refunds.n === 1 ? 'refund' : 'refunds'}`}
                    />
                  )}
                  {d.subscriptions30d.customers > 0 && (
                    <Stat
                      label="Subscribers"
                      value={compact(d.subscriptions30d.customers)}
                      hint={`${short(d.subscriptions30d.amount)} collected in the last 30 days (equals MRR for monthly plans)`}
                    />
                  )}
                  <Stat
                    label="Tied to a visit"
                    value={`${d.attribution.matchedPct}%`}
                    onClick={() => setHow(true)}
                    hint={`Of ${compact(d.attribution.payments)} payments, how many we could trace back to the visit, link or campaign that brought them`}
                  />
                </div>
                <div className="px-3 pb-3 pt-4 sm:px-4">
                  {series.data ? (
                    <Gains
                      data={series.data}
                      what="revenue"
                      name="Money a day"
                      height={phone ? 220 : 250}
                      hue="var(--bar-money)"
                      format={short}
                    />
                  ) : (
                    <div className={phone ? 'h-[220px]' : 'h-[250px]'} aria-busy="true" />
                  )}
                </div>
                <Drawer open={how} onClose={() => setHow(false)} title="How payments were matched" width={460}>
                  {matched}
                </Drawer>
              </section>
            ),
          },
          { key: 'paid', label: 'Who paid', icon: 'visitors', body: <WhoPaid paid={d.attribution.payments} /> },
          {
            key: 'from',
            label: 'From where',
            icon: 'links',
            body: (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <Card
                  title="Where it came from"
                  subtitle="The visit that led to each payment. Renewals keep the source of the first sale."
                >
                  {d.bySource.length ? (
                    <Short rows={d.bySource} first={6}>
                      {(rows) => (
                        <ul>
                          {rows.map((s) => (
                            <MoneyRow
                              key={s.channel + s.source}
                              icon={
                                s.source === 'Unattributed' ? (
                                  <span className="text-ink-2">
                                    <ChannelIcon channel="unattributed" size={17} />
                                  </span>
                                ) : (
                                  <DimIcon dim="source" value={s.source} size={17} />
                                )
                              }
                              // "Direct Direct" said nothing twice: the kind shows only where two rows share
                              // a name.
                              name={
                                s.source === 'Unattributed'
                                  ? 'Not tied to a visit'
                                  : sameName.has(s.source)
                                    ? `${s.source} · ${channelLabel(s.channel)}`
                                    : s.source || 'Direct'
                              }
                              n={s.payments}
                              amount={short(s.amount)}
                              w={(Math.abs(s.amount) / maxSource) * 100}
                              onOpen={() => openPayments('source', s.source)}
                            />
                          ))}
                        </ul>
                      )}
                    </Short>
                  ) : (
                    <None />
                  )}
                </Card>
                <Card
                  title="Best customers"
                  subtitle="What each customer paid in all, by how they first found you (all time)"
                >
                  {d.ltvByFirstChannel.length ? (
                    <Short rows={d.ltvByFirstChannel} first={6}>
                      {(rows) => (
                        <ul>
                          {rows.map((l) => (
                            <MoneyRow
                              key={l.channel}
                              icon={
                                <span className="text-ink-2">
                                  <ChannelIcon channel={l.channel} size={17} />
                                </span>
                              }
                              name={l.channel === 'unattributed' ? 'Not tied to a visit' : channelLabel(l.channel)}
                              n={l.customers}
                              amount={`${money(l.avg_ltv, cur, { compact: true })} each`}
                              w={(l.avg_ltv / Math.max(...d.ltvByFirstChannel.map((x) => x.avg_ltv), 1)) * 100}
                            />
                          ))}
                        </ul>
                      )}
                    </Short>
                  ) : (
                    <None />
                  )}
                </Card>
              </div>
            ),
          },
          {
            key: 'what',
            label: 'What sells',
            icon: 'card',
            body: (
              <Card
                title="What sells"
                subtitle="Net revenue per product or plan. Renewals count for the plan renewed; refunds come off the product refunded."
              >
                {d.byProduct?.length ? (
                  <ul>
                    {d.byProduct.map((p) => (
                      <MoneyRow
                        key={p.name}
                        name={p.name}
                        n={p.payments}
                        amount={short(p.amount)}
                        lost={p.refunded ? `−${short(p.refunded)}` : undefined}
                        w={(Math.abs(p.amount) / maxProduct) * 100}
                        hint={[
                          p.renewals ? `${p.renewals} of them renewals` : '',
                          p.refunded ? `${short(p.refunded)} given back` : '',
                        ]
                          .filter(Boolean)
                          .join(', ')}
                      />
                    ))}
                  </ul>
                ) : (
                  <None />
                )}
              </Card>
            ),
          },
          d.stay &&
            d.stay.sources.some((s) => s.judged) && {
              key: 'stays',
              label: 'Who stays',
              icon: 'heart',
              body: <WhoStays stay={d.stay} />,
            },
        ]}
      />
    </div>
  );
}

const None = () => <p className="py-6 text-center text-sm text-muted">No payments in these dates.</p>;

/** A name over its bar, how many payments, and the money. */
function MoneyRow({
  icon,
  name,
  n,
  amount,
  lost,
  w,
  hint,
  onOpen,
}: {
  icon?: ReactNode;
  name: string;
  n: number;
  amount: string;
  lost?: string;
  w: number;
  hint?: string;
  onOpen?: () => void;
}) {
  const Tag = onOpen ? 'button' : 'div';
  return (
    <li>
      <Tag
        type={onOpen ? 'button' : undefined}
        onClick={onOpen}
        title={hint}
        className={`-mx-1.5 flex h-[50px] w-[calc(100%+12px)] items-center gap-3 rounded-[10px] px-1.5 text-left text-[16px] ${onOpen ? 'press hover:bg-hover' : ''}`}
      >
        {icon && <span className="grid w-6 shrink-0 place-items-center">{icon}</span>}
        <span className="min-w-0 flex-1">
          <span className="block truncate leading-[22px]">{name}</span>
          <RowBar w={w} hue="var(--bar-money)" under />
        </span>
        <span className="tnum w-[38px] shrink-0 text-right text-muted">{compact(n)}</span>
        {lost && <span className="tnum shrink-0 text-right text-[15px] text-down-bad">{lost}</span>}
        <b className="tnum min-w-[62px] shrink-0 text-right font-semibold">{amount}</b>
      </Tag>
    </li>
  );
}

/**
 * Names that appear on more than one row ("Google" from search and from ads): those rows say which kind they
 * are.
 */
const repeated = (rows: Array<{ source: string }>) =>
  new Set(rows.map((s) => s.source).filter((x, i, all) => all.indexOf(x) !== i));

interface StaySource {
  source: string;
  channel: string;
  customers: number;
  judged: number;
  stayed: number;
  refunded: number;
  revenue: number;
}

/**
 * Who stays: for each place customers first came from, one bar of its customers. Blue: paid again. Red: paid
 * once and went. Grey: too new to tell. The question RankTape exists to answer, so it gets the full width and
 * a plain sentence.
 */
function WhoStays({ stay }: { stay: { stay_days: number; sources: StaySource[] } }) {
  const rows = stay.sources.filter((s) => s.customers > 0).slice(0, 8);
  const most = Math.max(...rows.map((s) => s.customers), 1);
  // Two rows both called "Google" (search and ads) read as a mistake: name the kind when a name repeats.
  const twice = repeated(rows);
  return (
    <Card
      title="Who stays"
      subtitle={`Customers who paid again, by where they first came from. Judged ${stay.stay_days} days after their first payment.`}
    >
      <ul className="space-y-2.5">
        {rows.map((s) => {
          const left = s.judged - s.stayed;
          const early = s.customers - s.judged;
          const pct = (n: number) => `${(n / most) * 100}%`;
          const name =
            s.source === 'Direct'
              ? 'No clue (direct)'
              : twice.has(s.source)
                ? `${s.source} · ${channelLabel(s.channel)}`
                : s.source;
          return (
            <li
              key={`${s.source}|${s.channel}`}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 text-sm sm:grid-cols-[minmax(0,220px)_minmax(0,1fr)_auto]"
            >
              <span className="flex min-w-0 items-center gap-2">
                <SourceLogo source={s.source} channel={s.channel} size={16} />
                <span className="truncate">{name}</span>
              </span>
              <span
                className="stay-bar order-last col-span-2 flex h-2 gap-[3px] sm:order-none sm:col-span-1"
                role="img"
                aria-label={`${s.stayed} stayed, ${left} left, ${early} too new to tell`}
              >
                {s.stayed > 0 && (
                  <span
                    className="h-full rounded-full bg-bar"
                    style={{ width: pct(s.stayed) }}
                    title={`${s.stayed} paid again`}
                  />
                )}
                {left > 0 && (
                  <span
                    className="h-full rounded-full bg-[var(--ring-bad)] opacity-70"
                    style={{ width: pct(left) }}
                    title={`${left} paid once and went${s.refunded ? `, ${s.refunded} took it all back` : ''}`}
                  />
                )}
                {early > 0 && (
                  <span
                    className="h-full rounded-full bg-[var(--s1-bar)]"
                    style={{ width: pct(early) }}
                    title={`${early} too new to tell`}
                  />
                )}
              </span>
              <span
                className="tnum whitespace-nowrap text-right text-ink-2 sm:w-[90px]"
                title={s.judged ? `${s.stayed} of ${s.judged} stayed` : 'Too new to tell'}
              >
                {s.judged ? (
                  <>
                    <b className="font-semibold text-ink">{s.stayed}</b> / {s.judged}
                  </>
                ) : (
                  <span className="text-faint">–</span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** Every payment as one row: who paid, how much, and where they came from. Press one for the whole story. */
function Payments() {
  const { base, route, site } = useApp();
  // Half as many on a phone: two thumbs of scrolling, then the next page.
  const page = usePhone() ? 25 : 50;
  const [offset, setOffset] = useState(0);
  const q = statsQuery(route, { limit: String(page), offset: String(offset) });
  const list = useData<{ payments: Payment[]; currency: string }>(`${base}/payments?${q}`);
  useEffect(() => setOffset(0), [route.period, route.from, route.to]);
  if (list.status === 403 || list.status === 404)
    return (
      <Card>
        <Empty icon="revenue" title="Workspace members only">
          Ask an admin to give you member access to see individual payments.
        </Empty>
      </Card>
    );
  const rows = list.data?.payments ?? [];
  return (
    <Card pad={false}>
      {rows.length ? (
        <ul className="p-2 sm:p-3">
          {rows.map((p) => (
            <li key={p.provider + p.tx_id}>
              <PaymentGlance p={p} currency={site.currency} more />
            </li>
          ))}
        </ul>
      ) : list.data ? (
        <Empty icon="revenue" title="No payments in this period">
          Payments appear here seconds after your provider sends them.
        </Empty>
      ) : (
        <div className="grid h-32 place-items-center text-muted">
          <Spinner />
        </div>
      )}
      {(rows.length === page || offset > 0) && (
        <div className="flex justify-end gap-1 px-4 pb-3">
          <button
            type="button"
            className="page-key press"
            aria-label="Newer"
            disabled={!offset}
            onClick={() => setOffset(Math.max(0, offset - page))}
          >
            <Icon name="chevronLeft" size={18} />
          </button>
          <button
            type="button"
            className="page-key press"
            aria-label="Older"
            disabled={rows.length < page}
            onClick={() => setOffset(offset + page)}
          >
            <Icon name="chevronRight" size={18} />
          </button>
        </div>
      )}
    </Card>
  );
}

/** The latest payments on the Money page: who paid and where from, one row each. */
function WhoPaid({ paid }: { paid: number }) {
  const { base, route, site, canEdit } = useApp();
  const list = useData<{ payments: Payment[] }>(
    canEdit ? `${base}/payments?${statsQuery(route, { limit: '6' })}` : null,
  );
  const rows = list.data?.payments ?? [];
  // Their room is kept while they come, so the chart under them never jumps.
  const coming = canEdit && paid > 0 && !list.data && !list.error ? Math.min(6, paid) : 0;
  if (!rows.length && !coming) return null;
  return (
    <Card
      title="Who paid"
      right={<HeaderButton icon="arrowRight" label="Every payment" onClick={() => setParam('tab', 'payments')} />}
    >
      <ul className="-mx-2 grid grid-cols-1 gap-x-6 lg:grid-cols-2">
        {rows.map((p) => (
          <li key={p.provider + p.tx_id}>
            <PaymentGlance p={p} currency={site.currency} />
          </li>
        ))}
        {Array.from({ length: coming }, (_, i) => (
          <li key={i} className="h-[52px]" aria-hidden />
        ))}
      </ul>
    </Card>
  );
}

function Connect() {
  const { base, isAdmin, site, me } = useApp();
  const setup = useData<SetupStatus>(`${base}/setup`);
  return (
    <PaymentGrid
      base={base}
      me={me}
      currency={site.currency}
      seen={setup.data?.page?.payments_seen ?? []}
      readOnly={!isAdmin}
    />
  );
}
