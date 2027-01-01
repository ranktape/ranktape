export const FOUND_EVENTS = {
  checkout: 'Checkout opened',
  signup: 'Sign-up form sent',
  login: 'Log-in form sent',
  email: 'Email form sent',
  contact: 'Contact form sent',
} as const;
export type FoundKind = keyof typeof FOUND_EVENTS;

export const CONTINUED = 'Continued with ';

export interface FormLook {
  passwords: number;
  fresh: boolean;
  email: boolean;
  message: boolean;
  other: boolean;
  button: string;
  where: string;
}

const UP = /sign.?up|regist|creat\w* .{0,14}account|get.?started|start .{0,12}(free|trial)|try .{0,8}free/i;
const IN = /log.?in|sign.?in/i;
const LIST = /subscri|newsletter|wait.?list|notify|early.?access|updates|join/i;
const RESET = /reset|forgot|change.?password|new.?password/i;

export function formKind(f: FormLook): Exclude<FoundKind, 'checkout'> | null {
  if (f.other) return null;
  const says = (re: RegExp, not: RegExp) => re.test(f.button) || (re.test(f.where) && !not.test(f.button));
  if (f.passwords) {
    if (RESET.test(f.button) || (RESET.test(f.where) && !UP.test(f.button))) return null;
    return f.passwords > 1 || f.fresh || says(UP, IN) ? 'signup' : 'login';
  }
  if (!f.email) return null;
  if (f.message) return 'contact';
  if (RESET.test(f.button) || RESET.test(f.where)) return null;
  if (LIST.test(f.button)) return 'email';
  return says(UP, IN) ? 'signup' : says(IN, UP) ? 'login' : 'email';
}

export interface Leaving {
  kind: 'pay' | 'account';
  who: string;
  id?: string;
}

const PAY: Array<[RegExp, string]> = [
  [/^https:\/\/[^/]+\/(?:c\/|g\/)?pay\/(cs_(?:live|test)_\w+)/, 'Stripe'],
  [/^https:\/\/buy\.stripe\.com\/\w/, 'Stripe'],
  [/^https:\/\/(?:test\.)?checkout\.dodopayments\.com\/(?:session\/(cks_\w+)|buy\/)/, 'Dodo Payments'],
  [/^https:\/\/(?:buy\.|sandbox\.|sandbox-buy\.)?polar\.sh\/(?:checkout\/|polar_c)/, 'Polar'],
  [/^https:\/\/[\w-]+\.lemonsqueezy\.com\/(?:checkout|buy)\//, 'Lemon Squeezy'],
  [/^https:\/\/(?:rzp\.io|pages\.razorpay\.com)\/\w/, 'Razorpay'],
  [/^https:\/\/(?:www\.)?paypal\.com\/(?:checkoutnow|ncp\/payment)/, 'PayPal'],
  [/^https:\/\/[\w-]+\.gumroad\.com\/(?:l\/|checkout)/, 'Gumroad'],
];

const NAMES: Record<string, string> = {
  google: 'Google',
  github: 'GitHub',
  apple: 'Apple',
  microsoft: 'Microsoft',
  azure: 'Microsoft',
  facebook: 'Facebook',
  discord: 'Discord',
  twitter: 'X',
  x: 'X',
  linkedin: 'LinkedIn',
  linkedin_oidc: 'LinkedIn',
  gitlab: 'GitLab',
  slack: 'Slack',
  slack_oidc: 'Slack',
  notion: 'Notion',
  figma: 'Figma',
  spotify: 'Spotify',
  twitch: 'Twitch',
};

const ACCOUNT: RegExp[] = [
  /^https:\/\/accounts\.(google)\.com\/(?:o\/oauth2|signin|v3\/signin)/,
  /^https:\/\/(github)\.com\/login\/oauth/,
  /^https:\/\/appleid\.(apple)\.com\/auth/,
  /^https:\/\/login\.(microsoft)online\.com\//,
  /^https:\/\/(?:www\.)?(facebook)\.com\/(?:v[\d.]+\/)?dialog\/oauth/,
  /^https:\/\/(discord)\.com\/(?:api\/)?oauth2/,
  /^https:\/\/(?:twitter|(x))\.com\/i\/oauth2?/,
  /^https:\/\/www\.(linkedin)\.com\/oauth/,
  /^https:\/\/[^/]+\/auth\/v1\/authorize\?(?:.*&)?provider=(\w+)/,
  /^https:\/\/[^/]+\/__\/auth\/handler\?(?:.*&)?providerId=(\w+)/,
];

export function leavingFor(url: string): Leaving | null {
  for (const [re, who] of PAY) {
    const m = re.exec(url);
    if (m) return m[1] ? { kind: 'pay', who, id: m[1] } : { kind: 'pay', who };
  }
  for (const re of ACCOUNT) {
    const m = re.exec(url);
    if (m) return { kind: 'account', who: NAMES[(m[1] ?? 'x').toLowerCase()] ?? m[1]! };
  }
  return null;
}
