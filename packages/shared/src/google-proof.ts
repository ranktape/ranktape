import { guideFor, type GuideStep } from './install-guides';

export interface ProofWay {
  platform: string;
  name: string;
  logo: string;
  paste: string | null;
  steps: GuideStep[];
  ask: string;
}

export const proofTag = (content: string): string => `<meta name="google-site-verification" content="${content}" />`;

export const proofAsk = (content: string): string =>
  `Add this tag inside the <head> of the home page (index.html, or the root layout every page shares), exactly as written:\n\n${proofTag(content)}\n\nIt has to be in the HTML the server sends, not added later by a script: Google's checker runs no JavaScript. In Next.js that is verification: { google: '${content}' } inside the exported metadata of app/layout.tsx. Change nothing else, then publish.`;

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
  if (g.plugin)
    way.steps = [
      { text: 'Get the newest plugin', open: { href: '/downloads/ranktape-wordpress.zip', label: 'Download' } },
      ...way.steps.slice(1, 2),
      { text: 'Choose the file, Install Now. If it asks, press Replace current with uploaded' },
    ];
  return way;
}
