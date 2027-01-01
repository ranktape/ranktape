import { z } from 'zod';
import { kvGet, kvSet } from '../db/app';
import { providerById } from '../revenue/providers';

export interface SetupOptions {
  tag: boolean;
  csp: boolean;
  payments: boolean;
  skipPay: string[];
  sale: boolean;
  deploy: boolean;
  reads: boolean;
  deployCommand?: string;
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

const line = (max: number) =>
  z.string().transform((s) =>
    s
      .replace(/[\x00-\x1f\x7f]+/g, ' ')
      .trim()
      .slice(0, max),
  );

const COMMAND = /^[^\x00-\x1f\x7f]{2,160}$/;

const PlanBody = z
  .object({
    framework: line(40),
    pages: z.number().int().min(0).max(100_000),
    already: z.number().int().min(0).max(100_000),
    sealed: z.number().int().min(0).max(100_000),
    csp: z.array(line(160)).max(10),
    payments: z
      .array(z.object({ id: z.string().max(30), key: z.boolean().optional(), checkout: line(160).optional() }))
      .max(10),
    deploy: line(160),
    manual: z.boolean(),
    reads: line(160),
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
