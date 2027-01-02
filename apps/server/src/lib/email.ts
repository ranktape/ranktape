import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { config } from '../config';
import { sendBySmtp, type Letter } from './smtp';
type Said = 'sent' | 'refused' | 'ask another';

/** Sending email: through any SMTP service (smtp.ts), or Resend with a key. */
export interface Email {
  to: string | string[];
  subject: string;
  /** the one big line. The subject when not given. */
  title?: string;
  /** what it says, in a line or two. A blank line starts a new paragraph. */
  text: string;
  /** numbers to type somewhere else: large, on a sheet of their own, right under the title */
  code?: string;
  /** what was found, one line each: fine, worth fixing, or just so */
  found?: Array<{ mark: 'good' | 'gap' | 'plain'; says: string }>;
  /**
   * one number that matters, large, with what it counts under it. `of`: the whole it is a part of, drawn as a
   * ruler.
   */
  figure?: { n: string; says: string; more?: string; of?: number };
  /** facts in two columns, like a receipt: what it is, and how much */
  rows?: Array<[what: string, much: string]>;
  /** the one thing to press */
  action?: { label: string; url: string };
  /** what somebody may want later, as quiet words under the button */
  links?: Array<{ label: string; url: string }>;
  /** one quiet line under the button: how long the link lives, what to do if they never asked */
  note?: string;
  /** what an inbox shows beside the subject, before it is opened. The text when not given. */
  preview?: string;
  /** a wide picture on top. `alt` is what people read whose inbox hides pictures, so it says the same thing. */
  picture?: { src: string; alt: string; width: number; height: number };
  /** why they get it. Their account, when not given. */
  why?: string;
  /** a way off this list: a page for people, and the address an inbox's own unsubscribe button posts to */
  leave?: { label: string; page: string; post: string };
  /** the same mail asked for twice under one key goes out once (Resend keeps keys for a day) */
  key?: string;
  /** files sent with it, like the daily PDF. Resend takes up to 40 MB per email, after Base64. */
  attachments?: Array<{ filename: string; content: Uint8Array }>;
}

const outbox = resolve(config.dataDir, 'outbox.log');
export const sentForTests: Email[] = [];

/** Email really goes out: an SMTP service or a Resend key, and an address to send from (SMTP_URL, EMAIL_FROM). */
const emailReady = (): boolean => Boolean((config.email.smtpUrl || config.email.resendKey) && config.email.from);

/** Whether an email we send reaches a person. */
export const canEmail = (): boolean => !noEmailInTests && (emailReady() || !config.isProd);

function escape(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
}

/** Words as they are printed: a curly apostrophe between letters, as in every book. */
const words = (s: string): string => escape(s.replace(/(\p{L})'(\p{L})/gu, '$1\u2019$2'));

const WHY = 'You get this because of your RankTape account.';

/**
 * One look for every email: our name, a white sheet, one line that says it, one button. Built the way inboxes
 * need it: tables and styles on the parts themselves (Outlook and Gmail drop the rest), no web fonts, nothing
 * that only a loaded picture would say. The logo carries its own background, so an inbox that turns
 * everything dark can't swallow it.
 */
export function renderHtml(e: Email): string {
  const font = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
  const table = (inside: string, top = 0) =>
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"${top ? ` style="margin-top:${top}px"` : ''}>${inside}</table>`;
  const paras = e.text
    .split(/\n{2,}/)
    .filter((p) => p.trim())
    .map(
      (p) =>
        `<p style="margin:14px 0 0;font-size:17px;line-height:26px;color:#565b58">${words(p).replace(/\n/g, '<br>')}</p>`,
    )
    .join('');
  // One word of six numbers, never six cells: a phone offers it for the field, and a double click takes all
  // of it.
  const code = e.code
    ? table(
        `<tr><td bgcolor="#ecf3fa" align="center" style="border-radius:8px;padding:26px 8px 26px 18px;font-size:42px;line-height:46px;font-weight:600;letter-spacing:9px;color:#0a0f14;font-variant-numeric:tabular-nums;${font}">${escape(e.code)}</td></tr>`,
        26,
      )
    : '';
  const MARKS = { good: ['&#10003;', '#141c1a'], gap: ['&#9679;', '#d2483d'], plain: ['&#183;', '#6b706d'] } as const;
  const found = e.found?.length
    ? table(
        e.found
          .map(
            (f) =>
              `<tr><td width="28" valign="top" style="padding:8px 0;font-size:15px;line-height:24px;color:${MARKS[f.mark][1]}">${MARKS[f.mark][0]}</td><td style="padding:8px 0;font-size:17px;line-height:24px;color:#141c1a">${words(f.says)}</td></tr>`,
          )
          .join(''),
        20,
      )
    : '';
  const rows = e.rows?.length
    ? table(
        e.rows
          .map(([what, much], i) => {
            const line = i ? 'border-top:1px solid #e6ebe9;' : '';
            return `<tr><td valign="top" style="${line}padding:12px 12px 12px 0;font-size:16px;line-height:22px;color:#6b706d;${font}">${words(what)}</td><td valign="top" align="right" style="${line}padding:12px 0;font-size:16px;line-height:22px;font-weight:600;color:#141c1a;font-variant-numeric:tabular-nums;${font}">${words(much)}</td></tr>`;
          })
          .join(''),
        22,
      )
    : '';
  // One large number on the sheet itself. When it is out of a whole, a ruler under it shows how far along
  // that is.
  const share = e.figure?.of ? Math.max(3, Math.min(97, Math.round((Number(e.figure.n) / e.figure.of) * 100))) : 0;
  const figure = e.figure
    ? table(
        `<tr><td style="font-size:76px;line-height:76px;font-weight:600;letter-spacing:-4px;color:#141c1a;${font}">${escape(e.figure.n)}</td></tr><tr><td style="padding-top:6px;font-size:17px;line-height:24px;color:#141c1a;${font}">${words(e.figure.says)}${e.figure.more ? `<span style="color:#6b706d">, ${words(e.figure.more)}</span>` : ''}</td></tr>`,
        18,
      ) +
      (share
        ? table(
            `<tr><td width="${share}%" height="8" bgcolor="#141c1a" style="height:8px;border-radius:4px 0 0 4px;font-size:0;line-height:0">&nbsp;</td><td width="${100 - share}%" height="8" bgcolor="#e6ebe9" style="height:8px;border-radius:0 4px 4px 0;font-size:0;line-height:0">&nbsp;</td></tr>`,
            18,
          )
        : '')
    : '';
  // Beside a code the button is the second way in, so it is only a line of words: one thing to do in a mail,
  // not two.
  const link = (style: string) =>
    `<a href="${escape(e.action!.url)}" target="_blank" style="${style};${font}">${escape(e.action!.label)}</a>`;
  const button = !e.action
    ? ''
    : e.code
      ? `<p style="margin:22px 0 0;text-align:center">${link('font-size:16px;line-height:24px;font-weight:500;color:#141c1a;text-decoration:underline;text-underline-offset:3px')}</p>`
      : `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:28px"><tr><td bgcolor="#0a0f14" style="border-radius:8px">${link('display:inline-block;padding:15px 26px;font-size:16px;line-height:20px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px')}</td></tr></table>`;
  const links = e.links?.length
    ? `<p style="margin:20px 0 0;font-size:16px;line-height:26px;${font}">${e.links.map((l) => `<a href="${escape(l.url)}" target="_blank" style="color:#141c1a;text-decoration:underline;text-underline-offset:3px">${words(l.label)}</a>`).join('<span style="color:#6b706d">&nbsp;&nbsp;&#183;&nbsp;&nbsp;</span>')}</p>`
    : '';
  const note = e.note
    ? `<p style="margin:24px 0 0;font-size:15px;line-height:22px;color:#6b706d">${words(e.note)}</p>`
    : '';
  const picture = e.picture
    ? `<tr><td style="border-radius:12px 12px 0 0;overflow:hidden"><img src="${escape(e.picture.src)}" width="${e.picture.width}" height="${e.picture.height}" alt="${escape(e.picture.alt)}" style="display:block;width:100%;max-width:${e.picture.width}px;height:auto;border:0;border-radius:12px 12px 0 0;background:#ecf3fa;color:#141c1a;font-size:26px;font-weight:600;text-align:center;${font}"></td></tr>`
    : '';
  // Inboxes show the first words of a mail beside its subject. Ours come first, then blanks so nothing else
  // follows them.
  const preview = escape((e.preview ?? e.text).replace(/\s+/g, ' ').trim().slice(0, 140));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light only"><title>${escape(e.subject)}</title></head>
<body style="margin:0;padding:0;background:#ecf3fa;${font};color:#141c1a;-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${preview}${'&#847;&zwnj;&nbsp;'.repeat(60)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ecf3fa"><tr><td align="center" style="padding:40px 16px 44px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px;${font}">
<tr><td style="padding:0 0 22px 4px"><img src="${config.appUrl}/assets/email-logo.v4.png" width="132" height="32" alt="RankTape" style="display:block;border:0;font-weight:700;font-size:20px;color:#141c1a"></td></tr>
<tr><td><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="border-radius:12px;background:#ffffff">${picture}
<tr><td style="padding:38px 32px 40px;text-align:left"><h1 style="margin:0;font-size:30px;line-height:35px;font-weight:600;letter-spacing:-0.8px;color:#141c1a">${words(e.title ?? e.subject)}</h1>${code}${figure}${paras}${found}${rows}${button}${links}${note}</td></tr></table></td></tr>
<tr><td style="padding:22px 8px 0;font-size:14px;line-height:21px;color:#6b706d">${words(e.why ?? WHY)}${config.contactEmail ? `<br><a href="mailto:${escape(config.contactEmail)}" style="color:#6b706d;text-decoration:underline">${escape(config.contactEmail)}</a>` : ''}${e.leave ? `<br><a href="${escape(e.leave.page)}" style="color:#6b706d;text-decoration:underline">${escape(e.leave.label)}</a>` : ''}</td></tr>
</table></td></tr></table></body></html>`;
}

/** The same mail in plain words, for inboxes and people that read those. */
export function renderText(e: Email): string {
  const MARKS = { good: 'OK: ', gap: 'To fix: ', plain: '' };
  return [
    e.title && e.title !== e.subject ? e.title : '',
    e.code ?? '',
    e.figure ? `${e.figure.n}  ${e.figure.says}${e.figure.more ? `, ${e.figure.more}` : ''}` : '',
    e.text,
    e.found?.map((f) => `${MARKS[f.mark]}${f.says}`).join('\n') ?? '',
    e.rows?.map(([what, much]) => `${what}: ${much}`).join('\n') ?? '',
    e.action ? `${e.action.label}: ${e.action.url}` : '',
    e.links?.map((l) => `${l.label}: ${l.url}`).join('\n') ?? '',
    e.note ?? '',
    e.why ?? '',
    e.leave ? `${e.leave.label}: ${e.leave.page}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** a••••@gmail.com: enough to tell people apart in a log, not enough to read the address. */
const maskEmail = (a: string) => a.replace(/^(.)[^@]*(@.*)$/, '$1••••$2');

/** Told about each mail that really went out, and to how many addresses. */
export const afterSending: Array<(to: number) => void> = [];

let noEmailInTests = false;
/** For tests: behave as a server with no email service does. */
export const pretendNoEmail = (v: boolean): void => void (noEmailInTests = v);
let refusedInTests: ((to: string) => boolean) | null = null;
/** For tests: the email service says no to these addresses. */
export const pretendRefused = (who: ((to: string) => boolean) | null): void => void (refusedInTests = who);
/**
 * Can this server really send email? Without an email service a message is only kept on the server's disk, so
 * nothing may say it was "sent".
 */
export function emailIsSetUp(): boolean {
  return process.env.NODE_ENV === 'test' ? !noEmailInTests : emailReady();
}

/**
 * Names set aside so that nobody can own them (RFC 2606, RFC 6761). A mail to one always bounces, and bounces
 * cost our other mail its way into people's inboxes.
 */
const NOBODYS = /(^|[@.])(example\.(com|net|org)|example|test|invalid|localhost|local)$/i;

export async function sendEmail(e: Email): Promise<boolean> {
  const to = Array.isArray(e.to) ? e.to : [e.to];
  const text = renderText(e);
  if (process.env.NODE_ENV === 'test') {
    if (refusedInTests && to.some(refusedInTests)) return false;
    sentForTests.push(e);
    return true;
  }
  const deliverable = to.filter((a) => !NOBODYS.test(a.trim()));
  if (!emailReady() || !deliverable.length) {
    mkdirSync(config.dataDir, { recursive: true });
    // Only the server's own disk keeps the message (its links sign people in): never the logs, in production.
    // A file sent with it is kept beside the log, so a developer can open exactly what would have gone out.
    const files = (e.attachments ?? []).map((a) => {
      const dir = resolve(config.dataDir, 'outbox');
      mkdirSync(dir, { recursive: true });
      const path = resolve(dir, `${Date.now()}-${a.filename.replace(/[^\w.-]+/g, '_')}`);
      writeFileSync(path, a.content, { mode: 0o600 });
      return path;
    });
    appendFileSync(
      outbox,
      `--- ${new Date().toISOString()}\nTo: ${to.join(', ')}\nSubject: ${e.subject}\n${files.map((f) => `Attached: ${f}\n`).join('')}\n${text}\n\n`,
      { mode: 0o600 },
    );
    if (config.isProd)
      console.warn(
        `[email] not sent, ${emailReady() ? 'nobody can own that address' : "email isn't switched on (SMTP_URL and EMAIL_FROM in .env)"}: "${e.subject}" to ${to.map(maskEmail).join(', ')}`,
      );
    else
      console.log(
        `[email] (dev, not sent) to ${to.join(', ')}: ${e.subject}${e.action ? `\n        ${e.action.url}` : ''}`,
      );
    return true;
  }
  const sent = await deliver(
    {
      from: config.email.from,
      to: deliverable,
      subject: e.subject,
      text,
      html: renderHtml(e),
      ...(e.leave
        ? {
            headers: { 'List-Unsubscribe': `<${e.leave.post}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
          }
        : {}),
      ...(e.attachments?.length
        ? {
            attachments: e.attachments.map((a) => ({
              filename: a.filename,
              content: Buffer.from(a.content).toString('base64'),
            })),
          }
        : {}),
    },
    e.key,
  );
  if (sent) for (const tell of afterSending) tell(deliverable.length);
  return sent;
}

/**
 * Resend said that its day (or month) is full: nothing is asked of it until its next day begins, at midnight
 * UTC.
 */
let fullUntil = 0;

/** The first service: what it says to a letter. */
async function byResend(l: Letter, key: string | undefined, now: number): Promise<Said> {
  if (now < fullUntil) return 'ask another';
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.email.resendKey}`,
        'Content-Type': 'application/json',
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
      body: JSON.stringify(l),
      signal: AbortSignal.timeout(l.attachments?.length ? 30_000 : 10_000),
    });
    if (res.ok) return 'sent';
    const why = await res.text();
    console.error('[email] Resend error', res.status, why);
    if (res.status === 429 && /quota/.test(why)) {
      fullUntil = (Math.floor(now / 86_400_000) + 1) * 86_400_000;
    }
    return [401, 403, 429].includes(res.status) || res.status >= 500 ? 'ask another' : 'refused';
  } catch (err) {
    console.error('[email] failed:', (err as Error).message);
    return key ? 'refused' : 'ask another';
  }
}

/**
 * Hands a letter to the first service, or to the second when the first has no place left today, is down, or
 * refuses our key. A letter it refuses for what it is (a wrong address) goes nowhere. When the first didn't
 * answer at all it may have the letter: a code that may come twice is better than one that never comes, but a
 * letter with a `key` must never come twice.
 */
export async function deliver(l: Letter, key?: string, now = Date.now()): Promise<boolean> {
  if (config.email.smtpUrl) return sendBySmtp(l, key);
  return (await byResend(l, key, now)) === 'sent';
}
/** For tests: the first service's day begins again. */
export const forgetFull = (): void => void (fullUntil = 0);
