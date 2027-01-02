import type { DailyData } from './daily';

/** A believable day for a small SaaS that sells, for previews and tests. Never sent to anyone. */
export function sampleDay(over: Partial<DailyData> = {}): DailyData {
  const days = Array.from({ length: 30 }, (_, i) => {
    const date = new Date(Date.UTC(2026, 10, 20 + i));
    const weekend = [0, 6].includes(date.getUTCDay());
    const visitors = Math.round((weekend ? 820 : 1180) + 260 * Math.sin(i / 4) + (i === 17 ? 1350 : 0) + i * 9);
    return {
      day: date.toISOString().slice(0, 10),
      visitors,
      revenue: i % 3 === 1 ? 0 : Math.round(visitors * (0.18 + (i % 5) * 0.06)),
    };
  });
  const last = days[29]!;
  return {
    domain: 'clipfen.com',
    currency: 'USD',
    dateLabel: 'Saturday, 20 December 2026',
    url: 'https://app.ranktape.com/?site=clipfen.com&view=overview',
    now: {
      visitors: last.visitors,
      pageviews: 3920,
      revenue: last.revenue,
      orders: 11,
      customers: 9,
      conversion_rate: 0.8,
      avg_engaged_s: 74,
      bounce_rate: 41,
    },
    before: {
      visitors: 1105,
      pageviews: 3410,
      revenue: 310,
      orders: 6,
      customers: 6,
      conversion_rate: 0.5,
      avg_engaged_s: 69,
      bounce_rate: 43,
    },
    days,
    sources: [
      { name: 'Google', visitors: 512, revenue: 214 },
      { name: 'Direct', visitors: 301, revenue: 96 },
      { name: 'ChatGPT', visitors: 118, revenue: 88 },
      { name: 'news.ycombinator.com', visitors: 97, revenue: 0 },
      { name: 'Reddit', visitors: 61, revenue: 22 },
    ],
    pages: [
      { name: '/', visitors: 702 },
      { name: '/pricing', visitors: 288 },
      { name: '/blog/how-we-cut-our-video-editing-time-in-half-with-ai', visitors: 214 },
      { name: '/features/auto-captions', visitors: 133 },
      { name: '/signup', visitors: 96 },
    ],
    ai: {
      visitors: 143,
      before: 96,
      engines: [
        { name: 'ChatGPT', visitors: 118 },
        { name: 'Perplexity', visitors: 17 },
        { name: 'Claude', visitors: 8 },
      ],
    },
    insight: {
      title: 'AI search visitors buy 3.1× more often than the rest',
      text: 'Get cited more often: publish clear comparison and FAQ pages, add an llms.txt file, and make sure AI crawlers are not blocked in robots.txt.',
    },
    ...over,
  };
}
