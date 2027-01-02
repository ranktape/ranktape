import { describe, expect, test } from 'bun:test';
import { Glob } from 'bun';
import { join } from 'node:path';

// Money means one thing on every screen (money.ts).
const HAND_WRITTEN = [
  { re: /type = 'revenue' AND revenue\s*[<>]/, use: 'SALE, REFUND or NEW_SALE' },
  { re: /sumIf\(revenue, type = 'revenue'\)/, use: 'NET_REVENUE' },
  { re: /countIf\(type = 'revenue'\) AS (orders|sales)/, use: 'countIf(${SALE})' },
  { re: /uniqIf\(visitor_id, type = 'revenue'\)/, use: 'uniqIf(visitor_id, ${SALE}) or ${NEW_SALE}' },
  { re: /payments >= 2|total - refunds <= 0/, use: 'STAYED or REFUNDED_ALL' },
];

describe('money has one definition', () => {
  test('no report writes its own money rule', async () => {
    const src = join(import.meta.dir, '..');
    const found: string[] = [];
    for await (const file of new Glob('**/*.ts').scan(src)) {
      if (file.endsWith('.test.ts') || file === 'analytics/money.ts') continue;
      const lines = (await Bun.file(join(src, file)).text()).split('\n');
      lines.forEach((line, i) => {
        for (const h of HAND_WRITTEN)
          if (h.re.test(line)) found.push(`${file}:${i + 1} use ${h.use} from analytics/money.ts`);
      });
    }
    expect(found).toEqual([]);
  });
});
