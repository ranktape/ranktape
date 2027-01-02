import { expect, test } from 'bun:test';
import { jobForSpare, spareSays } from './addresses';

test('a spare address is only called a trouble when Google may list it', () => {
  const at = (tells: '' | 'points' | 'hidden' | 'open', found = 0) => spareSays('twoovens.com', { tells, found });
  expect(at('points', 9)).toEqual({ says: 'Tells Google to list twoovens.com', ok: true });
  expect(at('hidden')).toEqual({ says: 'Stays out of Google, as it should', ok: true });
  expect(at('open')).toEqual({ says: 'Google may list this one instead of twoovens.com', ok: false });
  expect(at('open', 1)).toEqual({ says: '1 visit from Google or AI came here, not to twoovens.com', ok: false });
  // Not looked at yet: nothing is said.
  expect(at('')).toEqual({ says: '', ok: true });
});

test('the job names both addresses and asks before it goes live', () => {
  const job = jobForSpare('twoovens.com', 'two-ovens.lovable.app');
  expect(job).toContain('href="https://twoovens.com/the-same-path"');
  expect(job).toContain('two-ovens.lovable.app');
  expect(job).toContain('before you deploy');
});
