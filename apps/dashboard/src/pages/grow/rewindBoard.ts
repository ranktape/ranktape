/** Where things stand on Rewind's board. Drawn by Rewind.tsx; the words are in packages/shared/src/rewind.ts. */

/**
 * The last age on the board: some way past yours, so what comes next is in sight, and never past the oldest
 * of them.
 */
export function reach(yours: number, theirs: number[]): number {
  const oldest = Math.max(0, ...theirs);
  const want = Math.max(24, yours + 18, Math.round(yours * 1.4));
  return Math.max(yours + 3, Math.min(want, Math.max(24, oldest)));
}

/**
 * Where an age stands: whatever was there from the start has room of its own at the left (--rw-start wide),
 * and the months share the rest.
 */
export const place = (age: number, end: number, push = 0): string => {
  const f = Math.min(1, Math.max(0, age / end));
  return `calc(var(--rw-start) + (100% - var(--rw-start)) * ${f.toFixed(4)}${push ? ` ${push < 0 ? '-' : '+'} ${Math.abs(push)}px` : ''})`;
};

/** A place for each face, in the order given (youngest first): side by side where they'd stand on one another. */
export function seats(ages: number[], end: number): string[] {
  const starts = ages.filter((a) => a === 0).length;
  // Three stand apart; more of them move closer together. Whoever came later than the board reaches stands at
  // its end, one behind another, towards the left.
  let late = ages.filter((a) => a >= end).length;
  const step = starts > 1 ? Math.min(24, 72 / (starts - 1)) : 0;
  let k = 0;
  let last = -99;
  let run = 0;
  return ages.map((age) => {
    if (age === 0) return `${(k++ * step).toFixed(1)}px`;
    if (age >= end) return place(end, end, -15 * --late);
    // Within a month and a half of the one before: a little to its right, not on top of it.
    run = age - last <= end / 24 ? run + 1 : 0;
    last = age;
    return place(age, end, Math.min(run, 5) * 15);
  });
}
