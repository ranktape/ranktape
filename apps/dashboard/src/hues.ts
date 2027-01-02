/**
 * One colour for each way people arrive, the same on every screen (styles.css says why these). Paid is a
 * lighter shade of the same place. Grey is for what we can't name: a typed address, other sites, the rest.
 */
const light = (v: string) => `color-mix(in srgb, var(${v}) 52%, var(--surface))`;
const HUES: Record<string, string> = {
  organic_search: 'var(--c-search)',
  paid_search: light('--c-search'),
  ai_search: 'var(--c-ai)',
  organic_social: 'var(--c-social)',
  paid_social: light('--c-social'),
  email: 'var(--c-mail)',
  direct: 'var(--c-direct)',
};
export const channelHue = (channel: string): string => HUES[channel] ?? 'var(--c-rest)';
