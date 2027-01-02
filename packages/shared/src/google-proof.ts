import { guideFor, type GuideStep } from './install-guides';

/**
 * Showing Google that a website is yours, said for the very place it was built with. It is one line in the
 * same spot where the RankTape line went, so whoever added that one has done it before.
 *
 * Google's checker reads the page as it is sent and runs no scripts, so a tag added by a script (ours, or Tag
 * Manager's) doesn't count: the line has to be in the page itself.
 */
export interface ProofWay {
  platform: string;
  name: string;
  /** the brand logo's name in the dashboard */
  logo: string;
  /** what goes on the site; null when the RankTape plugin shows it by itself */
  paste: string | null;
  steps: GuideStep[];
  /** the whole request for an AI that has the site's code; it needs nothing else, not even RankTape */
  ask: string;
}

export const proofTag = (content: string): string => `<meta name="google-site-verification" content="${content}" />`;

export const proofAsk = (content: string): string =>
  `Add this tag inside the <head> of the home page (index.html, or the root layout every page shares), exactly as written:\n\n${proofTag(content)}\n\nIt has to be in the HTML the server sends, not added later by a script: Google's checker runs no JavaScript. In Next.js that is verification: { google: '${content}' } inside the exported metadata of app/layout.tsx. Change nothing else, then publish.`;

/** The builders whose own place for it differs from where a script goes. */
const OWN: Record<string, (content: string) => Pick<ProofWay, 'paste' | 'steps'>> = {
  nextjs: (content) => ({
    paste: `verification: { google: '${content}' },`,
    steps: [
      { text: 'Open `app/layout.tsx`' },
      { text: 'Paste it inside `export const metadata = { … }`' },
      { text: 'Publish or deploy your site the way you usually do' },
    ],
  }),
  wix: (content) => ({
    paste: proofTag(content),
    steps: [
      {
        text: 'SEO dashboard → Site Verification → Google Search Console',
        open: { href: 'https://manage.wix.com', label: 'Open Wix' },
      },
      { text: 'Paste it, then Save' },
      { text: 'Publish' },
    ],
  }),
};

export function proofWay(platform: string | null | undefined, content: string, domain: string): ProofWay {
  // Tag Manager adds its tags with a script, which Google's checker doesn't run.
  const g = guideFor(platform === 'gtm' ? null : platform);
  const way: ProofWay = {
    platform: g.id,
    name: g.name,
    logo: g.logo,
    paste: g.plugin ? null : proofTag(content),
    steps: g.steps(domain),
    ask: proofAsk(content),
    ...OWN[g.id]?.(content),
  };
  // The plugin answers for Google's file itself, from 0.6.0 on. An older one is replaced by uploading the new
  // one.
  if (g.plugin)
    way.steps = [
      { text: 'Get the newest plugin', open: { href: '/downloads/ranktape-wordpress.zip', label: 'Download' } },
      ...way.steps.slice(1, 2),
      { text: 'Choose the file, Install Now. If it asks, press Replace current with uploaded' },
    ];
  return way;
}
