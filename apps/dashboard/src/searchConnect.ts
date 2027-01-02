/**
 * What the person reads after coming back from Google's consent screen. The address carries only codes:
 * anyone can write an address, so a word that came in one is never shown, and an unknown code shows nothing.
 */
type Tone = 'good' | 'bad' | 'info';

const CONNECT_RESULT: Record<string, [string, Tone]> = {
  gsc: ['Search Console connected. Importing the last 90 days…', 'good'],
  'gsc-choose': ['Connected. Now pick which property to use.', 'info'],
  'gsc-permission': ['Google did not share Search Console access. Try again and tick the Search Console box.', 'bad'],
  'gsc-retry': ['Google did not give lasting access. Please connect again.', 'bad'],
  'gsc-failed': ['Could not read your Search Console properties. Try again in a minute.', 'bad'],
  forbidden: ['Only admins can connect Search Console.', 'bad'],
};

/** Why Google said no, from the code the server sends back (server gsc.ts googleWhy). */
const GOOGLE_WHY: Record<string, string> = {
  slow: 'Google took too long to answer',
  signin: 'Google did not accept the sign-in',
  refused: 'Google refused access to Search Console',
  busy: 'Google asked us to slow down',
  google: 'Google had a problem on its side',
  answer: 'Google answered with an error',
  unreachable: "Google couldn't be reached",
};

export function connectMessage(result: string, why?: string): [string, Tone] | null {
  if (!Object.hasOwn(CONNECT_RESULT, result)) return null;
  const [text, tone] = CONNECT_RESULT[result]!;
  const reason = why && Object.hasOwn(GOOGLE_WHY, why) ? GOOGLE_WHY[why] : undefined;
  if (result === 'gsc-failed' && reason)
    return [`Could not read your Search Console properties: ${reason}. Try again in a minute.`, tone];
  return [text, tone];
}

/**
 * "Bring my sites from Google" (server gsc/bring.ts): what came, and what didn't fit, from codes and counts
 * only.
 */
const count = (v: string | undefined) => {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 10_000) : 0;
};
const sites = (n: number) => `${n} site${n === 1 ? '' : 's'}`;

export function broughtMessage(p: Record<string, string | undefined>): [string, Tone] | null {
  const b = p.brought;
  if (b === undefined) return null;
  if (b === 'none')
    return [
      "Your Google account has no sites in Search Console yet. Type your website and we'll add it to Google for you.",
      'info',
    ];
  if (b === 'permission')
    return ['Google did not share Search Console. Try again and tick the Search Console box.', 'bad'];
  if (b === 'retry') return ['Google did not give lasting access. Please try again.', 'bad'];
  if (b === 'forbidden') return ['That answer from Google was for another sign-in. Please try again.', 'bad'];
  if (b === 'failed') {
    const reason = p.why && Object.hasOwn(GOOGLE_WHY, p.why) ? `: ${GOOGLE_WHY[p.why]}` : '';
    return [`Could not read your Search Console sites${reason}. Try again in a minute.`, 'bad'];
  }
  const added = count(b);
  if (!added && b !== '0') return null;
  const left = [
    count(p.taken) && `${sites(count(p.taken))} already in another account`,
    count(p.proof) &&
      (count(p.proof) === 1
        ? "1 site needs proof it's yours first"
        : `${sites(count(p.proof))} need proof they're yours first`),
    count(p.other) && `${sites(count(p.other))} couldn't be added`,
  ].filter(Boolean);
  const rest = left.length ? ` ${left.join(', ')}.` : '';
  if (!added) return [`Nothing was added from Google.${rest}`, 'bad'];
  return [`Added ${sites(added)} from Google. The last 90 days of searches are coming in.${rest}`, 'good'];
}

/** The address words this message reads, taken off once it is shown. */
export const BROUGHT_PARAMS = ['brought', 'taken', 'proof', 'other', 'why'] as const;
