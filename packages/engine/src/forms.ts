import { NodeType, parse, type HTMLElement } from 'node-html-parser';
import { calm } from './calm';

export type TypedKind = 'password' | 'email' | 'phone';
export interface OpenForm {
  what: TypedKind;
  fields: string[];
}

const RANK: Record<TypedKind, number> = { password: 0, email: 1, phone: 2 };
const attr = (el: HTMLElement, name: string): string => (el.getAttribute(name) ?? '').trim();
const has = (el: HTMLElement, name: string): boolean => el.hasAttribute(name);
const tagOf = (el: HTMLElement): string => (el.rawTagName ?? '').toLowerCase();

const TYPED = new Set([
  '',
  'text',
  'search',
  'url',
  'tel',
  'email',
  'password',
  'date',
  'month',
  'week',
  'time',
  'datetime-local',
  'number',
]);

function kindOf(field: HTMLElement): TypedKind | null {
  const type = attr(field, 'type').toLowerCase();
  if (type === 'password') return 'password';
  if (type === 'email') return 'email';
  if (type === 'tel') return 'phone';
  if (type && type !== 'text') return null;
  const says = `${attr(field, 'autocomplete')} ${attr(field, 'name')}`.toLowerCase();
  if (/(^|\s)(current-password|new-password)(\s|$)/.test(says)) return 'password';
  return /(^|\s)e-?mail(\s|$)/.test(says) ? 'email' : null;
}

interface Part {
  el: HTMLElement;
  tag: 'input' | 'button';
  off: boolean;
}

const TAKEN = /addEventListener\(\s*['"`]submit|\.onsubmit\s*=|\.on\(\s*['"`]submit|\.submit\(\s*(?:function|\()/;

function formsOf(root: HTMLElement): { forms: Array<{ form: HTMLElement; parts: Part[] }>; taken: boolean } {
  let taken = false;
  const parts = new Map<HTMLElement, Part[]>();
  const named = new Map<string, HTMLElement>();
  const elsewhere: Array<{ id: string; part: Part }> = [];
  const left: Array<{ el: HTMLElement; form: HTMLElement | null; off: boolean }> = [
    { el: root, form: null, off: false },
  ];
  while (left.length) {
    const { el, form, off } = left.pop()!;
    const tag = tagOf(el);
    if (tag === 'template') continue;
    if (tag === 'script') {
      taken ||= !has(el, 'src') && TAKEN.test(el.rawText);
      continue;
    }
    let around = form;
    if (tag === 'form' && !form) {
      around = el;
      parts.set(el, []);
      const id = attr(el, 'id');
      if (id && !named.has(id)) named.set(id, el);
    }
    if (tag === 'input' || tag === 'button') {
      const part: Part = { el, tag, off: off || has(el, 'disabled') };
      if (has(el, 'form')) elsewhere.push({ id: attr(el, 'form'), part });
      else if (form) parts.get(form)!.push(part);
    }
    const within = off || (tag === 'fieldset' && has(el, 'disabled'));
    for (let i = el.childNodes.length - 1; i >= 0; i--) {
      const n = el.childNodes[i]!;
      if (n.nodeType === NodeType.ELEMENT_NODE) left.push({ el: n as HTMLElement, form: around, off: within });
    }
  }
  for (const { id, part } of elsewhere) parts.get(named.get(id)!)?.push(part);
  return { forms: [...parts].map(([form, mine]) => ({ form, parts: mine })), taken };
}

const sends = ({ el, tag }: Part): boolean => {
  const type = attr(el, 'type').toLowerCase();
  return tag === 'button' ? type !== 'button' && type !== 'reset' : type === 'submit' || type === 'image';
};
const quiet = (method: string, action: string): boolean =>
  ['post', 'dialog'].includes(method.toLowerCase()) || /^javascript:/i.test(action);

export function openForms(html: string): OpenForm[] {
  if (!/<form[\s>]/i.test(html)) return [];
  return openFormsIn(
    parse(calm(html), { comment: false, blockTextElements: { script: true, style: true, noscript: true, pre: true } }),
  );
}

export function openFormsIn(root: HTMLElement): OpenForm[] {
  const out: OpenForm[] = [];
  const { forms, taken } = formsOf(root);
  if (taken) return out;
  for (const { form, parts } of forms) {
    if (has(form, 'onsubmit')) continue;
    const button = parts.find(sends);
    if (button) {
      if (button.off || has(button.el, 'onclick')) continue;
      if (
        quiet(
          attr(button.el, 'formmethod') || attr(form, 'method'),
          attr(button.el, 'formaction') || attr(form, 'action'),
        )
      )
        continue;
    } else {
      if (quiet(attr(form, 'method'), attr(form, 'action'))) continue;
      if (parts.filter((p) => p.tag === 'input' && TYPED.has(attr(p.el, 'type').toLowerCase())).length !== 1) continue;
    }
    const told = parts
      .flatMap((p) => {
        const name = attr(p.el, 'name');
        const what = p.tag === 'input' && name && !p.off ? kindOf(p.el) : null;
        return what ? [{ what, name: name.slice(0, 40) }] : [];
      })
      .sort((a, b) => RANK[a.what] - RANK[b.what]);
    if (told.length) out.push({ what: told[0]!.what, fields: [...new Set(told.map((x) => x.name))].slice(0, 5) });
  }
  return out.sort((a, b) => RANK[a.what] - RANK[b.what]);
}
