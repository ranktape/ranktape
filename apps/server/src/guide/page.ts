import { wordmarkSvg, FAVICON } from '@ranktape/shared';
import { GUIDES, type Guide, type GuideArea } from '@ranktape/shared/src/guides';
import { config } from '../config';
import { shotsOf } from './pictures';
import { openLink, wayWords } from './answer';

/**
 * The picture guide anyone can open: /how lists every guide, /how/<id> shows one, each step with its real
 * screen and a ring round the button. An AI app that can't show our card gives this link, and so does the
 * command line. Plain HTML from the server: no script, no cookie, nothing from another address. The shop in
 * the pictures is made up.
 */
const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const rich = (s: string): string => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');

const STYLE = `
:root{color-scheme:light dark;--page:#f5f5f3;--surface:#fff;--ink:#0b0d0c;--ink-2:#2f3331;--muted:#5f6461;--line:rgba(10,20,14,.1);--hover:rgba(10,20,14,.045);--ring:#0b7a43;--veil:rgba(11,13,12,.07)}
@media (prefers-color-scheme:dark){:root{--page:#181818;--surface:#202020;--ink:#f3f3f3;--ink-2:#cfcfcf;--muted:#a6a6a6;--line:rgba(255,255,255,.12);--hover:rgba(255,255,255,.06)}}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--ink-2);font:17px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,system-ui,sans-serif;-webkit-text-size-adjust:100%;-webkit-font-smoothing:antialiased}
main{max-width:820px;margin:0 auto;padding:24px 20px 80px}
header{display:flex;align-items:center;justify-content:space-between;margin-bottom:40px}
header a{color:var(--ink);text-decoration:none;display:inline-flex;align-items:center;min-height:44px}
header .all{color:var(--muted);font-size:16px;padding:0 12px;border-radius:10px}
header .all:hover{background:var(--hover);color:var(--ink)}
h1{color:var(--ink);font-size:clamp(30px,6vw,42px);line-height:1.12;letter-spacing:-.028em;margin:0 0 12px;text-wrap:balance}
.lead{font-size:19px;margin:0 0 10px;max-width:58ch}
.way{color:var(--muted);font-size:16px;margin:0 0 26px}
.go{display:inline-flex;align-items:center;min-height:48px;padding:0 20px;border-radius:12px;background:var(--ink);color:var(--page);font-weight:600;text-decoration:none}
.go:active{transform:scale(.98)}
ol{list-style:none;margin:48px 0 0;padding:0;display:grid;gap:44px}
li{margin:0}
.say{display:flex;gap:14px;font-size:18px;margin:0 0 14px}
.say i{flex:none;font-style:normal;font-weight:600;color:var(--muted);min-width:1ch;font-variant-numeric:tabular-nums}
b{color:var(--ink);font-weight:600}
figure{position:relative;margin:0;border-radius:16px;overflow:hidden;box-shadow:0 0 0 1px var(--line),0 12px 32px -18px rgba(0,0,0,.35);aspect-ratio:900/560;background:var(--surface)}
figure img{display:block;width:100%;height:100%}
figure span{position:absolute;border-radius:12px;box-shadow:0 0 0 3px var(--ring),0 0 0 2000px var(--veil);animation:land .5s cubic-bezier(.22,.8,.24,1) both}
@keyframes land{from{opacity:0;transform:scale(1.18)}}
.done{margin:44px 0 0;padding:18px 20px;border-radius:14px;background:var(--hover)}
h2{color:var(--ink);font-size:21px;letter-spacing:-.015em;margin:52px 0 8px}
.list{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:2px 16px;margin:0 -12px;padding:0}
.list a{color:var(--ink-2);text-decoration:none;padding:10px 12px;border-radius:10px;min-height:44px}
.list a:hover{background:var(--hover);color:var(--ink)}
:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
@media (max-width:560px){figure{border-radius:12px}figure span{border-radius:8px;box-shadow:0 0 0 2px var(--ring),0 0 0 2000px var(--veil)}}
@media (prefers-reduced-motion:reduce){figure span{animation:none}}`;

const page = (
  title: string,
  about: string,
  path: string,
  body: string,
  all = true,
) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · RankTape</title><meta name="description" content="${esc(about)}"><link rel="canonical" href="${config.appUrl}${path}"><link rel="icon" href="${FAVICON}">
<style>${STYLE}</style></head><body><main><header><a href="${config.appUrl}/" aria-label="RankTape">${wordmarkSvg(22)}</a>${all ? '<a class="all" href="/how">All guides</a>' : ''}</header>${body}</main></body></html>`;

export function guidePage(g: Guide): string {
  const shots = shotsOf(g.id);
  const steps = g.steps
    .map((s, i) => {
      const shot = shots[i];
      const [x, y, w, h] = shot?.box ?? [0, 0, 0, 0];
      // A little air round the button.
      const ring = shot
        ? `<span style="left:${(x / 10 - 0.7).toFixed(1)}%;top:${(y / 10 - 1.1).toFixed(1)}%;width:${(w / 10 + 1.4).toFixed(1)}%;height:${(h / 10 + 2.2).toFixed(1)}%"></span>`
        : '';
      return `<li><p class="say"><i>${i + 1}</i><span>${rich(s.do)}</span></p>${shot ? `<figure><img src="/how/pictures/${shot.pic}" width="900" height="560" alt="The RankTape screen for step ${i + 1}: ${esc(s.do.replaceAll('**', ''))}"${i ? ' loading="lazy"' : ''}>${ring}</figure>` : ''}</li>`;
    })
    .join('');
  const near = GUIDES.filter(
    (x) => x.area === g.area && x.id !== g.id && !x.id.startsWith('install-') && !x.id.startsWith('connect-'),
  ).slice(0, 6);
  return page(
    g.title,
    g.gives,
    `/how/${g.id}`,
    `<h1>${esc(g.title)}</h1><p class="lead">${esc(g.gives)}</p><p class="way">${esc(wayWords(g))}</p><a class="go" href="${esc(openLink(g))}">Show me on my own screen</a>
<ol>${steps}</ol><p class="done"><b>It worked when:</b> ${rich(g.then)}</p>
${near.length ? `<h2>More like this</h2><div class="list">${near.map((x) => `<a href="/how/${x.id}">${esc(x.title)}</a>`).join('')}</div>` : ''}`,
  );
}

export function guidesPage(): string {
  const areas = [...new Set(GUIDES.map((g) => g.area))] as GuideArea[];
  return page(
    'How to do anything in RankTape',
    'Every screen of RankTape, step by step, with pictures.',
    '/how',
    `<h1>How to do anything here</h1><p class="lead">Each one with its real screens. Or ask your AI: “How do I connect my payments in RankTape?”</p>
${areas
  .map(
    (a) =>
      `<h2>${a}</h2><div class="list">${GUIDES.filter((g) => g.area === a)
        .map((g) => `<a href="/how/${g.id}">${esc(g.title)}</a>`)
        .join('')}</div>`,
  )
  .join('')}`,
    false,
  );
}
