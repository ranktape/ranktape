export type InstallPlatform =
  | 'html'
  | 'nextjs'
  | 'wordpress'
  | 'shopify'
  | 'webflow'
  | 'framer'
  | 'wix'
  | 'squarespace'
  | 'gtm'
  | 'lovable'
  | 'bolt'
  | 'replit';

export interface GuideStep {
  text: string;
  open?: { href: string; label: string };
}

export interface InstallGuide {
  id: InstallPlatform;
  name: string;
  logo: string;
  builder?: boolean;
  plugin?: boolean;
  steps: (domain: string) => GuideStep[];
  note?: string;
}

export const builderAsk = (tag: string): string =>
  `Add this script tag inside the <head> of index.html (or the root layout every page shares), exactly as written, so it loads on every page. Change nothing else.\n\n${tag}`;

const DEPLOY = 'Publish or deploy your site the way you usually do';

export const GUIDES: InstallGuide[] = [
  {
    id: 'html',
    name: 'In your code',
    logo: 'HTML',
    steps: () => [
      { text: 'Paste it inside `<head>`, in the file every page shares (often `index.html`)' },
      { text: DEPLOY },
    ],
  },
  {
    id: 'nextjs',
    name: 'Next.js',
    logo: 'Next.js',
    steps: () => [{ text: 'Open `app/layout.tsx`' }, { text: 'Paste it inside `<body>`' }, { text: DEPLOY }],
  },
  {
    id: 'lovable',
    name: 'Lovable',
    logo: 'Lovable',
    builder: true,
    steps: () => [
      { text: "Copy the request and paste it into Lovable's chat" },
      { text: 'Press Publish, top right, so the live site gets it' },
    ],
    note: 'Visits count on your live address, not in the preview.',
  },
  {
    id: 'bolt',
    name: 'Bolt',
    logo: 'Bolt',
    builder: true,
    steps: () => [
      { text: "Copy the request and paste it into Bolt's chat" },
      { text: 'Open the Publish menu and press Update' },
    ],
    note: 'Bolt only puts changes on your live site when you press Update.',
  },
  {
    id: 'replit',
    name: 'Replit',
    logo: 'Replit',
    builder: true,
    steps: () => [
      { text: "Copy the request and paste it into Replit Agent's chat" },
      { text: 'Publish again, so the live site gets it' },
    ],
  },
  {
    id: 'wordpress',
    name: 'WordPress',
    logo: 'WordPress',
    plugin: true,
    steps: (d) => [
      { text: 'Download the plugin' },
      {
        text: 'Plugins → Add New Plugin → Upload Plugin',
        open: { href: `https://${d}/wp-admin/plugin-install.php?tab=upload`, label: 'Open WordPress' },
      },
      { text: 'Choose the file, Install Now, then Activate' },
      { text: 'Open your website in a private window' },
    ],
    note: "Visits by your site's admins don't count.",
  },
  {
    id: 'shopify',
    name: 'Shopify',
    logo: 'Shopify',
    steps: () => [
      {
        text: 'Online Store → Themes → ⋯ → Edit code',
        open: { href: 'https://admin.shopify.com', label: 'Open Shopify' },
      },
      { text: 'Open `theme.liquid` and paste it just before `</head>`' },
      { text: 'Save' },
    ],
  },
  {
    id: 'webflow',
    name: 'Webflow',
    logo: 'Webflow',
    steps: () => [
      { text: 'Site settings → Custom code', open: { href: 'https://webflow.com/dashboard', label: 'Open Webflow' } },
      { text: 'Paste it in Head code, then Save' },
      { text: 'Publish' },
    ],
    note: 'Custom code needs a paid Webflow site plan.',
  },
  {
    id: 'framer',
    name: 'Framer',
    logo: 'Framer',
    steps: () => [
      { text: 'Site Settings → Custom Code', open: { href: 'https://framer.com/projects', label: 'Open Framer' } },
      { text: 'Paste it in End of `<head>` tag' },
      { text: 'Publish' },
    ],
  },
  {
    id: 'wix',
    name: 'Wix',
    logo: 'Wix',
    steps: () => [
      { text: 'Settings → Custom Code → Add Custom Code', open: { href: 'https://manage.wix.com', label: 'Open Wix' } },
      { text: 'Paste it. All pages, Load code once, Head' },
      { text: 'Apply' },
    ],
    note: 'Wix runs custom code only on a Premium plan with your own domain.',
  },
  {
    id: 'squarespace',
    name: 'Squarespace',
    logo: 'Squarespace',
    steps: () => [
      {
        text: 'Settings → Advanced → Code Injection',
        open: { href: 'https://account.squarespace.com', label: 'Open Squarespace' },
      },
      { text: 'Paste it in Header, then Save' },
    ],
  },
  {
    id: 'gtm',
    name: 'Tag Manager',
    logo: 'Google Tag Manager',
    steps: () => [
      { text: 'Tags → New → Custom HTML', open: { href: 'https://tagmanager.google.com', label: 'Open Tag Manager' } },
      { text: 'Paste it. Trigger: All Pages. Save' },
      { text: 'Submit, then Publish' },
    ],
  },
];

export const guideFor = (platform?: string | null): InstallGuide => GUIDES.find((g) => g.id === platform) ?? GUIDES[0]!;

export const TAG_FILE = '/tape.js';
export const OUR_TAG = /\/(?:tape|js\/omh)\.js\b/;

export function tagFor(platform: InstallPlatform, tag: string, attribution = false): string {
  const t = attribution ? tag.replace('></script>', ' data-attribution="true"></script>') : tag;
  if (platform !== 'nextjs') return t;
  const attrs = t.replace(/^<script\s+(defer\s+)?/, '').replace(/><\/script>$/, '');
  return `import Script from 'next/script';\n\n// in app/layout.tsx, inside <body>\n<Script ${attrs} strategy="afterInteractive" />`;
}

export const stepsText = (g: InstallGuide, domain: string): string =>
  g
    .steps(domain)
    .map((s, i) => `${i + 1}. ${s.text}${s.open ? ` (${s.open.href})` : ''}`)
    .join('\n');
