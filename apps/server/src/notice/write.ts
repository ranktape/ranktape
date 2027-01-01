import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config';
import { CONFIDENCE, type Facts, type Words } from './explain';
import { verify } from './verify';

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
      thinking: { type: 'disabled' },
      output_config: { effort: 'low' },
      system,
      messages: [{ role: 'user', content: user }],
    });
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
  problems: string[];
}

export async function writeWords(f: Facts, template: Words, w: Writer | null = writer()): Promise<Written> {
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
