/**
 * The brain's words, written by a small AI model from the fact sheet, and shown only if code passes every
 * sentence (verify.ts). The template's words come first and stay the floor: the model may say the same thing
 * in a warmer, plainer way, never a new fact. A version that fails the check gets one more try, told exactly
 * what failed; a second failure, a refusal or any error, and the template is shown. Without a key, it is
 * templates only.
 *
 * Why a model at all: templates repeat themselves night after night ("A normal Tuesday has 120 to 180
 * visits…"), and owners stop reading words that never change. Why it can't be trusted alone: a writer can't
 * check its own numbers, so the checker reads every number, page, weekday and confidence phrase.
 *
 * The model: Claude Haiku 5.5 by default. A request is about 1,660 characters, about 415 tokens at 4
 * characters a token, and the reply about 100 tokens: about $0.0001 a finding.
 */
import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config';
import { CONFIDENCE, type Facts, type Words } from './explain';
import { verify } from './verify';

/** Sends one request and gives back the reply's text, or null when the model declined. */
export type Writer = (system: string, user: string) => Promise<string | null>;

let client: Anthropic | null = null;
let clientKey = '';
function writer(): Writer | null {
  const key = config.brainAi.key;
  if (!key) return null;
  if (!client || clientKey !== key) {
    client = new Anthropic({ apiKey: key, maxRetries: 1, timeout: 30_000 });
    clientKey = key;
  }
  const c = client;
  return async (system, user) => {
    const r = await c.messages.create({
      model: config.brainAi.model,
      max_tokens: 1024,
      // Rewording a checked fact sheet needs no long thinking; Haiku 5.5 takes "disabled" at effort high or
      // below.
      thinking: { type: 'disabled' },
      output_config: { effort: 'low' },
      system,
      messages: [{ role: 'user', content: user }],
    });
    // A refusal (Haiku has no server-side fallback) or a cut-off answer is not a version to check.
    if (r.stop_reason === 'refusal' || r.stop_reason === 'max_tokens') return null;
    return r.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  };
}

export const SYSTEM = `You write the morning note an analytics product leaves for a website owner. The product looked at
yesterday's numbers overnight, noticed one thing, doubted it, checked it, and wrote a plain first draft. You make the
draft sound like a careful, friendly person wrote it for a busy beginner: short sentences, everyday words, no jargon,
no exclamation marks, no emoji, nothing salesy.

Hard rules. Code checks every one, and a note that breaks one is thrown away:
- Use only numbers, dates, weekdays, pages and names that appear in the draft. Never work out a new number (no new
  percent, total, difference or average), and never round one differently.
- Keep the confidence sentence exactly as the draft has it: "{CONFIDENCE}".
- Never say because, caused, due to, thanks to, led to or as a result, unless the draft already gives a cause.
- A drop stays a drop and a rise stays a rise: never use words for the other direction.
- Keep the one next step the draft gives; you may make it clearer, not different.
- Say no more than the draft. Shorter is better.

Answer with one JSON object and nothing else: {"short": "...", "title": "...", "detail": "...", "fix": "..."}.
title: at most 70 characters. short: at most 90. detail: at most 420. fix: at most 160.`;

const LIMITS = { short: 90, title: 70, detail: 420, fix: 160 } as const;

/** The model's reply as words, keeping the template's number card, or the reason it can't be used. */
export function wordsFrom(reply: string, template: Words): Words | string {
  const m = reply.match(/\{[\s\S]*\}/);
  if (!m) return 'the answer was not a JSON object';
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(m[0]) as Record<string, unknown>;
  } catch {
    return 'the answer was not valid JSON';
  }
  const out = { ...template };
  for (const k of Object.keys(LIMITS) as Array<keyof typeof LIMITS>) {
    const v = typeof o[k] === 'string' ? (o[k] as string).trim() : '';
    if (!v) return `"${k}" is missing`;
    if (v.length > LIMITS[k]) return `"${k}" is ${v.length} characters, more than ${LIMITS[k]}`;
    out[k] = v;
  }
  return out;
}

export interface Written {
  words: Words;
  by: 'ai' | 'template';
  /** what the checker refused on the way, for the log and the receipt */
  problems: string[];
}

/**
 * The words a finding is shown with: the model's, if they pass the check within two tries; the template's if
 * not.
 */
export async function writeWords(f: Facts, template: Words, w: Writer | null = writer()): Promise<Written> {
  // Search Console's numbers go to no company the owner didn't choose.
  if (!w || f.metric === 'google') return { words: template, by: 'template', problems: [] };
  const system = SYSTEM.replace('{CONFIDENCE}', CONFIDENCE[f.level]);
  const draft = JSON.stringify({
    short: template.short,
    title: template.title,
    detail: template.detail,
    fix: template.fix,
  });
  const problems: string[] = [];
  let ask = `The draft:\n${draft}`;
  for (let attempt = 1; attempt <= 2; attempt++) {
    let reply: string | null;
    try {
      reply = await w(system, ask);
    } catch (e) {
      // The model is a nicety: a failed call shows the template, and the log says why.
      console.error('[notice] the AI words failed, the template is shown:', (e as Error).message);
      return { words: template, by: 'template', problems: [...problems, `the call failed: ${(e as Error).message}`] };
    }
    if (reply === null) return { words: template, by: 'template', problems: [...problems, 'the model declined'] };
    const got = wordsFrom(reply, template);
    const verdict =
      typeof got === 'string'
        ? { ok: false, problems: [got] }
        : verify([got.short, got.title, got.detail, got.fix, got.stat.value, got.stat.label], f);
    if (verdict.ok && typeof got !== 'string') return { words: got, by: 'ai', problems };
    problems.push(...verdict.problems);
    ask = `The draft:\n${draft}\n\nYour last version broke these rules, so it can't be shown:\n- ${verdict.problems.join('\n- ')}\nWrite it again, keeping to the draft's numbers and words.`;
  }
  return { words: template, by: 'template', problems };
}
