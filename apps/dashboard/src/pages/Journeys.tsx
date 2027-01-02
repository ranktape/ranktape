import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import * as echarts from 'echarts/core';
import { SankeyChart } from 'echarts/charts';
import { TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { useData } from '../api';
import { useApp } from '../context';
import { compact, FEW_VISITORS, pct } from '../format';
import { usePhone } from '../media';
import { navigate, setParam, setParams } from '../router';
import { cssVar, useDarkMode } from '../components/chartKit';
import { NoVisits } from '../components/nothing';
import { Icon } from '../components/icons';
import { CountUp } from '../components/kit';
import { Lines } from '../components/Lines';
import { Panes } from '../components/Panes';
import { ErrorNote, IconButton, InfoTip, Input, Spinner, Tabs } from '../components/ui';

echarts.use([SankeyChart, TooltipComponent, SVGRenderer]);

interface Journey {
  from: string | null;
  backwards: boolean;
  visits: number;
  nodes: Array<{ id: string; depth: number; page: string; visits: number }>;
  links: Array<{ source: string; target: string; value: number }>;
  paths: Array<{ path: string[]; visits: number }>;
}

const short = (s: string, n = 30) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** Pages first, by visits; then the ones too small to name; and the way out always last. */
const rank = (page: string) => (page === '(end)' ? 2 : page.startsWith('(') ? 1 : 0);

/** Sankey of page-to-page moves. Backwards journeys are flipped so time always flows left to right. */
function Flow({ data, onPick }: { data: Journey; onPick: (page: string) => void }) {
  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts | null>(null);
  const dark = useDarkMode();
  const back = data.backwards;
  const maxDepth = Math.max(1, ...data.nodes.map((n) => n.depth));
  const perDepth = new Map<number, number>();
  for (const n of data.nodes) perDepth.set(n.depth, (perDepth.get(n.depth) ?? 0) + 1);
  const height = Math.max(300, Math.min(720, Math.max(...perDepth.values(), 1) * 56));

  useEffect(() => {
    if (!el.current) return;
    const c = echarts.init(el.current, undefined, { renderer: 'svg' });
    chart.current = c;
    const ro = new ResizeObserver(() => c.resize());
    ro.observe(el.current);
    return () => {
      ro.disconnect();
      c.dispose();
      chart.current = null;
    };
  }, []);

  useEffect(() => {
    const c = chart.current;
    if (!c) return;
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const name = (p: string) => (p === '(end)' ? (back ? 'Visit started' : 'Left the site') : p);
    const s1 = cssVar('--d1');
    const muted = cssVar('--axis');
    const other = cssVar('--q2');
    // The names of the last column stand to its right: give them the room they need, or the longest is cut at
    // the edge.
    const last = data.nodes.filter(
      (n) =>
        n.depth === (back ? Math.min(...data.nodes.map((x) => x.depth)) : Math.max(...data.nodes.map((x) => x.depth))),
    );
    const tail = Math.min(230, Math.max(110, ...last.map((n) => short(name(n.page)).length * 7.4 + 16)));
    const ink = cssVar('--ink-2');
    // And a name in the middle ends before the next column begins.
    const lastDepth = back ? Math.min(...data.nodes.map((x) => x.depth)) : Math.max(...data.nodes.map((x) => x.depth));
    const room = Math.max(
      8,
      Math.floor((((el.current?.clientWidth ?? 800) - 8 - tail) / Math.max(1, maxDepth - 1) - 26) / 7.6),
    );
    c.off('click');
    c.on('click', (p) => {
      const d = p.data as { name?: string } | undefined;
      if (p.dataType !== 'node' || !d?.name) return;
      const page = byId.get(d.name)?.page;
      if (page && !page.startsWith('(')) onPick(page);
    });
    c.setOption(
      {
        animationDuration: 400,
        tooltip: {
          trigger: 'item',
          confine: true,
          backgroundColor: cssVar('--raised'),
          borderColor: cssVar('--grid'),
          textStyle: { color: cssVar('--ink'), fontSize: 14 },
          formatter: (p: {
            dataType: string;
            data: { name?: string; source?: string; target?: string; value?: number };
          }) => {
            if (p.dataType === 'node') {
              const n = byId.get(p.data.name ?? '');
              if (!n) return '';
              const hint = n.page.startsWith('(')
                ? ''
                : '<br/><span style="opacity:.6">Click to start the journey here</span>';
              return `<b>${name(n.page)}</b><br/>${compact(n.visits)} visits · ${pct(n.visits, data.visits)}% of all${hint}`;
            }
            // Edges keep their original direction for the wording.
            const [srcId, dstId] = back ? [p.data.target!, p.data.source!] : [p.data.source!, p.data.target!];
            const src = byId.get(srcId);
            const dst = byId.get(dstId);
            if (!src || !dst) return '';
            const share = pct(p.data.value ?? 0, src.visits);
            return back
              ? `<b>${name(dst.page)}</b> → <b>${name(src.page)}</b><br/>${compact(p.data.value ?? 0)} visits · ${share}% of visits to ${src.page}`
              : `<b>${name(src.page)}</b> → <b>${name(dst.page)}</b><br/>${compact(p.data.value ?? 0)} visits · ${share}% of visits on ${src.page}`;
          },
        },
        series: [
          {
            type: 'sankey',
            left: 8,
            right: tail,
            top: 8,
            bottom: 8,
            nodeWidth: 6,
            // A name is 17 px tall: a smaller gap put them on top of each other.
            nodeGap: 20,
            // Each step is a ranking read from the top, so the columns keep the order given below.
            layoutIterations: 0,
            draggable: false,
            emphasis: { focus: 'adjacency' },
            data: [...data.nodes]
              .sort((a, b) => a.depth - b.depth || rank(a.page) - rank(b.page) || b.visits - a.visits)
              .map((n) => ({
                name: n.id,
                depth: back ? maxDepth - n.depth : n.depth - 1,
                itemStyle: {
                  color: n.page === '(end)' ? muted : n.page === '(other pages)' ? other : s1,
                  borderWidth: 0,
                  borderRadius: 3,
                },
                label: {
                  formatter: () => short(name(n.page), n.depth === lastDepth ? 30 : Math.min(30, room)),
                  color: n.page.startsWith('(') ? cssVar('--muted') : ink,
                },
              })),
            links: data.links.map((l) => (back ? { source: l.target, target: l.source, value: l.value } : l)),
            lineStyle: { color: s1, opacity: dark ? 0.2 : 0.13, curveness: 0.5 },
            label: { fontSize: 14, position: 'right', distance: 6 },
          },
        ],
      },
      true,
    );
  }, [data, dark, back, maxDepth, onPick]);

  return (
    <div className="scroll-thin overflow-x-auto">
      <div ref={el} style={{ height, minWidth: Math.max(640, (maxDepth + 1) * 170) }} />
    </div>
  );
}

const LEFT = '(end)';
const OTHERS = '(other pages)';

/**
 * The same picture for a thumb: where visits start, a bar each; press a page, and it is what those people did
 * next. So a path is walked one step at a time, straight down, instead of pushing a wide drawing sideways.
 */
function Walk({ d, from, back, onPick }: { d: Journey; from: string; back: boolean; onPick: (page: string) => void }) {
  const first = Math.min(...d.nodes.map((n) => n.depth));
  const rows = d.nodes
    .filter((n) => n.depth === (from ? first + 1 : first))
    .sort((a, b) => rank(a.page) - rank(b.page) || b.visits - a.visits);
  const most = Math.max(1, ...rows.map((n) => n.visits));
  const says = (page: string) =>
    page === LEFT ? (back ? 'Started there' : 'Left') : page === OTHERS ? 'Other pages' : page;
  return (
    <Lines
      rows={rows}
      first={12}
      id={(n) => n.id}
      name={(n) => (
        <span className={n.page.startsWith('(') ? 'font-normal text-muted' : 'font-mono text-[15px] font-normal'}>
          {says(n.page)}
        </span>
      )}
      bar={(n) => (n.visits / most) * 100}
      hue={(n) => (n.page.startsWith('(') ? 'var(--ring-gone)' : 'var(--d1)')}
      onOpen={(n) => !n.page.startsWith('(') && onPick(n.page)}
      cols={[
        { key: 'share', w: 42, get: (n) => `${pct(n.visits, d.visits)}%` },
        { key: 'n', w: 50, strong: true, get: (n) => compact(n.visits) },
        {
          key: 'go',
          w: 14,
          get: (n) => !n.page.startsWith('(') && <Icon name="chevronRight" size={14} className="text-faint" />,
        },
      ]}
      empty="Nobody opened a second page."
    />
  );
}

/** The exact orders people took, one line each. Press one to see where people drop out of it. */
function Common({ d, onPick }: { d: Journey; onPick: (page: string) => void }) {
  const most = Math.max(1, ...d.paths.map((p) => p.visits));
  return (
    <section className="card rise min-w-0 p-3" style={{ '--i': 1 } as CSSProperties}>
      <h3 className="card-h mb-1 flex min-h-8 items-center px-2">Most common paths</h3>
      <Lines
        rows={d.paths}
        first={8}
        id={(p) => p.path.join(' ')}
        name={(p) => (
          <span className="flex min-w-0 items-center gap-1.5 font-mono text-[15px] font-normal">
            {p.path.map((step, k) => (
              <span key={k} className={`flex min-w-0 items-center gap-1.5 ${k ? '' : 'shrink-0'}`}>
                {k > 0 && <Icon name="arrowRight" size={13} className="shrink-0 text-faint" />}
                <span className="truncate">{step}</span>
              </span>
            ))}
          </span>
        )}
        bar={(p) => (p.visits / most) * 100}
        title={(p) =>
          `${p.path.join(' → ')}. ${p.path.length > 1 ? 'See where people drop out of it' : 'See what they did next'}`
        }
        onOpen={(p) =>
          p.path.length > 1
            ? navigate({ view: 'funnels', params: { steps: JSON.stringify(p.path) } })
            : onPick(p.path[0]!)
        }
        cols={[
          { key: 'share', w: 46, phone: 0, get: (p) => d.visits >= FEW_VISITORS && `${pct(p.visits, d.visits)}%` },
          { key: 'n', w: 52, strong: true, get: (p) => compact(p.visits) },
        ]}
      />
    </section>
  );
}

export default function Journeys() {
  const { base, qs, route } = useApp();
  const phone = usePhone();
  const from = route.params.start ?? '';
  const back = route.params.dir === 'back' && !!from;
  const steps = route.params.steps ?? '4';
  const width = route.params.width ?? '6';
  const extra = new URLSearchParams({
    steps,
    width,
    ...(from ? { start: from } : {}),
    ...(back ? { direction: 'back' } : {}),
  }).toString();
  const j = useData<Journey>(`${base}/journeys?${qs}&${extra}`);
  const pages = useData<{ pages: string[] }>(phone ? null : `${base}/links/pages`);
  const [draft, setDraft] = useState(from);
  const [more, setMore] = useState(steps !== '4' || width !== '6');
  useEffect(() => setDraft(from), [from]);
  const pick = useMemo(() => (page: string) => setParam('start', page), []);
  const clear = () => setParams({ start: null, dir: null });
  const d = j.data;
  if (j.error) return <ErrorNote error={j.error} onRetry={j.reload} />;

  const way = from && (
    <Tabs
      size="md"
      value={back ? 'back' : 'next'}
      onChange={(v) => setParam('dir', v === 'back' ? 'back' : null)}
      options={[
        ['back', 'Before'],
        ['next', 'After'],
      ]}
    />
  );
  const flow = (
    <section
      className={`card rise min-w-0 p-3 sm:p-5 ${j.loading && d ? 'opacity-70' : ''} transition-opacity`}
      style={{ '--i': 0 } as CSSProperties}
    >
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-2 sm:px-0">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="num text-[34px] sm:text-[44px]">
            {d ? <CountUp value={d.visits} format={compact} /> : '–'}
          </span>
          {from ? (
            <button
              type="button"
              onClick={clear}
              aria-label={`Every page again, not only ${from}`}
              className="press flex h-10 min-w-0 items-center gap-2 rounded-full bg-hover px-3.5"
            >
              <span className="truncate font-mono text-[15px]">{from}</span>
              <Icon name="x" size={14} className="shrink-0 text-muted" />
            </button>
          ) : (
            <span className="text-[17px] text-muted">{phone ? 'visits start at' : 'visits'}</span>
          )}
          {!phone && <InfoTip>Wider bands are more visits. Press a page to follow people from there.</InfoTip>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {way}
          {!phone && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const v = draft.trim();
                setParams({ start: v ? (v.startsWith('/') ? v : `/${v}`) : null });
              }}
            >
              <Input
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                list="rt-journey-pages"
                placeholder="Start at a page"
                aria-label="Start at a page"
                className="w-[220px]"
              />
              <datalist id="rt-journey-pages">
                {(pages.data?.pages ?? []).map((p) => (
                  <option key={p} value={p} />
                ))}
              </datalist>
            </form>
          )}
          {!phone &&
            (more ? (
              <>
                <Tabs
                  value={steps}
                  onChange={(v) => setParam('steps', v === '4' ? null : v)}
                  options={(['3', '4', '5', '6'] as const).map((n) => [n, `${n} steps`])}
                />
                <Tabs
                  value={width}
                  onChange={(v) => setParam('width', v === '6' ? null : v)}
                  options={(['4', '6', '10'] as const).map((n) => [n, `${n} pages`])}
                />
              </>
            ) : (
              <IconButton icon="settings" label="Longer or wider" onClick={() => setMore(true)} />
            ))}
        </div>
      </header>
      {!d ? (
        <div className="grid h-72 place-items-center text-ink-2">
          <Spinner />
        </div>
      ) : !d.visits ? (
        <NoVisits icon="journeys" title={from ? `Nobody visited ${from} in these dates` : 'No visits in these dates'}>
          {from ? 'It has to match exactly, like /pricing.' : 'Paths show once people open more than one page.'}
        </NoVisits>
      ) : (
        <div className="mt-3">
          {phone ? <Walk d={d} from={from} back={back} onPick={pick} /> : <Flow data={d} onPick={pick} />}
        </div>
      )}
    </section>
  );
  const common = d && d.paths.length > 0 && <Common d={d} onPick={pick} />;
  if (phone)
    return (
      <Panes
        id="journeys"
        panes={[
          { key: 'walk', label: 'Step by step', icon: 'journeys', body: flow },
          common && { key: 'paths', label: 'Paths', icon: 'links', body: common },
        ]}
      />
    );
  return (
    <div className="space-y-3">
      {flow}
      {common}
    </div>
  );
}
