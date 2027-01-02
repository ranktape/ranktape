import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as echarts from 'echarts/core';
import { BarChart, LineChart, type BarSeriesOption, type LineSeriesOption } from 'echarts/charts';
import { GridComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import type { Note, ReleaseMark, Timeseries } from '../api';
import { aDay, type Around } from '../release';
import { compact, countryName, money, titleCase } from '../format';
import { useTheme } from '../theme';
import { bucketKeyFor, bucketLabel } from '../buckets';
import { cssVar } from './chartKit';
import { BrandIcon, ChannelIcon, DimIcon, Flag, findBrand } from './logos';
import { Face } from './face';
import { Icon } from './icons';
import { Logo, Mark } from './brand';
import { WORDMARK } from '@ranktape/shared';
import type { OldLine } from '@ranktape/shared/src/old/days';
import { chartStart } from '../newsite';
import { laid, ownFrom } from '../old';
import { clearSky } from '../sky';

echarts.use([LineChart, BarChart, GridComponent, TooltipComponent, SVGRenderer]);

export interface Spike {
  bucket: string;
  source: string;
  extra: number;
  share: number;
}
/** Someone who paid: a dark mark sits on that day's (or hour's) money, and opens to who it was. */
export interface Buyer {
  bucket: string;
  at: number;
  amount: number;
  source: string;
  country: string;
  name: string;
  /** face seed */
  f: string;
  /**
   * the team's own screens: the visit, and the biggest payment's provider and id (share links don't get
   * these)
   */
  s?: string;
  p?: string;
  tx?: string;
}
export type PulseData = Timeseries & { spikes?: Spike[]; buyers?: Buyer[] };
type ChartMode = 'line' | 'bars';

/** Whole-number steps for counts of people (never "1, 1, 1, 0, 0"), with a little room above the top. */
function peopleAxis(top: number): { max: number; interval: number } {
  if (top <= 0) return { max: 4, interval: 1 };
  if (top <= 3) return { max: top + 1, interval: 1 };
  if (top <= 6) return { max: top, interval: 1 };
  const raw = top / 3;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, Math.ceil([1, 2, 2.5, 5, 10].map((m) => m * p).find((x) => x >= raw) ?? raw));
  return { max: step * Math.ceil(top / step), interval: step };
}

/** A round step (1, 2, 2.5 or 5 × 10ⁿ) at least as big as `raw`. */
function niceStep(raw: number): number {
  if (raw <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((x) => x >= raw * 0.999) ?? raw;
}

interface Pin {
  key: string;
  x: number;
  y: number;
  kind: 'spike' | 'note' | 'buyer' | 'release';
  /** releases: the day (or hour) they stand on, and whether there is room for a picture */
  bucket?: string;
  small?: boolean;
  icon: ReactNode;
  text: string;
  /** buyers: the card shown on hover */
  tip?: ReactNode;
  /** buyers: who paid most that day, for a press */
  buyer?: Buyer;
}

/**
 * The hero chart: visitors as a bright line (previous period dashed), and money as quiet bars behind it on
 * the same days, with its own scale on the right whose steps sit on the same lines. Logos sit on the peaks
 * they caused, and a dark mark on a day's money opens to who paid. (Bar style: money gets its own strip.) A
 * release stands on the line of days as the mark of who told us; pressed, the days before it and after it
 * each get their own level across the chart (release.ts), so what worked then and what works now are one look
 * apart. What another tool counted before us is a thin grey line of its own (old.ts), and our mark stands on
 * the day we began.
 */
export default function PulseChart({
  data,
  show,
  mode = 'line',
  currency,
  tz,
  since,
  old,
  onPickDay,
  onBuyer,
  release,
  split,
  onRelease,
  height = 300,
}: {
  data: PulseData;
  show: { visitors: boolean; revenue: boolean };
  mode?: ChartMode;
  currency: string;
  tz: string;
  /**
   * the site's first visit ever (ms): a day chart starts there, not at weeks of zeros from before
   * (newsite.ts)
   */
  since?: number | null;
  /** another tool's numbers, drawn beside ours: a grey line, never in any total */
  old?: OldLine | null;
  onPickDay?: (day: string) => void;
  /** a face pressed: who paid most that day */
  onBuyer?: (b: Buyer) => void;
  /** the day whose release is being looked at, and the days around it */
  release?: string | null;
  split?: Around | null;
  onRelease?: (bucket: string) => void;
  height?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts | null>(null);
  const theme = useTheme();
  const [pins, setPins] = useState<Pin[]>([]);
  const [hoverPin, setHoverPin] = useState<string | null>(null);
  // Our name, faint, behind everything: a screenshot of the chart says where it came from.
  const [name, setName] = useState<{ x: number; y: number; h: number } | null>(null);
  const mark = useRef<HTMLSpanElement>(null);
  /** the levels before and after the release that is open, in the chart's own pixels */
  const [levels, setLevels] = useState<{
    x: number;
    from: number;
    to: number;
    before: number;
    after: number;
    top: number;
    base: number;
  } | null>(null);
  const draw = useRef<() => void>(() => undefined);
  const [began, setBegan] = useState<number | null>(null);
  /** It turns dark while the cursor is on it. */
  const wakeName = (e: { clientX: number; clientY: number }) => {
    const r = mark.current?.getBoundingClientRect();
    if (r)
      mark.current!.classList.toggle(
        'lit',
        e.clientX > r.left && e.clientX < r.right && e.clientY > r.top && e.clientY < r.bottom,
      );
  };
  const pick = useRef(onPickDay);
  pick.current = onPickDay;
  const theirs = data.interval === 'day' && show.visitors ? (old ?? null) : null;
  const cut = useMemo(() => {
    if (data.interval !== 'day') return 0;
    const days = data.points.map((p) => p.bucket);
    const ours = chartStart(days, since, tz);
    const first = theirs ? days.findIndex((d) => d >= theirs.days[0]![0]) : -1;
    return first < 0 ? ours : Math.min(ours, first);
  }, [data, since, tz, theirs]);
  const pts = useMemo(() => (cut ? data.points.slice(cut) : data.points), [data, cut]);
  const before = useMemo(
    () =>
      theirs
        ? laid(
            theirs,
            pts.map((p) => p.bucket),
          )
        : null,
    [theirs, pts],
  );
  const own = useMemo(
    () =>
      theirs
        ? ownFrom(
            pts.map((p) => p.bucket),
            since,
            tz,
          )
        : 0,
    [theirs, pts, since, tz],
  );
  // The day (or hour) running now isn't finished: drawn whole, every morning would look like a crash.
  const soFar = pts.length > 2 && pts[pts.length - 1]!.bucket === bucketKeyFor(Date.now(), data.interval, tz);
  const mainIsRevenue = show.revenue && !show.visitors;
  const hasMoney = pts.some((p) => p.revenue !== 0);
  // Only when there was money in these dates: behind the line (line style), or its own strip (bar style).
  const behind = mode === 'line' && show.revenue && show.visitors && hasMoney;
  const strip = mode === 'bars' && show.revenue && show.visitors && hasMoney;
  const stripH = 58;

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
    const ink = cssVar('--ink');
    // People are blue, money behind them is slate (blue when it stands alone), the period before is a grey
    // dashed line.
    const s1 = cssVar('--d1');
    const s2 = cssVar('--prev');
    const grid = cssVar('--grid');
    const muted = cssVar('--muted');
    const moneyBar = cssVar(mainIsRevenue ? '--d1' : '--d2');
    const moneyHot = cssVar(mainIsRevenue ? '--d1-strong' : '--d2-hover');
    const labels = pts.map((p) => bucketLabel(p.bucket, data.interval));
    // Nobody at all in the period before: a dashed line along the floor would compare with nothing.
    const was = data.previous?.slice(cut).map((p) => p.visitors) ?? [];
    // Beside another tool's line there is one thing to compare with, not two.
    const prev = !before && was.some((v) => v > 0) ? was : [];
    const people = pts.map((p, i) => (i < own - 1 ? null : p.visitors));
    const oldInk = cssVar('--faint');
    const area = new echarts.graphic.LinearGradient(0, 0, 0, 1, [
      { offset: 0, color: cssVar('--d1-area') },
      { offset: 1, color: 'rgba(0,0,0,0)' },
    ]);
    const bars = mode === 'bars';
    const axis = peopleAxis(
      Math.max(0, ...pts.map((p) => p.visitors), ...(bars ? [] : prev), ...(before ?? []).map((d) => d?.[0] ?? 0)),
    );
    const xBase = {
      type: 'category' as const,
      data: labels,
      boundaryGap: mainIsRevenue || strip || behind || bars,
      axisTick: { show: false },
      axisLine: { show: false },
    };
    // Money's own scale: as many steps as the people lines, so each money label sits on a line, and the
    // biggest day reaches about half way up (the people line stays the thing you read first).
    const segs = Math.max(1, Math.round(axis.max / axis.interval));
    const moneyStep = niceStep(Math.max(0, ...pts.map((p) => p.revenue)) / 0.55 / segs);
    const xLabels = { color: muted, fontSize: 14, margin: 12, hideOverlap: true };
    const series: Array<LineSeriesOption | BarSeriesOption> = [];
    if (show.visitors && bars) {
      series.push({
        type: 'bar',
        name: 'Visitors',
        data: people.map((v, i) => (soFar && i === people.length - 1 ? { value: v, itemStyle: { opacity: 0.45 } } : v)),
        barMaxWidth: 26,
        barCategoryGap: '28%',
        itemStyle: { color: s1, borderRadius: [4, 4, 0, 0] },
        emphasis: { itemStyle: { color: cssVar('--d1-strong') } },
        animationDuration: 700,
        animationEasing: 'cubicOut',
        z: 3,
      });
    } else if (show.visitors) {
      if (prev.length) {
        series.push({
          type: 'line',
          name: 'Previous period',
          data: prev,
          smooth: 0.3,
          smoothMonotone: 'x',
          symbol: 'none',
          lineStyle: { color: s2, width: 1.5, type: [4, 4] },
          emphasis: { disabled: true },
          z: 1,
        });
      }
      series.push({
        type: 'line',
        name: 'Visitors',
        data: soFar ? [...people.slice(0, -1), null] : people,
        smooth: 0.3,
        smoothMonotone: 'x',
        symbol: 'circle',
        symbolSize: 9,
        showSymbol: false,
        itemStyle: { color: s1, borderColor: cssVar('--surface'), borderWidth: 2.5 },
        lineStyle: { color: s1, width: 2.5, cap: 'round', join: 'round' },
        areaStyle: { color: area },
        emphasis: { focus: 'none', scale: true },
        z: 3,
      });
      if (soFar) {
        series.push({
          type: 'line',
          name: 'So far',
          data: people.map((v, i) => (i >= people.length - 2 ? v : null)),
          symbol: 'circle',
          symbolSize: 9,
          showSymbol: false,
          itemStyle: { color: s1, borderColor: cssVar('--surface'), borderWidth: 2.5 },
          lineStyle: { color: s1, width: 2.5, type: [0.1, 5.5], cap: 'round' },
          emphasis: { focus: 'none', scale: true },
          z: 3,
        });
      }
    }
    // A line in both styles: bars beside bars would read as one count.
    if (before && theirs) {
      series.push({
        type: 'line',
        name: theirs.name,
        data: before.map((d) => d?.[0] ?? null),
        smooth: 0.3,
        smoothMonotone: 'x',
        symbol: 'circle',
        symbolSize: 7,
        showSymbol: before.filter(Boolean).length === 1,
        itemStyle: { color: oldInk, borderColor: cssVar('--surface'), borderWidth: 2 },
        lineStyle: { color: oldInk, width: 1.5, cap: 'round', join: 'round' },
        emphasis: { focus: 'none', scale: true },
        z: bars ? 4 : 2,
      });
    }
    if (show.revenue && (strip || behind || mainIsRevenue)) {
      series.push({
        type: 'bar',
        name: 'Revenue',
        data: pts.map((p) => p.revenue),
        xAxisIndex: strip ? 1 : 0,
        yAxisIndex: strip || behind ? 1 : 0,
        barMaxWidth: bars || mainIsRevenue ? 26 : 16,
        barCategoryGap: bars || mainIsRevenue ? '28%' : '42%',
        itemStyle: { color: moneyBar, borderRadius: [4, 4, 0, 0] },
        emphasis: { itemStyle: { color: moneyHot } },
        z: 1,
      });
    }
    c.setOption(
      {
        animationDuration: 700,
        animationEasing: 'cubicOut',
        grid: strip
          ? [
              { left: 48, right: 14, top: 52, bottom: stripH + 36 },
              { left: 48, right: 14, height: stripH - 10, bottom: 28 },
            ]
          : [{ left: 48, right: behind ? 58 : 14, top: 52, bottom: 28 }],
        xAxis: strip
          ? [
              { ...xBase, gridIndex: 0, axisLabel: { show: false } },
              { ...xBase, gridIndex: 1, axisLabel: xLabels },
            ]
          : [{ ...xBase, axisLabel: xLabels }],
        yAxis: strip
          ? [
              {
                type: 'value',
                gridIndex: 0,
                min: 0,
                max: axis.max,
                interval: axis.interval,
                axisLabel: { color: muted, fontSize: 14, formatter: (v: number) => compact(v) },
                splitLine: { lineStyle: { color: grid } },
              },
              { type: 'value', gridIndex: 1, splitNumber: 1, axisLabel: { show: false }, splitLine: { show: false } },
            ]
          : [
              mainIsRevenue
                ? {
                    type: 'value',
                    splitNumber: 3,
                    axisLabel: {
                      color: muted,
                      fontSize: 14,
                      formatter: (v: number) => money(v, currency, { compact: true }),
                    },
                    splitLine: { lineStyle: { color: grid } },
                  }
                : {
                    type: 'value',
                    min: 0,
                    max: axis.max,
                    interval: axis.interval,
                    axisLabel: { color: muted, fontSize: 14, formatter: (v: number) => compact(v) },
                    splitLine: { lineStyle: { color: grid } },
                  },
              ...(behind
                ? [
                    {
                      type: 'value' as const,
                      position: 'right' as const,
                      min: 0,
                      max: moneyStep * segs,
                      interval: moneyStep,
                      axisLabel: {
                        color: muted,
                        fontSize: 14,
                        formatter: (v: number) => (v ? money(v, currency, { compact: true }) : ''),
                      },
                      splitLine: { show: false },
                    },
                  ]
                : []),
            ],
        tooltip: {
          trigger: 'axis',
          axisPointer: {
            type: 'line',
            lineStyle: { color: cssVar('--border-strong'), width: 1 },
            link: [{ xAxisIndex: 'all' }],
          },
          backgroundColor: cssVar('--raised'),
          borderColor: cssVar('--border'),
          borderWidth: 1,
          padding: [10, 12],
          transitionDuration: 0.15,
          extraCssText:
            'border-radius:12px;box-shadow:0 0 0 1px rgba(10,20,14,.04),0 14px 34px -10px rgba(0,0,0,.35);min-width:170px;',
          textStyle: {
            color: ink,
            fontSize: 14,
            fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "RankTape Sans", system-ui, sans-serif',
          },
          formatter: (items: Array<{ dataIndex: number }>) => {
            const i = items[0]?.dataIndex ?? 0;
            const p = pts[i];
            if (!p) return '';
            const row = (mark: string, name: string, value: string, sub = '') =>
              `<div style="display:flex;align-items:center;gap:8px;margin-top:5px">${mark}<span style="opacity:.65;flex:1">${name}</span><b style="font-variant-numeric:tabular-nums">${value}</b>${sub}</div>`;
            const line = `<span style="width:10px;height:3px;border-radius:2px;background:${s1}"></span>`;
            const bar = `<span style="width:8px;height:8px;border-radius:2px;background:${moneyBar}"></span>`;
            const pv = prev[i];
            const od = before?.[i];
            const mine = i >= own;
            const esc = (t: string) => t.replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);
            const grey = `<span style="width:10px;height:2px;border-radius:2px;background:${oldInk}"></span>`;
            let html = `<div style="font-weight:600">${bucketLabel(p.bucket, data.interval, true)}${soFar && i === pts.length - 1 ? '<span style="font-weight:400;opacity:.65"> · so far</span>' : ''}${!mine && od && theirs ? `<span style="font-weight:400;opacity:.65"> · ${esc(theirs.name)}</span>` : ''}</div>`;
            // A day before ours is told whole in their numbers; on a day of ours, theirs is one line under
            // it.
            if (!mine && od && theirs)
              html +=
                row(grey, 'Visitors', od[0].toLocaleString('en-US')) +
                row(
                  '<span style="width:10px"></span>',
                  theirs.views === 'actions' ? 'Actions' : 'Page views',
                  od[2].toLocaleString('en-US'),
                );
            if (show.visitors && mine)
              html += row(
                line,
                'Visitors',
                p.visitors.toLocaleString('en-US'),
                pv !== undefined
                  ? `<span style="opacity:.45;margin-left:6px">vs ${pv.toLocaleString('en-US')}</span>`
                  : '',
              );
            if (show.visitors && mine)
              html += row('<span style="width:10px"></span>', 'Page views', p.pageviews.toLocaleString('en-US'));
            if (show.revenue && (mine || p.revenue !== 0)) html += row(bar, 'Revenue', money(p.revenue, currency));
            if (mine && od && theirs) html += row(grey, esc(theirs.name), od[0].toLocaleString('en-US'));
            const sp = data.spikes?.find((s) => s.bucket === p.bucket);
            if (sp && show.visitors)
              html += `<div style="margin-top:7px;padding-top:7px;border-top:1px solid ${cssVar('--border')};opacity:.8">+${sp.extra.toLocaleString('en-US')} from <b>${sp.source}</b></div>`;
            return html;
          },
        },
        series,
      },
      true,
    );
    c.off('click');
    c.on('click', (e) => {
      const i = (e as { dataIndex: number }).dataIndex;
      const b = pts[i]?.bucket;
      // A day before ours has nothing of ours behind it to open.
      if (b && i >= own && !b.includes(' ')) pick.current?.(b);
    });

    // Pins: logos on peaks, small markers for notes. Placed after layout, and again on resize. Who paid, by
    // day: the biggest buyer's face, and how many more.
    const paidAt = new Map<string, Buyer[]>();
    if (show.revenue) for (const b of data.buyers ?? []) paidAt.set(b.bucket, [...(paidAt.get(b.bucket) ?? []), b]);
    // The name stands between the top two lines, wherever the sky there is emptiest (sky.ts).
    const placeName = (cc: echarts.ECharts, faces: Pin[]) => {
      if (!pts.length) return setName(null);
      const at = (i: number, v: number) =>
        cc.convertToPixel({ xAxisIndex: 0, yAxisIndex: 0 }, [i, v]) as [number, number];
      const left = 48;
      const right = cc.getWidth() - (behind ? 58 : 14);
      const top = 52;
      const base = at(0, 0)[1];
      const step = (base - top) / (mainIsRevenue ? 3 : segs);
      const peaks = new Set((data.spikes ?? []).map((s) => s.bucket));
      const tops = pts.map((p, i) => {
        const [x, y] = at(i, show.visitors ? p.visitors : p.revenue);
        return { x, y: y - (peaks.has(p.bucket) ? 42 : 0) };
      });
      if (show.visitors && !bars)
        prev.forEach((v, i) => i < pts.length && tops.push({ x: at(i, 0)[0], y: at(0, v)[1] }));
      before?.forEach((d, i) => d && tops.push({ x: at(i, 0)[0], y: at(0, d[0])[1] }));
      for (const f of faces) tops.push({ x: f.x, y: f.y - 8 });
      const y = top + step / 2;
      const full = Math.min(56, Math.max(26, step * 0.64));
      const [from, to] = clearSky(tops, left, right, y + full / 2);
      // A narrow stretch gets a smaller name; with no clear sky at all it stands in the middle, behind the
      // line.
      const h = Math.max(20, Math.min(full, (to - from - 24) / WORDMARK.wide));
      const half = (h * WORDMARK.wide) / 2;
      const mid = to > from ? (from + to) / 2 : (left + right) / 2;
      setName({ x: Math.min(right - half, Math.max(left + half, mid)), y, h });
    };
    const place = () => {
      const cc = chart.current;
      if (!cc) return setPins([]);
      const out: Pin[] = [];
      // The days that brought the most, at most six: a mark on every bar would say nothing.
      const faces: Pin[] = [];
      const room = Math.min(6, Math.max(3, Math.floor(cc.getWidth() / 150)));
      for (const [bucket, list] of [...paidAt].sort((a, b) => sum(b[1]) - sum(a[1]))) {
        if (faces.length >= room) break;
        const i = pts.findIndex((p) => p.bucket === bucket);
        if (i < 0) continue;
        const onMoney = strip ? { xAxisIndex: 1, yAxisIndex: 1 } : { xAxisIndex: 0, yAxisIndex: behind ? 1 : 0 };
        const [x, y] = cc.convertToPixel(onMoney, [i, pts[i]!.revenue]) as [number, number];
        if (faces.some((f) => Math.abs(f.x - x) < 24 && Math.abs(f.y - y) < 24)) continue;
        const top = [...list].sort((a, b) => b.amount - a.amount)[0]!;
        const where = top.country ? ` · ${countryName(top.country)}` : '';
        const others = list.length > 1 ? ` · and ${list.length - 1} more (${money(sum(list), currency)} in all)` : '';
        faces.push({
          key: `b:${bucket}`,
          x,
          y,
          kind: 'buyer',
          icon: null,
          text: `${titleCase(top.name)} paid ${money(top.amount, currency)} · from ${top.source}${where}${others}`,
          // Low in the chart, the card opens upwards, so the chart's edge never cuts it.
          tip: <BuyerTip top={top} list={list} currency={currency} up={y > cc.getHeight() * 0.45} />,
          buyer: top,
        });
      }
      out.push(...faces);
      placeName(cc, faces);
      setBegan(
        before && own > 0 && own < pts.length
          ? (cc.convertToPixel({ xAxisIndex: 0, yAxisIndex: 0 }, [own, 0]) as [number, number])[0]
          : null,
      );
      if (!show.visitors) return setPins(out);
      for (const s of data.spikes ?? []) {
        const i = pts.findIndex((p) => p.bucket === s.bucket);
        if (i < 0) continue;
        const [x, y] = cc.convertToPixel({ xAxisIndex: 0, yAxisIndex: 0 }, [i, pts[i]!.visitors]) as [number, number];
        out.push({
          key: `s:${s.bucket}`,
          x,
          y,
          kind: 'spike',
          icon: <DimIcon dim="source" value={s.source} size={15} />,
          text: `+${s.extra.toLocaleString('en-US')} visitors from ${s.source} (${s.share}% of the day)`,
        });
      }
      const went = new Map<string, ReleaseMark[]>();
      for (const r of data.releases ?? []) {
        const key = bucketKeyFor(r.at, data.interval, tz);
        went.set(key, [...(went.get(key) ?? []), r]);
      }
      const days = [...went]
        .map(([key, list]) => ({ key, list, i: pts.findIndex((p) => p.bucket === key) }))
        .filter((d) => d.i >= 0);
      const xs = days.map(
        (d) => (cc.convertToPixel({ xAxisIndex: 0, yAxisIndex: 0 }, [d.i, 0]) as [number, number])[0],
      );
      days.forEach(({ key, list }, k) => {
        const last = list.at(-1)!;
        // Shipped every day on a narrow screen: dots, and a picture where there is room for one. The newest
        // always has its own.
        const small = xs.some((x, j) => j > k && x - xs[k]! < 22);
        out.push({
          key: `r:${key}`,
          x: xs[k]!,
          y: 0,
          kind: 'release',
          bucket: key,
          small,
          icon:
            last.source === 'vercel' ? (
              <BrandIcon name="Vercel" size={10} />
            ) : last.source === 'github' ? (
              <BrandIcon name="GitHub" size={12} />
            ) : (
              <Icon name={last.source === 'agent' ? 'ai' : 'code'} size={11} />
            ),
          text: `${last.message}${list.length > 1 ? ` · and ${list.length - 1} more` : ''}`,
        });
      });
      for (const n of (data.notes ?? []) as Note[]) {
        const key = bucketKeyFor(n.ts, data.interval, tz);
        const i = pts.findIndex((p) => p.bucket === key);
        if (i < 0) continue;
        const [x] = cc.convertToPixel({ xAxisIndex: 0, yAxisIndex: 0 }, [i, 0]) as [number, number];
        const brand = findBrand(n.text);
        out.push({
          key: `n:${n.id}`,
          x,
          // A release on the same day keeps the line; the note stands on it.
          y: went.has(key) ? -21 : 0,
          kind: 'note',
          icon: brand ? (
            <BrandIcon name={brand} size={12} />
          ) : n.kind === 'link' ? (
            <ChannelIcon channel="referral" size={11} />
          ) : (
            <Icon name="note" size={11} />
          ),
          text: n.text,
        });
      }
      setPins(out);
      draw.current();
    };
    c.off('finished');
    c.on('finished', place);
    const t = setTimeout(place, 750);
    const ro = new ResizeObserver(() => setTimeout(place, 50));
    if (box.current) ro.observe(box.current);
    return () => {
      clearTimeout(t);
      ro.disconnect();
    };
  }, [
    data,
    cut,
    soFar,
    show.visitors,
    show.revenue,
    mode,
    theme,
    currency,
    tz,
    pts,
    mainIsRevenue,
    strip,
    behind,
    before,
    own,
    theirs,
  ]);

  useEffect(() => {
    draw.current = () => {
      const c = chart.current;
      const i = release && split ? pts.findIndex((p) => p.bucket === release) : -1;
      if (!c || i < 0 || !split || !show.visitors) return setLevels(null);
      const at = (k: number, v: number) =>
        c.convertToPixel({ xAxisIndex: 0, yAxisIndex: 0 }, [k, v]) as [number, number];
      setLevels({
        x: at(i, 0)[0],
        from: at(i - split.days, 0)[0],
        to: at(i + split.days, 0)[0],
        before: at(0, split.before)[1],
        after: at(0, split.after)[1],
        top: 40,
        base: at(0, 0)[1],
      });
    };
    draw.current();
  }, [release, split, pts, show.visitors]);

  const noteY = strip ? height - stripH - 36 : height - 28;
  return (
    <div
      ref={box}
      className="relative"
      style={{ height }}
      onMouseMove={wakeName}
      onMouseLeave={() => mark.current?.classList.remove('lit')}
    >
      {name && (
        <span ref={mark} className="chart-name" style={{ left: name.x, top: name.y }} aria-hidden>
          <Logo size={name.h} quiet />
        </span>
      )}
      {began !== null && (
        <span
          className="pointer-events-none absolute w-px bg-[var(--border-strong)]"
          style={{ left: began, top: 52, height: noteY - 52 }}
          aria-hidden
        />
      )}
      {levels && split && (
        <div key={release} className="around pointer-events-none absolute inset-0" aria-hidden>
          <span
            className="around-side"
            style={{
              left: levels.from,
              width: levels.x - levels.from,
              top: levels.before,
              height: levels.base - levels.before,
            }}
          />
          <span
            className="around-side now"
            style={{
              left: levels.x,
              width: levels.to - levels.x,
              top: levels.after,
              height: levels.base - levels.after,
            }}
          />
          <span className="around-day" style={{ left: levels.x, top: levels.top, height: levels.base - levels.top }} />
        </div>
      )}
      <div ref={el} className="absolute inset-0" />
      {levels && split && (
        <div key={`${release}:said`} className="around pointer-events-none absolute inset-0 z-[12]" aria-hidden>
          <span className="around-say tnum" style={{ left: levels.x - 8, top: levels.before - 6 }}>
            {aDay(split.before)}
          </span>
          <span
            className="around-say now tnum"
            style={{ left: Math.min(levels.x + 8, (box.current?.clientWidth ?? 9999) - 64), top: levels.after - 6 }}
          >
            {aDay(split.after)}
          </span>
        </div>
      )}
      {began !== null && (
        <span
          className="rise absolute z-10 grid h-6 w-6 -translate-x-1/2 place-items-center rounded-full bg-raised shadow-[0_0_0_1px_var(--border)]"
          style={{ left: began, top: 40 }}
          title={`RankTape began ${bucketLabel(pts[own]?.bucket ?? '', 'day')}`}
        >
          <Mark size={12} />
        </span>
      )}
      {strip && (
        <span
          className="pointer-events-none absolute left-3 grid h-5 w-5 place-items-center rounded-md bg-hover text-muted"
          style={{ bottom: 28 + (stripH - 10) / 2 - 10 }}
          title="Revenue"
        >
          <Icon name="money" size={12} />
        </span>
      )}
      {pins.map((p) =>
        p.kind === 'buyer' ? (
          <div
            key={p.key}
            className={`absolute -translate-x-1/2 -translate-y-1/2 ${hoverPin === p.key ? 'z-30' : 'z-[11]'}`}
            style={{ left: p.x, top: p.y }}
            onMouseEnter={() => setHoverPin(p.key)}
            onMouseLeave={() => setHoverPin(null)}
          >
            <span
              className={`coin rise ${onBuyer && (p.buyer?.tx || p.buyer?.s) ? 'cursor-pointer' : ''}`}
              style={{ animationDelay: '600ms' }}
              aria-label={p.text}
              role={onBuyer && (p.buyer?.tx || p.buyer?.s) ? 'button' : undefined}
              onClick={onBuyer && p.buyer && (p.buyer.tx || p.buyer.s) ? () => onBuyer(p.buyer!) : undefined}
            />
            {hoverPin === p.key && p.tip}
          </div>
        ) : p.kind === 'spike' ? (
          <div
            key={p.key}
            className="absolute z-10 -translate-x-1/2"
            style={{ left: p.x, top: Math.max(0, p.y - 40) }}
            onMouseEnter={() => setHoverPin(p.key)}
            onMouseLeave={() => setHoverPin(null)}
          >
            <span className="keycap rise h-[26px] w-[26px] rounded-[8px] bg-raised" style={{ animationDelay: '500ms' }}>
              {p.icon}
            </span>
            <span className="mx-auto block h-2.5 w-px bg-[var(--border-strong)]" />
            {hoverPin === p.key && <PinTip text={p.text} />}
          </div>
        ) : p.kind === 'release' ? (
          <button
            key={p.key}
            type="button"
            className={`went ${p.small ? 'small' : ''} ${hoverPin === p.key ? 'z-30' : 'z-10'}`}
            style={{ left: p.x, top: noteY - 14 }}
            aria-label={`Went live: ${p.text}`}
            aria-pressed={release === p.bucket}
            disabled={!onRelease}
            onClick={() => onRelease?.(p.bucket!)}
            onMouseEnter={() => setHoverPin(p.key)}
            onMouseLeave={() => setHoverPin(null)}
          >
            <span>{!p.small && p.icon}</span>
            {hoverPin === p.key && <PinTip text={p.text} below={false} />}
          </button>
        ) : (
          <div
            key={p.key}
            className="absolute z-10 -translate-x-1/2"
            style={{ left: p.x, top: noteY - 9 + p.y }}
            onMouseEnter={() => setHoverPin(p.key)}
            onMouseLeave={() => setHoverPin(null)}
          >
            <span className="grid h-[18px] w-[18px] place-items-center rounded-full bg-raised text-ink-2">
              {p.icon}
            </span>
            {hoverPin === p.key && <PinTip text={p.text} below={false} />}
          </div>
        ),
      )}
    </div>
  );
}

/** Who paid: their face, name and amount, then where they came from; and how many more paid that day. */
function BuyerTip({ top, list, currency, up }: { top: Buyer; list: Buyer[]; currency: string; up: boolean }) {
  return (
    <div
      className={`pop pointer-events-none absolute left-1/2 z-20 w-max max-w-[280px] -translate-x-1/2 px-3.5 py-3 text-left ${up ? 'bottom-full mb-2.5' : 'top-full mt-2.5'}`}
    >
      <div className="flex items-center gap-2.5">
        <Face seed={top.f} size={34} />
        <div className="min-w-0">
          <div className="truncate text-[16px] font-semibold tracking-[-0.01em]">{titleCase(top.name)}</div>
          <div className="text-[15px] text-muted">
            paid <b className="tnum font-semibold text-ink">{money(top.amount, currency)}</b>
          </div>
        </div>
      </div>
      <div className="mt-2.5 flex items-center gap-1.5 text-[15px] text-ink-2">
        <DimIcon dim="source" value={top.source === 'Direct' ? '' : top.source} size={15} />
        <span className="truncate">{top.source}</span>
        {top.country && (
          <>
            <span className="text-faint">·</span>
            <Flag code={top.country} size={15} round />
            <span className="truncate">{countryName(top.country)}</span>
          </>
        )}
      </div>
      {list.length > 1 && (
        <div className="mt-1.5 text-[15px] text-muted">
          +{list.length - 1} more that day · <b className="tnum font-semibold text-ink">{money(sum(list), currency)}</b>{' '}
          in all
        </div>
      )}
    </div>
  );
}

function sum(list: Buyer[]): number {
  return list.reduce((n, b) => n + b.amount, 0);
}

function PinTip({ text, below = true }: { text: string; below?: boolean }) {
  return (
    <div
      className={`pop pointer-events-none absolute left-1/2 z-20 w-max max-w-[240px] -translate-x-1/2 px-2.5 py-1.5 text-xs ${below ? 'top-full mt-1' : 'bottom-full mb-1.5'}`}
    >
      {text}
    </div>
  );
}
