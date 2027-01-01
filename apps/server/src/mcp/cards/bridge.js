// The part every RankTape card shares: the MCP Apps bridge (JSON-RPC over postMessage, spec 2026-01-26) and the only
// ways a card puts anything on screen. Words and numbers go in as text nodes, never as markup, so nothing a stranger
// typed into a page title can become HTML. The card makes no network requests: everything comes through the host.
// Plain browser JavaScript, inlined into each card by ../cards.ts; cards.test.ts runs it against a stand-in page.
'use strict';

// The SVG namespace is a name, not an address: nothing is ever fetched from it.
const SVG = 'http://www.w3.org/2000/svg';
const root = document.getElementById('card');
const st = { ctx: {}, caps: {}, input: {}, result: null, ready: false, busy: false };
const waiting = new Map();
let nextId = 1;
let render = () => {};

const post = (msg) => window.parent.postMessage(msg, '*');
function ask(method, params) {
  const id = nextId++;
  post({ jsonrpc: '2.0', id, method, params });
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    setTimeout(() => {
      if (waiting.delete(id)) reject(new Error('The chat did not answer.'));
    }, 30000);
  });
}
const notify = (method, params) => post({ jsonrpc: '2.0', method, params: params || {} });

/** An element. Attributes are set one by one (never parsed); a name starting with "on" is refused. */
function h(tag, attrs, kids) {
  return fill(document.createElement(tag), attrs, kids);
}
function s(tag, attrs, kids) {
  return fill(document.createElementNS(SVG, tag), attrs, kids);
}
function fill(el, attrs, kids) {
  for (const k in attrs || {}) {
    const v = attrs[k];
    if (v === undefined || v === null || v === false) continue;
    if (/^on/i.test(k)) throw new Error('No inline handlers: ' + k);
    if (k === 'text') el.textContent = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of [].concat(kids || [])) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.appendChild(typeof kid === 'object' ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
const on = (el, type, fn) => (el.addEventListener(type, fn), el);
const mount = (...nodes) => root.replaceChildren(...nodes.filter(Boolean));

// ---- numbers and dates, in the owner's own language -------------------------------------------------------------
const lang = () => (typeof st.ctx.locale === 'string' && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(st.ctx.locale) ? st.ctx.locale : 'en-US');
const real = (n) => typeof n === 'number' && Number.isFinite(n);
function num(n) {
  if (!real(n)) return '–';
  return new Intl.NumberFormat(lang(), { maximumFractionDigits: 0 }).format(n);
}
function money(n, cur) {
  if (!real(n)) return '–';
  const code = typeof cur === 'string' && /^[A-Z]{3}$/.test(cur) ? cur : null;
  try {
    if (code) return new Intl.NumberFormat(lang(), { style: 'currency', currency: code, maximumFractionDigits: Math.abs(n) >= 1000 ? 0 : 2 }).format(n);
  } catch (e) {
    console.warn('[ranktape card] currency', code, e);
  }
  return new Intl.NumberFormat(lang(), { maximumFractionDigits: 2 }).format(n);
}
/** A share as a whole percent with its sign, like "+18%". */
function pct(x) {
  if (!real(x)) return '–';
  const p = Math.round(x * 100);
  return (p > 0 ? '+' : p < 0 ? '−' : '') + new Intl.NumberFormat(lang()).format(Math.abs(p)) + '%';
}
/** "3 Dec" (or "3 Dec 2025" outside this year) from a date key like 2026-12-03, or from a time in milliseconds. */
function day(v) {
  let d = null;
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) d = new Date(v.slice(0, 10) + 'T12:00:00Z');
  else if (real(v)) d = new Date(v);
  if (!d || Number.isNaN(d.getTime())) return '–';
  const tz = typeof v === 'string' ? 'UTC' : typeof st.ctx.timeZone === 'string' ? st.ctx.timeZone : undefined;
  const opts = { day: 'numeric', month: 'short', timeZone: tz };
  if (d.getUTCFullYear() !== new Date().getUTCFullYear()) opts.year = 'numeric';
  try {
    return new Intl.DateTimeFormat(lang(), opts).format(d);
  } catch (e) {
    console.warn('[ranktape card] date', e);
    return new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(d);
  }
}
const str = (v) => (typeof v === 'string' ? v : '');

// ---- what the host sends ----------------------------------------------------------------------------------------
/** The tool's answer: the same JSON text every AI app gets, and the extras only a card gets (_meta, hidden from the AI). */
function answerOf(result) {
  if (!result || typeof result !== 'object') return null;
  let text = '';
  for (const part of Array.isArray(result.content) ? result.content : []) {
    if (part && part.type === 'text' && typeof part.text === 'string') {
      text = part.text;
      break;
    }
  }
  if (result.isError) return { error: text || 'That did not work.' };
  let body = null;
  try {
    body = JSON.parse(text);
  } catch (e) {
    return { error: text || 'That did not work.' };
  }
  const meta = result._meta && typeof result._meta === 'object' ? result._meta['ranktape/card'] : null;
  return { body: body && typeof body === 'object' ? body : null, extra: meta && typeof meta === 'object' ? meta : {} };
}

function theme(t) {
  const dark = t === 'dark' || (t !== 'light' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
}
function context(c) {
  if (!c || typeof c !== 'object') return;
  Object.assign(st.ctx, c);
  if ('theme' in c) theme(c.theme);
  const dims = st.ctx.containerDimensions;
  document.documentElement.classList.toggle('fixed', Boolean(dims && typeof dims.height === 'number'));
}

window.addEventListener('message', (e) => {
  if (e.source !== window.parent) return;
  const m = e.data;
  if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0') return;
  if (m.method === undefined && m.id !== undefined) {
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    if (m.error) w.reject(new Error(str(m.error.message) || 'The chat said no.'));
    else w.resolve(m.result);
    return;
  }
  const p = m.params || {};
  if (m.method === 'ui/notifications/tool-input') st.input = p.arguments && typeof p.arguments === 'object' ? p.arguments : {};
  else if (m.method === 'ui/notifications/tool-result') {
    st.result = answerOf(p);
    render();
  } else if (m.method === 'ui/notifications/tool-cancelled') {
    if (!st.result) st.result = { error: 'Stopped before it finished.' };
    render();
  } else if (m.method === 'ui/notifications/host-context-changed') {
    context(p);
    render();
  } else if (m.method === 'ui/resource-teardown' || m.method === 'ping') {
    if (m.id !== undefined) post({ jsonrpc: '2.0', id: m.id, result: {} });
  }
});

/** Run one of our tools through the host, and draw its answer. Only what the owner pressed calls this. */
async function call(name, args) {
  if (!st.caps.serverTools || st.busy) return;
  st.busy = true;
  render();
  try {
    const r = answerOf(await ask('tools/call', { name, arguments: args }));
    if (r && r.error && st.result && st.result.body) st.result.note = r.error;
    else st.result = r;
  } catch (e) {
    if (st.result) st.result.note = 'That did not load just now. Try again in a moment.';
    console.warn('[ranktape card] ' + name, e);
  } finally {
    st.busy = false;
    render();
  }
}

/** Ask one of our tools again without anybody pressing, and draw what it says. False when the chat won't, or it failed. */
async function again(name, args) {
  if (!st.caps.serverTools) return false;
  if (st.busy) return true;
  try {
    const r = answerOf(await ask('tools/call', { name, arguments: args }));
    if (!r || r.error) return false;
    st.result = r;
    render();
    return true;
  } catch (e) {
    console.warn('[ranktape card] ' + name, e);
    return false;
  }
}

/** Whether the chat can show a card this way: "pip" keeps it in sight while the chat goes on. */
const canShow = (mode) => Array.isArray(st.ctx.availableDisplayModes) && st.ctx.availableDisplayModes.includes(mode);
/** Ask for it. The chat may say no, and then the card stays as it is. */
async function showAs(mode) {
  try {
    const r = await ask('ui/request-display-mode', { mode });
    if (r && typeof r.mode === 'string') st.ctx.displayMode = r.mode;
  } catch (e) {
    console.warn('[ranktape card] show as ' + mode, e);
  }
  render();
}

/** Quietly tell the AI what the owner is looking at. The host keeps only the latest and reads it on the next turn. */
let telling = 0;
function tell(text) {
  clearTimeout(telling);
  telling = setTimeout(() => {
    ask('ui/update-model-context', { content: [{ type: 'text', text: String(text).slice(0, 600) }] }).catch((e) => console.warn('[ranktape card] context', e));
  }, 500);
}

/** Put a message in the chat as the owner, only when they press the button that says so. */
const say = (text) => ask('ui/message', { role: 'user', content: { type: 'text', text: String(text).slice(0, 600) } });

/** The words for the site in the question, when the AI named one. */
const siteName = () => (typeof st.input.site === 'string' ? st.input.site.slice(0, 120) : '');
const siteArgs = () => (siteName() ? { site: st.input.site } : {});

/** `modes`: the ways this card can be shown. The chat never picks one that isn't said here. */
function start(draw, modes) {
  render = () => {
    try {
      draw(st);
    } catch (e) {
      console.error('[ranktape card] draw', e);
      mount(h('p', { class: 'note', text: 'This card could not draw these numbers. The answer above has them all.' }));
    }
  };
  theme(undefined);
  render();
  if (typeof ResizeObserver === 'function') {
    let last = '';
    new ResizeObserver(() => {
      const el = document.documentElement;
      const size = { width: Math.ceil(el.scrollWidth), height: Math.ceil(el.scrollHeight) };
      if (size.width + 'x' + size.height === last) return;
      last = size.width + 'x' + size.height;
      notify('ui/notifications/size-changed', size);
    }).observe(document.body);
  }
  ask('ui/initialize', { appInfo: { name: 'RankTape', version: '1' }, appCapabilities: { availableDisplayModes: modes || ['inline'] }, protocolVersion: '2026-01-26' })
    .then((r) => {
      st.caps = (r && r.hostCapabilities) || {};
      context(r && r.hostContext);
      st.ready = true;
      notify('ui/notifications/initialized', {});
      render();
    })
    .catch((e) => console.error('[ranktape card] initialize', e));
}
