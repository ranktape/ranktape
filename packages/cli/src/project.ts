import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Report, SearchResult, SiteContext } from '@ranktape/engine';
import { CliError } from './ui';

export interface ProjectFile extends SiteContext {
  url?: string;
  localUrl?: string;
  skip?: string[];
}

const cwd = () => process.cwd();

export const fromEnv = (name: string): string | undefined =>
  process.env[`RANKTAPE_${name}`] ?? process.env[`OMHUMAN_${name}`];

const kept = (dir: string, name: string, before: string): string =>
  !existsSync(join(dir, name)) && existsSync(join(dir, before)) ? join(dir, before) : join(dir, name);

export const stateDir = () => kept(cwd(), '.ranktape', '.ranktape');
export const projectFile = (dir = cwd()) => kept(dir, 'ranktape.json', 'ranktape.json');
export const reportsDir = () => join(stateDir(), 'reports');

export function ensureState(): void {
  mkdirSync(reportsDir(), { recursive: true });
  const ignore = join(stateDir(), '.gitignore');
  if (!existsSync(ignore)) writeFileSync(ignore, '*\n');
}

export function readProject(): ProjectFile {
  const file = projectFile();
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as ProjectFile;
  } catch {
    throw new CliError('ranktape.json is not valid JSON. Fix it, or delete it and run `ranktape init`.');
  }
}

export function writeProject(p: ProjectFile): void {
  writeFileSync(projectFile(), `${JSON.stringify(p, null, 2)}\n`);
}

export function readFed(): Record<string, SearchResult[]> {
  const file = join(stateDir(), 'search.json');
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, SearchResult[]>;
  } catch {
    return {};
  }
}

export function writeFed(data: Record<string, SearchResult[]>): void {
  ensureState();
  writeFileSync(join(stateDir(), 'search.json'), `${JSON.stringify(data, null, 2)}\n`);
}

export function reportFiles(host?: string): string[] {
  if (!existsSync(reportsDir())) return [];
  return readdirSync(reportsDir())
    .filter((f) => f.endsWith('.json') && (!host || f.startsWith(`${host}-`)))
    .map((f) => join(reportsDir(), f))
    .sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs);
}

export function readReport(path: string): Report {
  if (!existsSync(path)) throw new CliError(`No report at ${path}.`);
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Report;
  } catch {
    throw new CliError(`${path} is not a valid report.`);
  }
}

export function latestReport(): Report {
  const files = reportFiles();
  const last = files[files.length - 1];
  if (!last) throw new CliError(`No test yet in this folder. Run: ${cliLine()} test <your-site.com>`);
  return readReport(last);
}

export interface SiteLink {
  id: string;
  domain: string;
  token: string;
  app: string;
}

interface GlobalConfig {
  sites: Record<string, SiteLink>;
}

export const homeDir = () => fromEnv('HOME') || kept(homedir(), '.ranktape', '.ranktape');
const configFile = () => join(homeDir(), 'config.json');

function readGlobal(): GlobalConfig {
  try {
    return { sites: {}, ...(JSON.parse(readFileSync(configFile(), 'utf8')) as Partial<GlobalConfig>) };
  } catch {
    return { sites: {} };
  }
}

export function saveLink(link: SiteLink): void {
  const c = readGlobal();
  c.sites[link.domain] = link;
  const file = configFile();
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, `${JSON.stringify(c, null, 2)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}

export function removeLink(domain: string): boolean {
  const c = readGlobal();
  if (!c.sites[domain]) return false;
  delete c.sites[domain];
  writeFileSync(configFile(), `${JSON.stringify(c, null, 2)}\n`, { mode: 0o600 });
  return true;
}

export const allLinks = (): SiteLink[] => Object.values(readGlobal().sites);

export const knownApp = (): string => (fromEnv('URL') ? defaultApp() : (allLinks()[0]?.app ?? defaultApp()));

const npxRun = (url: string): string =>
  `npx --yes ${/\/(?:ranktape|ranktape)-[a-f0-9]{6,40}\.tgz$/.test(url) ? '--prefer-offline ' : ''}${url}`;

const OURS = 'https://app.ranktape.com';
const fromNpm = (): boolean => process.env.RANKTAPE_FROM_NPM === '1';

export const cliLine = (app: string = knownApp()): string => {
  const a = app.replace(/\/+$/, '');
  if (fromNpm() && a === OURS) return 'npx --yes ranktape';
  const mine = downloadedAs();
  return fromServer.get(a) ?? (mine && downloadedFrom() === a ? npxRun(mine) : `npx --yes ${a}/cli/ranktape.tgz`);
};

export const connectLine = (app: string = knownApp()): string => {
  const a = app.replace(/\/+$/, '');
  const line = cliLine(a);
  return line.includes('.tgz') ? `${line} connect --app ${a}` : `${line} connect`;
};

const fromServer = new Map<string, string>();

export function rememberCli(app: string, res: Response | null): void {
  const line = res?.headers.get('x-ranktape-cli')?.trim();
  if (line && /^(npx|RANKTAPE_URL=)[\w ./:=@-]*$/.test(line) && line.length < 300)
    fromServer.set(app.replace(/\/+$/, ''), line);
}

function npxSource(file: string): RegExpMatchArray | null {
  try {
    const pkg = JSON.parse(readFileSync(join(dirname(file), '..', '..', '..', 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    return (
      pkg.dependencies?.ranktape?.match(
        /^(https:\/\/[a-z0-9.-]+(?::\d+)?)\/cli\/(?:ranktape|ranktape)(?:-[a-f0-9]{6,40})?\.tgz$/i,
      ) ?? null
    );
  } catch {
    return null;
  }
}

export const downloadedFrom = (file: string = fileURLToPath(import.meta.url)): string => npxSource(file)?.[1] ?? '';

export const downloadedAs = (file: string = fileURLToPath(import.meta.url)): string => npxSource(file)?.[0] ?? '';

export function newerCopy(mine: string, newestLine: string | null | undefined): string | null {
  const newest = newestLine?.match(/https:\/\/[a-z0-9.-]+(?::\d+)?\/cli\/ranktape-[a-f0-9]{6,40}\.tgz/i)?.[0];
  if (!mine || !newest) return null;
  return newest === mine.replace('/cli/ranktape', '/cli/ranktape') ? null : newest;
}

export const defaultApp = (): string => (fromEnv('URL') || downloadedFrom() || OURS).replace(/\/+$/, '');

export const bareDomain = (raw: string): string =>
  raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/[/:].*$/, '');

export function currentLink(siteHint?: string): SiteLink | null {
  const envToken = fromEnv('TOKEN');
  const envSite = fromEnv('SITE');
  if (envToken && envSite) return { id: envSite, domain: envSite, token: envToken, app: defaultApp() };
  const links = allLinks();
  const wanted = siteHint || readProject().url;
  if (wanted) {
    const d = bareDomain(wanted);
    const hit = links.find((l) => l.domain === d || l.id === wanted);
    if (hit) return hit;
  }
  return links.length === 1 ? links[0]! : null;
}
