export function reach(yours: number, theirs: number[]): number {
  const oldest = Math.max(0, ...theirs);
  const want = Math.max(24, yours + 18, Math.round(yours * 1.4));
  return Math.max(yours + 3, Math.min(want, Math.max(24, oldest)));
}

export const place = (age: number, end: number, push = 0): string => {
  const f = Math.min(1, Math.max(0, age / end));
  return `calc(var(--rw-start) + (100% - var(--rw-start)) * ${f.toFixed(4)}${push ? ` ${push < 0 ? '-' : '+'} ${Math.abs(push)}px` : ''})`;
};

export function seats(ages: number[], end: number): string[] {
  const starts = ages.filter((a) => a === 0).length;
  let late = ages.filter((a) => a >= end).length;
  const step = starts > 1 ? Math.min(24, 72 / (starts - 1)) : 0;
  let k = 0;
  let last = -99;
  let run = 0;
  return ages.map((age) => {
    if (age === 0) return `${(k++ * step).toFixed(1)}px`;
    if (age >= end) return place(end, end, -15 * --late);
    run = age - last <= end / 24 ? run + 1 : 0;
    last = age;
    return place(age, end, Math.min(run, 5) * 15);
  });
}
