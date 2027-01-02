/**
 * What a person typed, standing in a page's address: "/login?email=…&password=…". A form pressed before its
 * script has arrived puts it there, and so does a site that hands an email from page to page in its links.
 *
 * The tag and the recorder hide the value before anything leaves the browser (hideTyped), so we never receive
 * it. The server only learns that it was there, and what kind (typedIn), and tells the owner.
 */
export type TypedKind = 'password' | 'email' | 'phone';

const PASSWORD =
  /^(\w+[[_-])?(new|old|current|confirm|user|login|your)?[_-]?pass(word|wd|phrase)\]?([_-]?(confirm|confirmation|again|repeat|check|[12]))?$|^pwd$/i;
/** "?password=changed" is a message to the page, not a password. */
const SAID =
  /^([01]|true|false|yes|no|ok|success|done|set|new|sent|reset|updated|changed|wrong|invalid|incorrect|required|error|failed)$/i;
const EMAIL = /^[^\s@/]{1,64}@[^\s@/]+\.[a-z]{2,}$/i;

const plain = (s: string): string => {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
};

export function typedKind(key: string, value: string): TypedKind | null {
  const v = plain(value).trim();
  if (!v) return null;
  const mark = /^~(password|email|phone)$/.exec(v);
  if (mark) return mark[1] as TypedKind;
  const k = plain(key);
  if (PASSWORD.test(k) && !SAID.test(v)) return 'password';
  // A "+" in an address is a space to a form, and a real letter in "me+shop@mail.com" typed by hand.
  if (EMAIL.test(v.replace(/ /g, '+'))) return 'email';
  return /^(phone|tel|mobile)([_-]?(number|no))?$/i.test(k) && /^[+\d][\d\s().-]{6,}$/.test(v) ? 'phone' : null;
}

/** The address with what people typed taken out: "/login?email=~email&password=~password". */
export function hideTyped(href: string): string {
  return href.replace(/([?&#])([^=&?#]+)=([^&#]+)/g, (all, before: string, key: string, value: string) => {
    const what = typedKind(key, value);
    return what ? `${before}${key}=~${what}` : all;
  });
}

const RANK: TypedKind[] = ['password', 'email', 'phone'];

/** The most private thing typed that stands in this address, and the name it stands under. */
export function typedIn(url: URL): { what: TypedKind; key: string } | null {
  let worst: { what: TypedKind; key: string } | null = null;
  let seen = 0;
  for (const [key, value] of url.searchParams) {
    if (++seen > 40) break;
    const what = typedKind(encodeURIComponent(key), encodeURIComponent(value));
    if (what && (!worst || RANK.indexOf(what) < RANK.indexOf(worst.what))) worst = { what, key: key.slice(0, 40) };
  }
  return worst;
}
