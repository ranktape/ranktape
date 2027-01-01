const SELLS =
  /\bpick (a|it|the)\b.*\b(plan|size|settings)\b|\bpick a (plan|size|bigger)|\bbigger (plan|size)\b|\bpayment method\b|[?&]tab=billing\b|\bcarries \d+: pick\b/i;

export function unsold(said: string): string {
  if (!SELLS.test(said)) return said;
  const kept = said
    .split(/(?<=[.!?])\s+/)
    .filter((s) => !SELLS.test(s))
    .join(' ');
  return `${kept || 'This is not in the plan.'} The owner finds the plan in RankTape, under Settings.`;
}
