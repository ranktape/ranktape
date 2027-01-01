import { describe, expect, test } from 'bun:test';
import { averageMove, countMove, dayLine, moneyMove, shareMove } from './dayline';

const t = (visitors: number, revenue = 0, orders = 0) => ({ visitors, revenue, orders });

describe('the dashboard in one sentence', () => {
  test('a wobble is not a change', () => {
    expect(countMove(102, 100)).toBe('same');
    expect(countMove(12, 18)).toBe('same');
    expect(countMove(1040, 1000)).toBe('same');
    expect(countMove(1300, 1000)).toBe('up');
    expect(countMove(700, 1000)).toBe('down');
  });

  test('money is judged by how many sales are behind it', () => {
    expect(moneyMove(t(0, 3597, 64), t(0, 3868, 68))).toBe('same');
    expect(moneyMove(t(0, 93_000, 6400), t(0, 100_000, 6800))).toBe('down');
    expect(moneyMove(t(0, 300, 2), t(0, 100, 1))).toBe('same');
    expect(moneyMove(t(0), t(0))).toBe('none');
    expect(moneyMove(t(0, 900, 30), t(0))).toBe('up');
  });

  test('shares and averages need enough people behind them too', () => {
    expect(shareMove(2.9, 2210, 2.4, 2380)).toBe('same');
    expect(shareMove(2.9, 221_000, 2.4, 238_000)).toBe('up');
    expect(shareMove(51, 2351, 60, 2400)).toBe('down');
    expect(shareMove(0, 100, 0, 100)).toBe('same');
    expect(shareMove(5, 0, 0, 0)).toBe('same');
    expect(averageMove(40, 100, 50, 100)).toBe('same');
    expect(averageMove(40, 2000, 50, 2000)).toBe('down');
    expect(averageMove(0, 2000, 50, 2000)).toBe('same');
  });

  test('it says it the way a person would', () => {
    expect(dayLine(t(700, 3597, 64), t(1000, 3868, 68), '7d')).toBe(
      'Fewer visitors, about the same money as the week before.',
    );
    expect(dayLine(t(1300, 9000, 300), t(1000, 5000, 150), '30d')).toBe(
      'More visitors and more money than four weeks earlier.',
    );
    expect(dayLine(t(1300, 3000, 150), t(1000, 9000, 300), 'yesterday')).toBe(
      'More visitors, but less money than the day before.',
    );
    expect(dayLine(t(700, 9000, 300), t(1000, 3000, 150), '7d')).toBe(
      'Fewer visitors, but more money than the week before.',
    );
    expect(dayLine(t(1000, 9000, 300), t(1001, 3000, 150), '7d')).toBe(
      'More money than the week before, from about as many visitors.',
    );
    expect(dayLine(t(1000), t(1001), 'lastmonth')).toBe('About as many visitors as the month before.');
    expect(dayLine(t(1300), t(1000), '7d')).toBe('More visitors than the week before.');
  });

  test('it stays quiet, or says it does not know, when there is nothing to say', () => {
    expect(dayLine(t(0), t(100), '7d')).toBeNull();
    expect(dayLine(t(5), t(0), '7d')).toContain('Nothing to compare with');
    expect(dayLine(t(9), t(14), '7d')).toContain('Too few');
  });
});
