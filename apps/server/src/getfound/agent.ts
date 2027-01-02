import type { Fetcher } from '@ranktape/engine';
import type { Site } from '../db/app';
import * as indexnow from '../growth/indexnow';
import { mapView } from './map';
import {
  buildSitemap,
  cachedSitemap,
  checkAndVerify,
  checkWords,
  foundStatus,
  whenSitemapLive,
  type BuiltSitemap,
  type FoundDeps,
  type FoundStatus,
  type NsLookup,
} from './getfound';

/**
 * get_found, for the owner's AI: everything it can do by itself, in one answer. The only thing it can't do is
 * the Google sign-in, which is the owner's own account: that is one link. So the order it gives is: send the
 * link, call again, add every file at once, deploy once, call with deployed: true.
 */

/**
 * Past this, the sitemap is too long to hand over in one answer: the owner downloads it, or the framework
 * makes it.
 */
const INLINE_MAX = 1_000;

interface AgentFile {
  path: string;
  contents: string;
  /** where it must answer once deployed */
  live_at: string;
  why: string;
}

interface AgentDeps extends FoundDeps {
  ns?: NsLookup;
  indexKey?: (site: Site) => Promise<{ key: string | null; keyFileUrl: string | null; verified: boolean }>;
  indexVerify?: (site: Site) => Promise<{ ok: boolean; message?: string }>;
  sitemap?: (site: Site) => Promise<BuiltSitemap>;
  live?: (site: Site) => Promise<{ live: boolean; url: string; robots: boolean; why: string | null }>;
  fetcher?: Fetcher;
}

async function verifyIndexNow(site: Site): Promise<{ ok: boolean; message?: string }> {
  if (!(await indexnow.status(site)).key) return { ok: false, message: 'its key is given below' };
  const r = await indexnow.verify(site);
  return { ok: r.ok, message: 'message' in r ? r.message : undefined };
}

const PUBLIC_NOTE =
  'Paths are for Next.js, Vite, Astro, Remix, Nuxt and most frameworks, where public/ is served at the top of the site. SvelteKit and Hugo use static/; a plain HTML site puts them next to index.html.';

export async function agentPlan(
  site: Site,
  opts: { deployed?: boolean; signInLink: string; dashboard: string },
  deps: AgentDeps = {},
) {
  const checked: Record<string, string> = {};
  let s: FoundStatus = await foundStatus(site, { admin: true, ns: deps.ns });
  const stepOf = (st: FoundStatus, id: string) => st.steps.find((x) => x.id === id)!;

  let sitemapLiveNow = false;
  if (opts.deployed) {
    if (!s.sitemap.found && !s.map) {
      const r = await (deps.live ?? ((x: Site) => whenSitemapLive(x, { fetcher: deps.fetcher })))(site);
      sitemapLiveNow = r.live;
      checked.sitemap = r.live
        ? `Live at ${r.url}. Reading it now, then it goes to Google and IndexNow by itself.${r.robots ? '' : ' Add the robots.txt line too.'}`
        : `Not live yet: ${r.why}`;
    }
    if (!s.bing.indexnow) {
      const r = await (deps.indexVerify ?? verifyIndexNow)(site);
      checked.bing = r.ok
        ? 'Bing has its key: every page you publish now reaches it by itself.'
        : `IndexNow file not live yet: ${r.message ?? 'not there'}`;
    }
    if (stepOf(s, 'proof').state === 'next') checked.google = checkWords(await checkAndVerify(site, deps));
    s = await foundStatus(site, { admin: true, ns: deps.ns });
  }

  const files: AgentFile[] = [];
  let sitemapNote: string | null = null;
  let robotsLine: string | null = null;
  if (!s.sitemap.found && !s.map && !sitemapLiveNow) {
    const b =
      cachedSitemap(site.id) ??
      (await (deps.sitemap ?? ((x: Site) => buildSitemap(x, { fetcher: deps.fetcher })))(site));
    robotsLine = b.robotsLine;
    if (b.count <= INLINE_MAX)
      files.push({
        path: 'public/sitemap.xml',
        contents: b.xml,
        live_at: b.url,
        why: `The list of your ${b.count} real pages, for Google and Bing.`,
      });
    else
      sitemapNote = `The sitemap has ${b.count} pages, too many to hand over here. Use the framework's own sitemap (Next.js app/sitemap.ts, Astro @astrojs/sitemap), or the owner downloads it in RankTape: ${opts.dashboard}.`;
    const left = b.left.broken + b.left.moved + b.left.hidden;
    if (left)
      sitemapNote = `${sitemapNote ? `${sitemapNote} ` : ''}${left} pages were left out because they were broken, moved or hidden from search.`;
  }
  if (!s.bing.indexnow) {
    const k = await (deps.indexKey ?? (async (x: Site) => indexnow.ensureKey(x)))(site);
    if (k.key && k.keyFileUrl && !k.verified)
      files.push({
        path: `public/${k.key}.txt`,
        contents: k.key,
        live_at: k.keyFileUrl,
        why: 'IndexNow: proves the site to Bing, so every new page reaches it by itself.',
      });
  }
  const proof = s.proof;
  if (proof?.file)
    files.push({
      path: proof.file.path,
      contents: proof.file.contents,
      live_at: proof.file.url,
      why: "Google's proof that the site is the owner's.",
    });

  const google = stepOf(s, 'google');
  const owner_step =
    google.state === 'next'
      ? `Only the owner can sign in to Google. Send them this link; it opens Google's own sign-in: ${opts.signInLink}. Then call get_found again: Google's proof file comes with the others, so everything goes out in one deploy.`
      : google.state === 'waiting'
        ? "Google sign-in isn't switched on on this RankTape server yet, so the site can't be added to Google from here. Nothing to do on your side."
        : null;
  const done = s.steps.every((x) => x.state === 'done');
  // One deploy for everything: while the Google sign-in is still to come, its file is too, so the AI waits
  // for it.
  const then = done
    ? 'Everything is done. Google and Bing hear about new pages by themselves.'
    : google.state === 'next'
      ? 'Send the owner the link in owner_step first. When they say they signed in, call get_found again and add every file it gives in one deploy.'
      : files.length
        ? `Add ${files.length === 1 ? 'this file' : `these ${files.length} files`} exactly as given${robotsLine ? ', add the robots.txt line' : ''}, and deploy once. Then call get_found with deployed: true. ${PUBLIC_NOTE}`
        : 'Nothing to add now: the live site is being read. Call get_found again in a minute.';
  return {
    steps: s.steps.map((x) => ({ step: x.id, state: x.state, line: x.line })),
    done,
    ...(Object.keys(checked).length ? { checked } : {}),
    ...(owner_step ? { owner_step } : {}),
    files_to_add: files,
    ...(robotsLine ? { robots_txt_line: robotsLine } : {}),
    ...(sitemapNote ? { sitemap_note: sitemapNote } : {}),
    // Other ways to prove the site, when a file can't be added: a tag in the home page's head, or a DNS
    // record.
    ...(proof?.meta || proof?.dns
      ? {
          or_instead_of_google_file: {
            meta_tag_in_head: proof.meta,
            dns_txt_record: proof.dns ? { name: proof.dns.name, value: proof.dns.value } : null,
          },
        }
      : {}),
    ...(s.property && !s.bing.said
      ? {
          optional_for_the_owner: `To see the site in Bing Webmaster Tools too: ${s.bing.start}, then ${s.bing.steps.join(' ')}`,
        }
      : {}),
    then,
  };
}

/**
 * Where each page is in Google, for the owner's AI: how many got in, what holds the others back, and which
 * ones left.
 */
export async function pagesInGoogle(site: Site, now = Date.now()) {
  const m = await mapView(site, now);
  if (!m?.count)
    return {
      pages: 0,
      note: 'RankTape has not looked at this site yet. It does by itself, within a few hours of the site being added.',
    };
  const asked = m.count - m.stages.unasked;
  const day = (at: number) => new Date(at).toISOString().slice(0, 10);
  return {
    pages: m.count,
    map: m.url,
    google: m.google.says,
    ...(asked
      ? {
          asked_google_about: asked,
          in_google: m.stages.kept,
          read_but_not_kept: m.stages.read,
          known_but_not_read: m.stages.known,
          not_known: m.stages.unknown,
          stopped: m.stages.stopped,
        }
      : {}),
    ...(m.gate
      ? {
          what_gets_in: {
            rule: `${m.gate.sides[0]}: ${m.gate.with.kept} of ${m.gate.with.of} kept. ${m.gate.sides[1]}: ${m.gate.without.kept} of ${m.gate.without.of} kept.`,
            note: "What parts this site's kept pages from the rest so far. Not a rule of Google's.",
            job: m.gate.job,
          },
        }
      : {}),
    held_back: m.held.map((h) => ({ why: h.says, fix: h.fix, pages: h.n, some: h.pages.slice(0, 20) })),
    ...(m.ask?.now.length
      ? {
          ask_google_today: {
            pages: m.ask.now.map((p) => ({ page: p.path, open: p.href })),
            how: 'Only the owner can: on each link, press "Request indexing". Google has no way for an app to do it, and takes only a few a day.',
          },
        }
      : {}),
    ...(m.ask?.asked.length
      ? {
          asked_google_for: m.ask.asked.slice(0, 20).map((a) => ({
            page: a.path,
            on: day(a.at),
            google_came_after_hours: a.came === null ? null : Math.max(1, Math.round(a.came / 3_600_000)),
            in_google_now: a.stage === 'kept',
          })),
        }
      : {}),
    left_google: m.left.map((l) => ({
      page: l.path,
      last_seen_in_google: day(l.from),
      gone_by: day(l.at),
      why: l.why || 'Google did not say',
      ...(l.fix ? { fix: l.fix } : {}),
      // Said as what it is: the release that came between, not proof that it did it.
      ...(l.release ? { release_in_between: { what: l.release.says, on: day(l.release.at) } } : {}),
    })),
    note: asked
      ? "The site needs no sitemap file: RankTape keeps the map and gives it to Google. Start with left_google (compare the page with the version before that release), then held_back. Don't add a sitemap for these pages."
      : 'The site needs no sitemap file: RankTape keeps the map. Once the owner connects Google (get_found gives the link), this says where each page is.',
  };
}
