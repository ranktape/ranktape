/**
 * What the tag finds by itself, with nothing set up: a sign-up form that went through, somebody leaving for
 * the checkout. Other tools ask the owner to write an event for each of these. The names are read as they
 * are, on every screen and by every AI, so they say only what was seen: "form sent", not "signed up".
 *
 * Kept in one place because the tag writes them and the server makes goals of them
 * (apps/server/src/analytics/found.ts).
 */
export const FOUND_EVENTS = {
  checkout: 'Checkout opened',
  signup: 'Sign-up form sent',
  login: 'Log-in form sent',
  email: 'Email form sent',
  contact: 'Contact form sent',
} as const;
export type FoundKind = keyof typeof FOUND_EVENTS;

/** "Continued with Google": whether they were new or came back, nobody can tell from the button. */
export const CONTINUED = 'Continued with ';

export interface FormLook {
  /** password fields, and whether one asks for a new password */
  passwords: number;
  fresh: boolean;
  email: boolean;
  /** a box for a message, or a phone number beside the email */
  message: boolean;
  /** a card number, a search box, a one-time code: never looked at */
  other: boolean;
  /** the words on the button, and where the form sends and stands (never anything typed) */
  button: string;
  where: string;
}

const UP = /sign.?up|regist|creat\w* .{0,14}account|get.?started|start .{0,12}(free|trial)|try .{0,8}free/i;
const IN = /log.?in|sign.?in/i;
const LIST = /subscri|newsletter|wait.?list|notify|early.?access|updates|join/i;
const RESET = /reset|forgot|change.?password|new.?password/i;

/** Which form this is, from its fields and its button. Null: not one we count. */
export function formKind(f: FormLook): Exclude<FoundKind, 'checkout'> | null {
  if (f.other) return null;
  // The button is the surest: "/login" often holds a sign-up form too.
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
  /** "Stripe", "Google" */
  who: string;
  /** the checkout's own number, which the payment company says again when the money arrives */
  id?: string;
}

/** Where people go to pay. The first group, when there is one, is the checkout's own number. */
const PAY: Array<[RegExp, string]> = [
  // Also on the owner's own address (pay.example.com): Stripe's path stays the same there.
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

/** Where people go to say who they are. The first group names the company. */
const ACCOUNT: RegExp[] = [
  /^https:\/\/accounts\.(google)\.com\/(?:o\/oauth2|signin|v3\/signin)/,
  /^https:\/\/(github)\.com\/login\/oauth/,
  /^https:\/\/appleid\.(apple)\.com\/auth/,
  /^https:\/\/login\.(microsoft)online\.com\//,
  /^https:\/\/(?:www\.)?(facebook)\.com\/(?:v[\d.]+\/)?dialog\/oauth/,
  /^https:\/\/(discord)\.com\/(?:api\/)?oauth2/,
  /^https:\/\/(?:twitter|(x))\.com\/i\/oauth2?/,
  /^https:\/\/www\.(linkedin)\.com\/oauth/,
  // Supabase (Lovable, Bolt) and Firebase go through an address of their own that names the company.
  /^https:\/\/[^/]+\/auth\/v1\/authorize\?(?:.*&)?provider=(\w+)/,
  /^https:\/\/[^/]+\/__\/auth\/handler\?(?:.*&)?providerId=(\w+)/,
];

/** Is this somewhere people go to pay or to sign in? Null for every other address, which is nearly always. */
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
