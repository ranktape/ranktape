import {
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { booting, bootDone, page as lazyPage, settle, warmAll } from './motion';
import { tabNews, tabPlace } from './tab';
import {
  attempt,
  firstScreenShown,
  send,
  signedBefore,
  toast,
  useData,
  type Me,
  type Overview,
  type Role,
  type Site,
} from './api';
import { SETTINGS_BUNCHES, settingsTabs } from './pages/settingsTabs';
import { AppCtx, DEMO_EMAIL, useApp, type AppContext } from './context';
import { compact, money } from './format';
import { useLiveEvent } from './live';
import {
  getRoute,
  holdUntilReady,
  navigate,
  statsQuery,
  useAskedRoute,
  useRoute,
  type Route,
  type View,
} from './router';
import { BROUGHT_PARAMS, broughtMessage } from './searchConnect';
import { FilterBar, PeriodPicker, FilterKey } from './components/controls';
import { useGlide, walkKeys } from './components/glide';
import { Icon } from './components/icons';
import { VIEW_ICONS } from './components/viewIcons';
import { Bold, PlaceRow, useNavSheet, type Place } from './components/nav';
import { PhoneRow, TabBar, type Tab } from './components/PhoneShell';
import { DimIcon, Flag, LogoTile, SiteIcon } from './components/logos';
import { Button, LiveDot, Popover, Spinner, Toaster } from './components/ui';
import { LoveAsk } from './components/love';
import { AddSite } from './pages/AddSite';
import { Mark } from './components/brand';
import { Connecting, Guard } from './components/Guard';
import { AccountMenu, ThemeSwitch } from './components/account';
import { GROW_BUNCHES, growPlace, type GrowPlace } from './pages/grow/nav';
import { useArrivals, useOnline } from './online';
import { LookPicker } from './components/looks';
import { ProSwitch } from './components/ProSwitch';
import { Tour } from './components/Tour';
import { GROW_IN_SIMPLE, inSimple, narrowed } from './inSimple';
import { usePro } from './simple';

const Sites = lazyPage(() => import('./pages/Sites'));
const Home = lazyPage(() => import('./pages/Home'));
const Live = lazyPage(() => import('./pages/Live'));
const Watch = lazyPage(() => import('./pages/Watch'));
const Ai = lazyPage(() => import('./pages/Ai'));
const Revenue = lazyPage(() => import('./pages/Revenue'));
const Links = lazyPage(() => import('./pages/Links'));
const Visitors = lazyPage(() => import('./pages/Visitors'));
const Behaviour = lazyPage(() => import('./pages/Behaviour'));
const Funnels = lazyPage(() => import('./pages/Funnels'));
const Journeys = lazyPage(() => import('./pages/Journeys'));
const Onboarded = lazyPage(() => import('./pages/Onboarded'));
const Goals = lazyPage(() => import('./pages/Goals'));
const Retention = lazyPage(() => import('./pages/Retention'));
const Search = lazyPage(() => import('./pages/Search'));
const Sources = lazyPage(() => import('./pages/Sources'));
const Audit = lazyPage(() => import('./pages/Audit'));
const Grow = lazyPage(() => import('./pages/Grow'));
const Crawls = lazyPage(() => import('./pages/Crawls'));
const Settings = lazyPage(() => import('./pages/Settings'));
// Who is behind a row, a face or a visit: opens at the side of any screen (components/people.tsx).
const PeopleLayer = lazyPage(() => import('./components/people'));
// The ring on the button to press: only when a guide's link was opened (?guide=…, components/GuideRing.tsx).
const GuideRing = lazy(() => import('./components/GuideRing'));
const Find = lazyPage(() => import('./components/Find'));

// The code of the screen the address bar names is fetched now, beside the sign-in check, not after it and
// after the list of websites. Only for a browser that was signed in last time: the sign-in page needs none of
// it.
const CODE: Partial<Record<View, { warm: () => Promise<unknown>; ready: () => boolean }>> = {
  sites: Sites,
  overview: Home,
  watch: Watch,
  live: Live,
  ai: Ai,
  crawls: Crawls,
  revenue: Revenue,
  sources: Sources,
  links: Links,
  visitors: Visitors,
  onboarded: Onboarded,
  behaviour: Behaviour,
  funnels: Funnels,
  journeys: Journeys,
  goals: Goals,
  retention: Retention,
  grow: Grow,
  seo: Search,
  audit: Audit,
  alerts: Settings,
  settings: Settings,
};
if (signedBefore() && window.location.pathname === '/') {
  const asked = new URLSearchParams(window.location.search);
  void (CODE[(asked.get('view') ?? 'overview') as View] ?? Home).warm().catch(() => undefined);
  // An address that opens someone's visit at the side needs that code too.
  if (['who', 'paid', 'pay', 'visitor', 'session', 'live'].some((k) => asked.has(k)))
    void PeopleLayer.warm().catch(() => undefined);
}

// Moving to a screen whose code is still on its way keeps the old screen up until it's here (router.ts), so a
// tab press never blanks the page for a spinner.
holdUntilReady((view) => {
  const code = CODE[view];
  return code && !code.ready() ? code.warm() : null;
});

/**
 * A press is coming (the pointer reached a tab, it has focus, a finger is down): its screen's code starts
 * now.
 */
function warmView(view: View): void {
  void CODE[view]?.warm().catch(() => undefined);
}

/** What each screen is called, whether it uses the period and filters, and how to draw it. */
const PAGES: Record<
  View,
  { label: string; period?: boolean; filters?: boolean; page: () => ReactNode; phoneExtra?: () => ReactNode }
> = {
  sites: { label: 'All websites', page: () => null },
  overview: { label: 'Dashboard', period: true, filters: true, page: () => <Home /> },
  watch: { label: 'Live pages', page: () => <Watch /> },
  live: { label: 'Live', page: () => <Live /> },
  ai: { label: 'AI answers', period: true, page: () => <Ai /> },
  crawls: { label: 'AI crawls', period: true, page: () => <Crawls /> },
  revenue: { label: 'Revenue', period: true, page: () => <Revenue /> },
  sources: { label: 'All sources', period: true, page: () => <Sources /> },
  links: { label: 'Tracked links', period: true, page: () => <Links /> },
  visitors: {
    label: 'Every visit',
    period: true,
    filters: true,
    page: () => <Visitors />,
    phoneExtra: () => <LookPicker />,
  },
  onboarded: { label: 'Onboarded', period: true, page: () => <Onboarded /> },
  behaviour: { label: 'Behavior', period: true, filters: true, page: () => <Behaviour /> },
  funnels: { label: 'Funnels', period: true, filters: true, page: () => <Funnels /> },
  journeys: { label: 'Paths', period: true, filters: true, page: () => <Journeys /> },
  goals: { label: 'Goals', period: true, filters: true, page: () => <Goals /> },
  retention: { label: 'Retention', page: () => <Retention /> },
  grow: { label: 'Grow', page: () => <Grow /> },
  seo: { label: 'Google', period: true, page: () => <Search /> },
  audit: { label: 'Site check', page: () => <Audit /> },
  alerts: { label: 'Alerts', page: () => <Settings /> },
  settings: { label: 'Settings', page: () => <Settings /> },
};

interface SectionDef {
  label: string;
  hint?: string;
  views: View[];
  icon: string;
  quiet?: boolean;
}

/**
 * Top-level sections: the words in the middle of the top bar. The screens inside each one are the row under
 * it.
 */
const SECTIONS: SectionDef[] = [
  { label: 'Dashboard', hint: 'Visitors and money at a glance', views: ['overview'], icon: 'overview' },
  // One door to live: the globe. Live pages (clicks on each page) is a switch inside it.
  { label: 'Live', hint: "Who's on your site right now", views: ['live', 'watch'], icon: 'live' },
  { label: 'Sources', hint: 'Where your visitors come from', views: ['sources', 'links'], icon: 'links' },
  {
    label: 'AI',
    hint: 'People sent by ChatGPT, Claude and others, and what AI reads',
    views: ['ai', 'crawls'],
    icon: 'ai',
  },
  { label: 'Money', hint: 'What sold, and what led to it', views: ['revenue', 'funnels', 'goals'], icon: 'revenue' },
  {
    label: 'People',
    hint: 'Every visit, and what they did',
    views: ['visitors', 'onboarded', 'journeys', 'retention', 'behaviour'],
    icon: 'visitors',
  },
  { label: 'Grow', hint: 'Get found on Google and in AI answers', views: ['grow', 'seo', 'audit'], icon: 'grow' },
  // Reached from the account menu, so it doesn't sit in the main row.
  { label: 'Settings', views: ['settings', 'alerts'], icon: 'settings', quiet: true },
];

/** Every screen in the order of the top bar and its rows. */
const ORDER: View[] = SECTIONS.flatMap((s) => s.views);

/**
 * Which side a new screen comes in from: the side of the tab you chose, so the page and the line under the
 * tabs move the same way (styles.css .screen-in). The same screen again (another website, another period)
 * doesn't move.
 */
function useArrival(view: View): 'left' | 'right' | undefined {
  const [was, setWas] = useState<{ view: View; from?: 'left' | 'right' }>({ view });
  if (was.view !== view) {
    const d = ORDER.indexOf(view) - ORDER.indexOf(was.view);
    setWas({ view, from: d > 0 ? 'right' : d < 0 ? 'left' : undefined });
  }
  return was.view === view ? was.from : undefined;
}

export function App({ me, reloadMe }: { me: Me | null; reloadMe: () => void }) {
  const route = useRoute();
  const shareId = window.location.pathname.match(/^\/share\/([^/]+)/)?.[1];
  const [version, setVersion] = useState(0);
  const list = useData<Site[]>(shareId ? null : `/api/sites?v=${version}`);
  const one = useData<{ site: Site }>(shareId ? `/api/sites/${shareId}` : null);
  const sites = shareId ? (one.data ? [one.data.site] : null) : list.data;
  const error = shareId ? one.error : list.error;
  // Several websites and none picked yet (just signed in), or asked for: the page with all of them.
  const allSites =
    !shareId && Boolean(sites?.length) && (route.view === 'sites' || (!route.site && (sites?.length ?? 0) > 1));
  const site = sites?.find((s) => s.id === route.site || s.domain === route.site) ?? sites?.[0];

  // Keep ?site= in the URL so links can be shared.
  useEffect(() => {
    if (site && !allSites && route.site !== site.domain) navigate({ site: site.domain }, { replace: true });
  }, [site, route.site, allSites]);

  // Messages from redirects (email links, Google, billing).
  useEffect(() => {
    const p = route.params;
    if (p.verified) toast('Email confirmed. Thank you!');
    const brought = broughtMessage(p);
    if (brought) toast(brought[0], brought[1]);
    const shown = new Set<string>(['verified', ...(brought ? BROUGHT_PARAMS : [])]);
    if (p.verified || brought)
      navigate({ params: Object.fromEntries(Object.entries(p).filter(([k]) => !shown.has(k))) }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // "Show me on my screen", from their AI or the picture guide. Kept here, not in the address, so it goes
  // with them from screen to screen; `n` starts the same guide over when its link is pressed again.
  const [guide, setGuide] = useState<{ id: string; n: number; asked: Route } | null>(null);
  const asked = route.params.guide;
  useEffect(() => {
    if (asked === undefined || shareId) return;
    // An empty one: they asked the search for another place, so the ring of the last one lets go.
    setGuide((g) => (asked ? { id: asked, n: (g?.n ?? 0) + 1, asked: getRoute() } : null));
    const { guide: _, ...rest } = getRoute().params;
    navigate({ params: rest }, { replace: true });
  }, [asked, shareId]);
  const ring = guide && sites && (
    <Guard name="guide" resetKey={guide.id} quiet>
      <Suspense fallback={null}>
        <GuideRing
          key={guide.n}
          id={guide.id}
          asked={guide.asked}
          site={allSites ? undefined : site?.domain}
          rank={site && me?.user?.email !== DEMO_EMAIL ? RANK[(site.role as Role | null) ?? 'viewer'] : 0}
          onClose={() => setGuide(null)}
        />
      </Suspense>
    </Guard>
  );

  const status = shareId ? one.status : list.status;
  // A dropped connection or a restart retries by itself (see useData); only a link that is really gone says
  // so.
  if (error && !sites)
    return shareId && status && status < 500 ? (
      <Centered>This share link is not valid anymore.</Centered>
    ) : (
      <Connecting />
    );
  if (!sites)
    return booting() ? null : (
      <Centered>
        <Spinner />
      </Centered>
    );
  if (!site || route.params.add === 'site') {
    return (
      <>
        <Shown />
        <AddSite
          me={me}
          onCancel={site ? () => navigate({ params: {} }) : undefined}
          onAdded={(s) => {
            setVersion((v) => v + 1);
            navigate({ site: s.domain, view: 'overview', params: {}, filters: {} });
          }}
        />
        <Toaster />
        {ring}
      </>
    );
  }
  if (allSites) {
    return (
      <>
        <Shown />
        <Guard name="sites">
          <Suspense
            fallback={
              <Centered>
                <Spinner />
              </Centered>
            }
          >
            <Sites me={me} sites={sites} />
          </Suspense>
        </Guard>
        <Toaster />
        {ring}
      </>
    );
  }
  return (
    <>
      <Shell
        me={me}
        site={site}
        sites={sites}
        shareId={shareId}
        guided={Boolean(guide)}
        reloadSites={() => setVersion((v) => v + 1)}
        reloadMe={reloadMe}
      />
      {ring}
    </>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="flex min-h-screen items-center justify-center p-6 text-sm text-ink-2">{children}</div>;
}

const RANK: Record<Role, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };

function Shell({
  me,
  site,
  sites,
  shareId,
  guided,
  reloadSites,
  reloadMe,
}: {
  me: Me | null;
  site: Site;
  sites: Site[];
  shareId?: string;
  guided: boolean;
  reloadSites: () => void;
  reloadMe: () => void;
}) {
  const route = useRoute();
  const isDemo = me?.user?.email === DEMO_EMAIL;
  const isShare = Boolean(shareId);
  const role: Role = (site.role as Role | null) ?? 'viewer';
  const team = me?.teams?.find((t) => t.id === site.team_id) ?? null;
  const qs = useMemo(() => statsQuery(route), [route]);
  const [chosen, setPro] = usePro(me, reloadMe);
  // A shared dashboard is the whole of it, and a guide may point at any button RankTape has.
  const pro = chosen || isShare || guided;
  const ctx: AppContext = {
    me,
    site,
    sites,
    role,
    team,
    canEdit: !isDemo && !isShare && RANK[role] >= RANK.member,
    isAdmin: !isDemo && !isShare && RANK[role] >= RANK.admin,
    isOwner: !isDemo && !isShare && role === 'owner',
    isDemo,
    isShare,
    basic: false,
    pro,
    setPro,
    route,
    qs,
    base: `/api/sites/${site.id}`,
    reloadSites,
    reloadMe,
  };
  // Share links are read-only GETs: hide screens that need an account or a POST (funnels run as POST).
  // Outside the team: totals only. Live and money show only if the owner turned them on (the server holds the
  // same line).
  const hidden = new Set<View>(
    isShare
      ? [
          ...([
            'alerts',
            'settings',
            'links',
            'visitors',
            'onboarded',
            'funnels',
            'audit',
            'grow',
            'seo',
            'sources',
            'watch',
            'ai',
            'crawls',
          ] as View[]),
          ...(site.shared?.money ? [] : (['revenue'] as View[])),
          ...(site.shared?.live ? [] : (['live'] as View[])),
        ]
      : [],
  );
  // Nothing that can't work: without a Google connection on this server, there's no Google screen (the demo
  // has sample data).
  if (me?.features && !me.features.googleSearch && !me.features.demo) hidden.add('seo');
  const view: View = hidden.has(route.view) || route.view === 'sites' ? 'overview' : route.view;
  const page = PAGES[view];
  const paused = false;
  const closed = null;
  const shut = paused || closed !== null;
  // Choosing a payment company has no dates.
  const dated = !shut && Boolean(page.period) && !(view === 'revenue' && route.params.tab === 'connect');
  const filters = !shut && Boolean(page.filters);
  const sections = SECTIONS.map((s) => ({
    ...s,
    views: s.views.filter((v) => !hidden.has(v) && (pro || inSimple(v, view, false))),
  })).filter((s) => s.views.length);
  const section = sections.find((s) => s.views.includes(view));
  const live = !shut && (view === 'live' || view === 'watch');
  const from = useArrival(view);
  // The places inside this section: one row at the top left, the same spot on every screen. Never a list at
  // the side, never a second row of tabs. On phones every place is in the one menu at the top.
  const groups = !section
    ? []
    : section.label === 'Settings'
      ? settingsPlaces(route, me, site)
      : placeGroups(section, hidden, route, isShare, false, pro);
  const places = groups.flat().length > 1;
  // Nobody has come yet: dates to choose and a dashboard to share would be about nothing (pages/Home.tsx,
  // DayOne). The same answer the tiles ask for, so it costs no trip of its own.
  const dayOne =
    useData<Overview>(view === 'overview' && !isShare && !paused ? `${ctx.base}/overview?${qs}` : null).data
      ?.first_visit_at === null;
  // Phones keep only what the page is narrowed to here: the places, the dates and the filter have their own
  // line (PhoneShell.tsx). A shared dashboard has no bar at the bottom, so there this row is the same
  // everywhere.
  const phoneControls = isShare ? Boolean(dated || filters || places) : filters && narrowed(route);
  const notOnPhones = isShare ? '' : 'max-lg:hidden';
  const home = view === 'overview';
  const onPhone = {
    filter: filters && !home,
    dates: dated && !dayOne && !home,
    extra: !shut && Boolean(page.phoneExtra),
  };

  // Phones: the main places in the bar at the bottom. Simple's four are all there is; in Pro the rest stands
  // behind "More".
  const askedView = useAskedRoute().view;
  const at = sections.find((s) => s.views.includes(askedView))?.label ?? section?.label;
  const inBar = (s: SectionDef) => (pro ? IN_BAR.includes(s.label) : !s.quiet);
  const tabs: Tab[] = (pro ? IN_BAR.flatMap((l) => sections.filter((s) => s.label === l)) : sections.filter(inBar)).map(
    (s) => ({
      key: s.label,
      label: s.label === 'Dashboard' ? 'Home' : s.label,
      icon: PICTURE[s.label] ?? s.icon,
      on: s.label === at,
      warm: () => warmView(s.views[0]!),
      go: () => {
        navigate({ view: s.views[0]!, params: {} });
        window.scrollTo({ top: 0 });
      },
      ...(s.label === 'Live'
        ? { tour: 'live', badge: site.paused ? undefined : <LiveKeyCount /> }
        : s.label === 'Grow'
          ? { tour: 'grow' }
          : {}),
    }),
  );
  const rest = sections.filter((s) => !inBar(s));
  const more = pro
    ? {
        on: rest.some((s) => s.label === at),
        groups: [
          rest.flatMap((s) =>
            s.quiet
              ? settingsPlaces(route, me, site)
                  .flat()
                  .filter((p) => IN_MORE.has(p.key))
                  .map(({ bunch: _, ...p }) => (p.key === 'site' ? { ...p, label: 'Settings', icon: 'settings' } : p))
              : placeGroups(s, hidden, route, false, false).flat(),
          ),
        ].filter((g) => g.length),
      }
    : undefined;

  // Asked once, when somebody's website has just been connected and its dashboard is in front of them.
  const askTour =
    Boolean(me?.user) && !me!.user!.toured && !isDemo && !isShare && !guided && !paused && view === 'overview';
  const [again, setAgain] = useState(0);
  const tourAgain = () => {
    navigate({ view: 'overview', params: {} });
    setAgain((n) => n + 1);
  };

  useEffect(() => {
    tabPlace(`${page.label} · ${site.name} · RankTape`);
  }, [page.label, site.name]);

  // One screen failing never takes the top bar with it, and moving to another screen always works.
  const screen = `${site.id}:${view}`;
  const body = (
    <Guard resetKey={screen} name={view}>
      <Suspense fallback={<Loading />}>
        <div key={screen} className="screen-in" data-from={from}>
          <Shown />
          {paused ? null : closed ? null : page.page()}
          {isShare && (
            <p className="mt-6 text-center">
              <a
                href="/privacy"
                target="_blank"
                rel="noopener"
                className="inline-block py-2 text-muted hover:underline"
              >
                Privacy
              </a>
            </p>
          )}
        </div>
      </Suspense>
    </Guard>
  );

  // Left: where you are. Right: the dates, always in the same corner. The dashboard has both in its own top
  // (components/Hero.tsx); there this row is only what it is narrowed to, and the way back.
  const controls = !dayOne && !paused && (home ? narrowed(route) : dated || filters || places) && (
    <div
      className={`mb-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 lg:flex-nowrap ${phoneControls ? '' : 'max-lg:hidden'}`}
    >
      {home ? null : places && section ? (
        <PlaceRow
          key={section.label}
          label={section.label}
          groups={groups}
          className={notOnPhones}
          pictures={!pro && section.label !== 'Settings'}
        />
      ) : (
        <span />
      )}
      <div
        className={`flex flex-wrap items-center gap-x-1 gap-y-2 lg:shrink-0 lg:flex-nowrap ${home ? '' : 'lg:ml-auto lg:justify-end'}`}
      >
        <div id="page-tools" className="contents" />
        {filters && (pro || narrowed(route)) && <FilterBar simple={home || !pro} />}
        {dated && !home && (
          <div className={notOnPhones}>
            <PeriodPicker />
          </div>
        )}
      </div>
    </div>
  );

  return (
    <AppCtx.Provider value={ctx}>
      <Frame isShare={isShare}>
        <div className={`min-h-screen ${live && view === 'live' ? 'over-space' : ''}`}>
          <TopBar sections={sections} current={section?.label} hidden={hidden} onTour={tourAgain} />
          {!isShare && section && (places || onPhone.filter || onPhone.dates || onPhone.extra) && (
            <PhoneRow
              key={section.label}
              label={section.label}
              groups={groups}
              pictures={!pro && section.label !== 'Settings'}
              two={onPhone.extra}
            >
              {onPhone.dates && <PeriodPicker compact />}
              {onPhone.extra && page.phoneExtra!()}
              {onPhone.filter && <FilterKey />}
            </PhoneRow>
          )}
          {!live && <Banners />}
          {live ? (
            // It lays itself out over the whole window; `main` only tells a screen reader where the page
            // begins.
            <main className="contents">
              <Guard resetKey={screen} name={view}>
                <Suspense fallback={<Loading />}>
                  <Shown />
                  {page.page()}
                </Suspense>
              </Guard>
            </main>
          ) : (
            <main className="mx-auto max-w-[1320px] px-3 pb-[calc(var(--dock)+28px)] pt-1 sm:px-6 lg:pb-16">
              {controls}
              {body}
            </main>
          )}
        </div>
        {!isShare && <TabBar tabs={tabs} more={more} words={pro} />}
        {!isShare && !live && !guided && !askTour && <LoveAsk />}
        {!isShare && !guided && <Tour key={site.id} ask={askTour} again={again} />}
        <OfflineLine />
      </Frame>
      {!isShare &&
        (route.params.who ||
          route.params.paid ||
          route.params.pay ||
          route.params.session ||
          route.params.live ||
          route.params.visitor) && (
          <Guard resetKey={`${site.id}:people`} name="people">
            <Suspense fallback={null}>
              <PeopleLayer />
            </Suspense>
          </Guard>
        )}
      <Toaster />
    </AppCtx.Provider>
  );
}

/**
 * The top is part of the page, not a bar: your website on the left, the sections in the middle, you on the
 * right. The section you're on is bold, with a line of ink under it that moves to the next one you press
 * (arrow keys walk along the words). Pause on a word and everything inside that section opens under it, in
 * plain words (components/nav.tsx).
 */
function TopBar({
  sections,
  current,
  hidden,
  onTour,
}: {
  sections: SectionDef[];
  current?: string;
  hidden: Set<View>;
  onTour: () => void;
}) {
  const { isShare, route, pro, site } = useApp();
  const row = useGlide<HTMLElement>('line');
  const words = sections.filter((s) => !s.quiet);
  // The selection follows the press at once, even while the next screen's code is still arriving.
  const asked = useAskedRoute();
  const here = sections.find((s) => s.views.includes(asked.view))?.label ?? current;
  const { word, gone, sheet, open } = useNavSheet(
    words.map((s) => ({
      label: s.label,
      groups:
        s.label === 'Live' ? livePlaces(route, hidden, false) : placeGroups(s, hidden, route, isShare, false, pro),
    })),
  );
  const item = (s: SectionDef, hover: boolean) => {
    const w = hover ? word(s.label) : null;
    const intent = () => warmView(s.views[0]!);
    return (
      <button
        key={s.label}
        type="button"
        {...(w ?? {})}
        onPointerEnter={(e) => {
          intent();
          w?.onPointerEnter(e);
        }}
        onPointerDown={intent}
        onFocus={intent}
        onClick={() => {
          gone(s.label);
          navigate({ view: s.views[0]! });
        }}
        aria-current={s.label === here ? 'page' : undefined}
        data-open={hover && open === s.label ? '' : undefined}
        aria-description={s.hint}
        aria-label={pro ? undefined : s.label}
        data-name={pro ? undefined : s.label}
        className={`nav-link ${pro ? '' : 'nav-picture'}`}
        data-tour={s.label === 'Live' ? 'live' : s.label === 'Grow' ? 'grow' : undefined}
      >
        {pro ? (
          <Bold>{s.label}</Bold>
        ) : (
          <Icon name={PICTURE[s.label] ?? s.icon} size={21} strokeWidth={s.label === here ? 2.2 : 1.8} />
        )}
        {s.label === 'Live' && !site.paused && <LiveKeyCount />}
        {s.label === 'AI' && pro && <AiPing />}
      </button>
    );
  };
  return (
    <>
      <header className="topbar sticky top-0 z-30">
        <div className="relative mx-auto flex h-14 max-w-[1320px] items-center justify-between gap-2 px-3 sm:px-6 lg:grid lg:h-[72px] lg:grid-cols-[minmax(max-content,1fr)_auto_minmax(max-content,1fr)]">
          <div className="flex min-w-0">
            <div className="island lead flex min-w-0 items-center">
              {!isShare && <MarkButton />}
              <SiteSwitcher />
            </div>
          </div>
          <nav
            ref={row}
            className="island glide hidden items-center lg:flex"
            aria-label="Main"
            onKeyDown={(e) => walkKeys(e, '.nav-link')}
          >
            {words.map((s) => item(s, true))}
          </nav>
          <div className="flex shrink-0 justify-end">
            <div className="island tail flex items-center">
              {!isShare && <FindButton />}
              <AccountButton onTour={onTour} />
            </div>
          </div>
          {sheet}
        </div>
      </header>
      {isShare && (
        <nav
          className="on-sky no-scrollbar mx-auto flex max-w-[1320px] overflow-x-auto px-3 pb-3 sm:px-6 lg:hidden"
          aria-label="Main"
        >
          {words.map((s) => item(s, false))}
        </nav>
      )}
    </>
  );
}

/**
 * Simple's menu is pictures: a word shows when somebody points at one (styles.css, data-name). Live is the
 * Earth it opens.
 */
const PICTURE: Record<string, string> = { Live: 'globe', Money: 'money' };
/**
 * Pro's keys in the bar at the bottom of a phone, in their order, and the settings that stand beside the
 * other places behind "More".
 */
const IN_BAR = ['Dashboard', 'Live', 'Grow', 'People'];
const IN_MORE: ReadonlySet<string> = new Set(['site', 'ai', 'alerts']);

/**
 * Search, beside you: a glass in the same quiet ink as the words of the menu. ⌘K, Ctrl K or "/" opens it from
 * anywhere. The panel's code comes when the pointer nears, so the page never carries it.
 */
function FindButton() {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const inField = (e.target as HTMLElement | null)?.closest?.('input,textarea,select,[contenteditable="true"]');
      const asked =
        (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) ||
        (e.key === '/' && !inField && !e.metaKey && !e.ctrlKey && !e.altKey);
      if (!asked) return;
      e.preventDefault();
      setOpen((o) => !o);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const warm = () => void Find.warm().catch(() => undefined);
  return (
    <>
      <button
        type="button"
        onPointerEnter={warm}
        onFocus={warm}
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Search"
        title={`Search  ${/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K'}`}
        data-tour="find"
        className="find-key press grid h-10 w-10 place-items-center rounded-full"
      >
        <Icon name="search" size={19} />
      </button>
      {open && (
        <Guard name="find" resetKey="find" quiet>
          <Suspense fallback={null}>
            <Find onClose={close} />
          </Suspense>
        </Guard>
      )}
    </>
  );
}

/**
 * Our mark, then a slash, then your website: where you are, read like a path. The mark leads to all your
 * websites.
 */
function MarkButton() {
  return (
    <>
      <button
        type="button"
        onClick={() => navigate({ view: 'sites', site: undefined, params: {}, filters: {} })}
        className="mark-btn press grid h-10 w-10 shrink-0 place-items-center rounded-full max-lg:hidden"
        aria-label="All your websites"
        title="All your websites"
      >
        <Mark size={28} />
      </button>
      <svg width="10" height="22" viewBox="0 0 10 22" className="mark-slash shrink-0 max-lg:hidden" aria-hidden>
        <path d="M1.5 20.5L8.5 1.5" />
      </svg>
    </>
  );
}

/** People's places, grouped the way an owner asks: who came, what they did, who came back. */
const PEOPLE_GROUPS: View[][] = [['visitors', 'onboarded'], ['journeys', 'behaviour'], ['retention']];

/** What each screen answers, in a few plain words. */
const LINES: Partial<Record<View, string>> = {
  sources: 'Who sends people to you',
  links: 'Links you share, counted',
  ai: 'Who ChatGPT and others send you',
  crawls: 'Which AIs read your pages',
  revenue: 'What you earned, and what led to it',
  funnels: 'Where people stop before buying',
  goals: 'Sign-ups, downloads and more',
  visitors: 'Who came, and what they did',
  onboarded: 'New people, and what brought them',
  journeys: 'How people move between pages',
  behaviour: 'Where people get stuck',
  retention: 'Who comes back, week after week',
};

/** A section's places, in groups. Live's second screen is a switch on the globe itself, so Live is one place. */
function placeGroups(
  section: SectionDef,
  hidden: Set<View>,
  route: Route,
  guest = false,
  basic = false,
  pro = true,
): Place[][] {
  if (section.label === 'Grow') {
    const current = growPlace(route.view, route.params.tab, route.params.run, route.params.test, route.params.part);
    const inGrow = route.view === 'grow' || route.view === 'seo' || route.view === 'audit';
    const place = (p: GrowPlace): Place => ({
      key: p.id,
      label: p.label,
      line: p.line,
      icon: p.icon,
      brand: p.brand,
      active: inGrow && p.id === current,
      go: () =>
        p.view === 'grow' ? navigate({ view: 'grow', params: { tab: p.id } }) : navigate({ view: p.view, params: {} }),
    });
    if (!pro) {
      // Simple: the few somebody new needs, none of them closed, and the one they are on if they came to
      // another.
      const all = GROW_BUNCHES.flatMap((b) => b.places).filter((p) => !hidden.has(p.view));
      const few = GROW_IN_SIMPLE.flatMap((id) => all.filter((p) => p.id === id));
      const here = all.find((p) => inGrow && p.id === current && !few.includes(p));
      return [[...few, ...(here ? [here] : [])].map(place)];
    }
    return GROW_BUNCHES.map((b) =>
      b.places
        .filter((p) => !hidden.has(p.view))
        .map(
          (p, i): Place => ({
            ...place(p),
            ...(b.title && i === 0 ? { bunch: { title: b.title, icon: b.icon ?? p.icon } } : {}),
          }),
        ),
    ).filter((g) => g.length);
  }
  if (section.label === 'Money') {
    // Revenue's own parts are places too, so Money has one list instead of a row of tabs over another row of
    // tabs.
    const tab = route.params.tab ?? 'overview';
    const rev = route.view === 'revenue';
    const money: Place[] = hidden.has('revenue')
      ? []
      : [
          {
            key: 'revenue',
            label: 'Revenue',
            line: LINES.revenue,
            icon: 'revenue',
            active: rev && tab === 'overview',
            go: () => navigate({ view: 'revenue', params: {} }),
          },
          // Single payments and connections are the team's own, even when money totals are shared.
          ...(guest
            ? []
            : [
                {
                  key: 'payments',
                  label: 'Payments',
                  line: 'Every sale, and who bought',
                  icon: 'card',
                  active: rev && tab === 'payments',
                  go: () => navigate({ view: 'revenue', params: { tab: 'payments' } }),
                },
                {
                  key: 'connect',
                  label: 'Connect payments',
                  line: 'So every sale finds its visit',
                  icon: 'plus',
                  active: rev && tab === 'connect',
                  go: () => navigate({ view: 'revenue', params: { tab: 'connect' } }),
                },
              ]),
        ];
    const paths = (['funnels', 'goals'] as View[])
      .filter((v) => !hidden.has(v))
      .map(
        (v): Place => ({
          key: v,
          label: PAGES[v].label,
          line: LINES[v],
          icon: VIEW_ICONS[v] ?? section.icon,
          active: route.view === v,
          go: () => navigate({ view: v }),
        }),
      );
    return [money, paths].filter((g) => g.length);
  }
  const views = section.label === 'Live' ? ['live' as View] : section.views;
  const groups =
    section.label === 'People'
      ? PEOPLE_GROUPS.map((g) => g.filter((v) => views.includes(v))).filter((g) => g.length)
      : [views];
  return groups.map((g) =>
    g.map((v) => ({
      key: v,
      label: section.label === 'Live' ? 'Live' : PAGES[v].label,
      line: LINES[v],
      icon: VIEW_ICONS[v] ?? section.icon,
      active: section.label === 'Live' ? route.view === 'live' || route.view === 'watch' : route.view === v,
      go: () => navigate({ view: v }),
    })),
  );
}

/**
 * Live's two screens. On the globe itself a switch moves between them, so phones and the row show Live as one
 * place.
 */
function livePlaces(route: Route, hidden: Set<View>, basic: boolean): Place[][] {
  const at = (v: View, label: string, line: string, icon: string): Place => ({
    key: v,
    label,
    line,
    icon,
    active: route.view === v,
    go: () => navigate({ view: v }),
  });
  return [
    [
      at('live', 'Globe', 'Who is on your site right now', 'globe'),
      at('watch', 'Live pages', 'Clicks, on the page itself', 'behaviour'),
    ].filter((p) => !hidden.has(p.key as View)),
  ];
}

/** Everything inside Settings, as places, in its bunches. */
function settingsPlaces(route: Route, me: Me | null, site: Site): Place[][] {
  const open = route.view === 'alerts' ? 'alerts' : (route.params.tab ?? 'site');
  const here = route.view === 'settings' || route.view === 'alerts';
  const mine = new Set(settingsTabs(me, site).map(([t]) => t));
  return SETTINGS_BUNCHES.map((b) =>
    b.tabs
      .filter(([t]) => mine.has(t))
      .map(
        ([t, label, icon], i): Place => ({
          key: t,
          label,
          icon,
          active: here && t === open,
          go: () =>
            t === 'alerts'
              ? navigate({ view: 'alerts', params: {} })
              : navigate({ view: 'settings', params: t === 'site' ? {} : { tab: t } }),
          ...(b.title && i === 0 ? { bunch: { title: b.title, icon: b.icon ?? icon } } : {}),
        }),
      ),
  ).filter((g) => g.length);
}

/**
 * The connection dropped: one calm line says so, and goes the moment it's back. Nothing else changes: what is
 * on screen stays, and every card catches up by itself (api.ts listens for the same moment).
 */
function OfflineLine() {
  const [off, setOff] = useState(() => typeof navigator !== 'undefined' && navigator.onLine === false);
  useEffect(() => {
    const down = () => setOff(true);
    const up = () => setOff(false);
    window.addEventListener('offline', down);
    window.addEventListener('online', up);
    return () => {
      window.removeEventListener('offline', down);
      window.removeEventListener('online', up);
    };
  }, []);
  if (!off) return null;
  return (
    <div
      role="status"
      className="pop fade-in fixed bottom-[calc(14px+var(--dock))] left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 px-4 py-2.5 text-[15px] text-ink-2"
    >
      <i className="h-2 w-2 rounded-full bg-warning" aria-hidden />
      Offline. This page catches up when you're back.
    </div>
  );
}

/** Things that live around every screen. Needs the app context, so it sits inside the provider. */
function Frame({ isShare, children }: { isShare: boolean; children: ReactNode }) {
  const { route, site } = useApp();
  const { moment, aiSeen, more, clear } = useMoments(!isShare && !site.paused);
  const onLive = route.view === 'live' || route.view === 'watch';
  return (
    <MomentCtx.Provider value={aiSeen}>
      {children}
      {moment && !onLive && <MomentCard m={moment} more={more} onClose={clear} />}
    </MomentCtx.Provider>
  );
}

function Loading() {
  // While the loading logo is still up, it is the only thing showing: no spinner on top of it.
  if (booting()) return null;
  return (
    <div className="grid h-60 place-items-center text-ink-2">
      <Spinner />
    </div>
  );
}

/**
 * Marks the first real screen: the loading logo goes, and every page's code is fetched ahead in the
 * background.
 */
function Shown() {
  useEffect(() => {
    bootDone();
    settle();
    warmAll();
    firstScreenShown();
  }, []);
  return null;
}

/**
 * The moment someone arrives from an AI chat or pays, it shows wherever you are in the dashboard: a small
 * card at the bottom left. Press it to go there. This is the reward for keeping the tab open.
 */
function useMoments(enabled: boolean) {
  const { base, site } = useApp();
  const [moment, setMoment] = useState<Moment | null>(null);
  const [aiSeen, setAiSeen] = useState(0);
  // How many happened while the tab was in the background: the card says so when the person is back.
  const [missed, setMissed] = useState(0);
  useLiveEvent<
    Array<{
      id: string;
      kind: string;
      channel?: string;
      source: string;
      path: string;
      country: string;
      label: string;
      amount?: number;
      currency?: string;
    }>
  >(enabled ? base : null, 'feed', (items) => {
    for (const i of items) {
      let m: Moment | null = null;
      if (i.kind === 'arrive' && i.channel === 'ai_search') {
        setAiSeen((n) => n + 1);
        m = { id: i.id, kind: 'ai', source: i.source, path: i.path, country: i.country };
      } else if (i.kind === 'revenue' && i.amount) {
        m = {
          id: i.id,
          kind: 'money',
          source: i.source,
          path: i.path,
          country: i.country,
          amount: i.amount,
          currency: i.currency,
        };
      }
      if (!m) continue;
      setMoment(m);
      // Nobody is looking at this tab: its name says what happened, so it can be seen from another tab. One
      // that arrives while the card still says "+1 more" joins that count, so the card never says too few.
      const unseen = tabNews(momentWords(m, site.currency));
      setMissed((n) => (unseen || n ? n + 1 : 0));
    }
  });
  useEffect(() => {
    if (!moment) return;
    // The card waits for the person: its six seconds only run while the tab is in front.
    let t: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(t);
      if (document.visibilityState === 'visible')
        t = setTimeout(() => {
          setMoment(null);
          setMissed(0);
        }, 6000);
    };
    arm();
    document.addEventListener('visibilitychange', arm);
    return () => {
      clearTimeout(t);
      document.removeEventListener('visibilitychange', arm);
    };
  }, [moment]);
  return {
    moment,
    aiSeen,
    more: Math.max(0, missed - 1),
    clear: () => {
      setMoment(null);
      setMissed(0);
    },
  };
}

/**
 * A moment in a few words, for the tab's name. No icon there to say what the number is, so a sale says
 * "sale".
 */
const momentWords = (m: Moment, currency: string) =>
  m.kind === 'money' ? `${money(m.amount ?? 0, m.currency || currency)} sale` : `${m.source} sent someone`;

interface Moment {
  id: string;
  kind: 'ai' | 'money';
  source: string;
  path: string;
  country: string;
  amount?: number;
  currency?: string;
}

const MomentCtx = createContext(0);

function MomentCard({ m, more, onClose }: { m: Moment; more: number; onClose: () => void }) {
  const { site } = useApp();
  return (
    <button
      key={m.id}
      type="button"
      onClick={() => {
        navigate(m.kind === 'ai' ? { view: 'ai' } : { view: 'revenue' });
        onClose();
      }}
      className="pop slide-in press fixed bottom-[calc(14px+var(--dock))] left-4 z-40 flex max-w-[calc(100vw-32px)] items-center gap-2.5 py-2.5 pl-2.5 pr-4 text-left"
    >
      <LogoTile size={34} className="rounded-[10px]">
        {m.kind === 'money' ? <Icon name="money" size={17} /> : <DimIcon dim="source" value={m.source} size={18} />}
      </LogoTile>
      <span className="min-w-0">
        <span className="block truncate text-[16px] font-semibold">
          {m.kind === 'money' ? money(m.amount ?? 0, m.currency || site.currency) : `${m.source} sent someone`}
        </span>
        <span className="block truncate font-mono text-[15px] text-muted">
          {m.kind === 'money' ? m.source || m.path : m.path}
        </span>
      </span>
      {m.country && <Flag code={m.country} size={16} />}
      {more > 0 && <span className="tnum shrink-0 text-[15px] text-muted">+{more} more</span>}
    </button>
  );
}

/** The AI key's LED lights up when someone just arrived from an AI chat. */
function AiPing() {
  const seen = useContext(MomentCtx);
  return (
    <i
      className={`led ${seen ? 'on' : ''}`}
      aria-hidden
      key={seen}
      style={seen ? { animation: 'rt-pop-in .4s ease-out both' } : undefined}
    />
  );
}

/** On the Live key: how many people are on the site right now, and an LED that's lit while anyone is. */
function LiveKeyCount() {
  const live = useOnline();
  const n = live.data?.visitors ?? 0;
  const arrived = useArrivals();
  return (
    <>
      {n > 0 && <span className="tnum text-[15px] font-semibold text-muted">{compact(n)}</span>}
      <i key={arrived} className={`led ${n > 0 ? 'on' : ''} ${arrived ? 'struck' : ''}`} aria-hidden />
    </>
  );
}

function SiteSwitcher() {
  const { site, sites, isShare, me } = useApp();
  if (isShare) {
    return (
      <div className="flex min-w-0 items-center gap-2 py-1.5 pl-2 pr-3">
        <SiteIcon domain={site.domain} size={22} />
        <span className="truncate text-[16px] font-semibold tracking-[-0.01em]">{site.domain}</span>
      </div>
    );
  }
  const canAdd = !me?.user || me.user.email !== DEMO_EMAIL;
  return (
    <Popover
      width={290}
      className="min-w-0"
      trigger={(open, toggle) => (
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          data-guide="site"
          className="press flex h-10 min-w-0 max-w-full items-center gap-2 rounded-full pl-1.5 pr-2.5 text-left hover:bg-hover sm:max-w-[260px] lg:max-w-[230px] xl:max-w-[260px]"
        >
          <SiteIcon domain={site.domain} size={22} />
          <span className="truncate text-[16px] font-semibold tracking-[-0.01em]">{site.domain}</span>
          <Icon name="chevronDown" size={14} className="shrink-0 text-muted" />
        </button>
      )}
    >
      {(close) => (
        <div className="p-1.5">
          <div className="max-h-[320px] overflow-y-auto">
            {sites.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => {
                  navigate({ site: s.domain, filters: {}, params: {} });
                  close();
                }}
                className="menu-row"
              >
                <SiteIcon domain={s.domain} size={20} />
                <span className="min-w-0 flex-1 truncate">{s.domain}</span>
                {s.online ? (
                  <span className="tnum inline-flex items-center gap-1.5 text-[15px] text-ink-2">
                    <LiveDot /> {s.online}
                  </span>
                ) : null}
                {s.id === site.id && <Icon name="check" size={16} />}
              </button>
            ))}
          </div>
          <div className="menu-group">
            <button
              type="button"
              onClick={() => {
                navigate({ view: 'sites', site: undefined, params: {}, filters: {} });
                close();
              }}
              className="menu-row"
            >
              <Icon name="grid" size={17} className="text-muted" /> All websites
            </button>
            {canAdd && (
              <button
                type="button"
                onClick={() => {
                  navigate({ params: { add: 'site' } });
                  close();
                }}
                className="menu-row"
              >
                <Icon name="plus" size={17} className="text-muted" /> Add a website
              </button>
            )}
          </div>
        </div>
      )}
    </Popover>
  );
}

function AccountButton({ onTour }: { onTour: () => void }) {
  const { me, isShare } = useApp();
  if (isShare) return <ThemeSwitch />;
  if (!me?.user) return null;
  const go = (view: View, params: Record<string, string> = {}) => navigate({ view, params });
  return (
    <AccountMenu
      me={me}
      look={<ProSwitch className="pro-switch" />}
      groups={[
        [
          { label: 'Site settings', icon: 'settings', run: () => go('settings') },
          { label: 'Connect AI', icon: 'ai', run: () => go('settings', { tab: 'ai' }) },
          { label: 'Alerts', icon: 'alerts', run: () => go('alerts') },
          // The picture guide (apps/server/src/guide): every screen, step by step. Beside the dashboard, so
          // nothing is lost here.
          { label: 'How to', icon: 'info', run: () => void window.open('/how', '_blank', 'noopener') },
          { label: 'Short tour', icon: 'play', run: onTour },
        ],
        [
          { label: 'Team', icon: 'team', run: () => go('settings', { tab: 'team' }) },
          { label: 'Account', icon: 'user', run: () => go('settings', { tab: 'account' }) },
        ],
      ]}
    />
  );
}

function Banners() {
  const { me, isDemo, isShare, reloadMe } = useApp();
  const [hideVerify, setHideVerify] = useState(false);
  const u = me?.user;
  if (isShare) return null;
  const out: ReactNode[] = [];
  if (isDemo) {
    out.push(
      <Banner key="demo">
        <span>
          <b className="font-semibold">{'Live demo'}</b>{' '}
          <span className="hidden text-muted sm:inline">· {'Look around; changes are turned off.'}</span>
        </span>
        <Button
          size="sm"
          variant="primary"
          onClick={() => void send('POST', '/api/auth/logout').finally(() => (window.location.href = '/'))}
        >
          Sign in
        </Button>
      </Banner>,
    );
  }
  if (u && !isDemo && u.has_password && !u.email_verified_at && !hideVerify && me?.features.email) {
    out.push(
      <Banner key="verify">
        <span className="text-muted">Confirm your email to invite teammates and get alerts.</span>
        <Button
          size="sm"
          onClick={() =>
            void attempt(() => send('POST', '/api/auth/verify/resend'), 'Sent. Check your inbox.').then(() => {
              setHideVerify(true);
              reloadMe();
            })
          }
        >
          Resend email
        </Button>
      </Banner>,
    );
  }
  if (!out.length) return null;
  return <div>{out}</div>;
}

function Banner({ children, warn }: { children: [ReactNode, ReactNode]; warn?: boolean }) {
  return (
    <div className="mx-auto max-w-[1320px] px-3 pb-3 sm:px-6">
      <div
        className={`flex min-h-[52px] flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-2xl px-4 py-2 text-[16px] sm:px-5 ${warn ? 'bg-warning/10' : 'bg-surface'}`}
      >
        <div className="min-w-0 flex-1 basis-[190px]">{children[0]}</div>
        {children[1]}
      </div>
    </div>
  );
}
