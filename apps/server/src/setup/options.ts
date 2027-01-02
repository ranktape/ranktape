import { z } from 'zod';
import { kvGet, kvSet } from '../db/app';
import { providerById } from '../revenue/providers';

/**
 * What the owner lets their AI do while it sets a site up. Chosen once, on the screen where they approve
 * their computer, and changeable in Settings → Install. The AI can always do less than this, never more: only
 * a person, logged in to the dashboard, can allow more.
 */
export interface SetupOptions {
  /** put the tag into the site's code */
  tag: boolean;
  /** let RankTape through the site's security header */
  csp: boolean;
  /** connect the payment companies found in the code */
  payments: boolean;
  /** …except these */
  skipPay: string[];
  /** optional, only if asked for: one line in the checkout code. Sales already match their visits without it */
  sale: boolean;
  /** deploy the site once setup is done */
  deploy: boolean;
  /**
   * add one small file on the site's own server, where the host allows it, so reads by ChatGPT, Claude and
   * other AI apps show
   */
  reads: boolean;
  /**
   * the exact command the owner saw and allowed for deploying. The CLI only runs its own, and only if it's
   * this one
   */
  deployCommand?: string;
  /** who chose these, and when */
  by?: string;
  at?: number;
}

export const DEFAULT_OPTIONS: SetupOptions = {
  tag: true,
  csp: true,
  payments: true,
  skipPay: [],
  sale: false,
  deploy: false,
  reads: true,
};

const key = (siteId: string) => `setup-options:${siteId}`;

/**
 * Everything setup keeps for a site: its to-do list, its log, these choices and its last test visit. Removed
 * with the site.
 */
export const setupKeys = (siteId: string) => ({
  todo: `setup-todo:${siteId}`,
  steps: `setup-steps:${siteId}`,
  options: key(siteId),
  test: `setup-test:${siteId}`,
});

export async function optionsFor(siteId: string): Promise<SetupOptions> {
  return { ...DEFAULT_OPTIONS, ...((await kvGet<Partial<SetupOptions>>(key(siteId))) ?? {}) };
}

export async function saveOptions(siteId: string, change: Partial<SetupOptions>, by: string): Promise<SetupOptions> {
  const next: SetupOptions = { ...(await optionsFor(siteId)), ...change, by: by.slice(0, 80), at: Date.now() };
  if (!next.deploy) delete next.deployCommand;
  await kvSet(key(siteId), next);
  return next;
}

/** Text a computer sent us, made safe to show: one line, no control characters, not too long. */
const line = (max: number) =>
  z.string().transform((s) =>
    s
      .replace(/[\x00-\x1f\x7f]+/g, ' ')
      .trim()
      .slice(0, max),
  );

const COMMAND = /^[^\x00-\x1f\x7f]{2,160}$/;

/** What the CLI found in the project before signing in, so the owner sees what will happen before saying yes. */
const PlanBody = z
  .object({
    framework: line(40),
    /** pages the tag goes into */
    pages: z.number().int().min(0).max(100_000),
    /** pages that already have it */
    already: z.number().int().min(0).max(100_000),
    /** pages left alone on purpose: their security header lets nothing load from the internet */
    sealed: z.number().int().min(0).max(100_000),
    /** files with a security header that needs to let RankTape through */
    csp: z.array(line(160)).max(10),
    payments: z
      .array(z.object({ id: z.string().max(30), key: z.boolean().optional(), checkout: line(160).optional() }))
      .max(10),
    /** how this project deploys, when it says so somewhere */
    deploy: line(160),
    /** part of it has to be done by hand */
    manual: z.boolean(),
    /** the file that would show AI reads ("middleware.js"), or "already" when it's there */
    reads: line(160),
    /** what the AI asked for. It can suggest; the owner decides */
    ask: z
      .object({
        tag: z.boolean(),
        csp: z.boolean(),
        payments: z.boolean(),
        sale: z.boolean(),
        deploy: z.boolean(),
        reads: z.boolean(),
      })
      .partial(),
  })
  .partial();

export type Plan = z.infer<typeof PlanBody>;

export function cleanPlan(raw: unknown): Plan | null {
  if (!raw || typeof raw !== 'object') return null;
  const parsed = PlanBody.safeParse(raw);
  if (!parsed.success) return null;
  const p = parsed.data;
  return {
    ...p,
    payments: p.payments?.filter((x) => providerById(x.id)),
    deploy: p.deploy && COMMAND.test(p.deploy) ? p.deploy : undefined,
  };
}

/**
 * What the approval screen starts with: our defaults, then whatever the AI asked for. Deploying stays off
 * unless asked.
 */
export function startingOptions(plan: Plan | null): SetupOptions {
  const ask = plan?.ask ?? {};
  return {
    ...DEFAULT_OPTIONS,
    tag: ask.tag ?? true,
    csp: ask.csp ?? true,
    payments: ask.payments ?? true,
    sale: ask.sale ?? false,
    deploy: ask.deploy ?? false,
    reads: ask.reads ?? true,
  };
}

/**
 * The choices a person makes on a screen. The deploy command is never taken from here: only what the computer
 * showed.
 */
export const OptionsBody = z
  .object({
    tag: z.boolean(),
    csp: z.boolean(),
    payments: z.boolean(),
    skipPay: z.array(z.string().max(30)).max(20),
    sale: z.boolean(),
    deploy: z.boolean(),
    reads: z.boolean(),
  })
  .partial();

type OptionsChange = z.infer<typeof OptionsBody>;

export function applyChange(base: SetupOptions, change: OptionsChange): SetupOptions {
  const next = { ...base, ...change };
  next.skipPay = [...new Set((change.skipPay ?? base.skipPay).filter((id) => providerById(id)))];
  return next;
}
