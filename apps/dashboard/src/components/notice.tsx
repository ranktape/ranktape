import { useEffect, useState } from 'react';
import { useData } from '../api';
import { useApp } from '../context';
import { Icon } from './icons';
import { Button, Field, Input, Spinner, useCopy } from './ui';

interface NoticeAnswer {
  notice: { title: string; parts: Array<{ heading: string; lines: string[]; list?: boolean }> };
  text: string;
  html: string;
  facts: { recordings: boolean; privatePages: boolean; payments: boolean };
}

/**
 * A ready-made notice for visitors, for India's data rules (apps/server/src/legal/notice.ts): written from
 * what RankTape really keeps on this site, with this site's own switches, and a "Stop counting my visits"
 * button under it. The owner types their name and an email; nothing is saved but in this browser.
 */
export function NoticeTab() {
  const { base, site } = useApp();
  const key = `rt_notice_${site.id}`;
  const [form, setForm] = useState<{ owner: string; contact: string }>(() => {
    try {
      return { owner: site.name, contact: '', ...JSON.parse(localStorage.getItem(key) ?? '{}') };
    } catch {
      return { owner: site.name, contact: '' };
    }
  });
  // Asked a moment after typing stops, so each key press isn't a question.
  const [asked, setAsked] = useState(form);
  useEffect(() => {
    const t = setTimeout(() => {
      setAsked(form);
      try {
        localStorage.setItem(key, JSON.stringify(form));
      } catch {}
    }, 300);
    return () => clearTimeout(t);
  }, [form, key]);
  const q = new URLSearchParams({ owner: asked.owner, contact: asked.contact });
  const r = useData<NoticeAnswer>(`${base}/notice?${q}`);
  const [copied, copy] = useCopy();
  const [all, setAll] = useState(false);
  const d = r.data;
  const on = (yes: boolean, word: string) => (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[15px] ${yes ? 'bg-s1-wash text-s1-ink' : 'bg-hover text-muted'}`}
    >
      <Icon name={yes ? 'check' : 'minus'} size={14} /> {word}
    </span>
  );
  return (
    <div className="space-y-4">
      <section className="card space-y-4 p-6">
        <div>
          <h2 className="text-[20px] font-semibold tracking-tight">A notice for your visitors</h2>
          <p className="mt-1 max-w-[62ch] text-[16px] text-muted">
            Written from what RankTape really keeps on {site.domain}. India asks every site for one from 13 May 2027.
          </p>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Your business name">
            <Input value={form.owner} maxLength={80} onChange={(e) => setForm({ ...form, owner: e.target.value })} />
          </Field>
          <Field label="Email for privacy questions">
            <Input
              type="email"
              value={form.contact}
              maxLength={120}
              placeholder="privacy@yourdomain.com"
              onChange={(e) => setForm({ ...form, contact: e.target.value })}
            />
          </Field>
        </div>
        {d && (
          <div className="flex flex-wrap items-center gap-2" aria-label="Built for this site">
            {on(d.facts.recordings, 'Recordings')}
            {on(d.facts.privatePages, 'Private pages')}
            {on(d.facts.payments, 'Payments')}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            icon={copied === 'html' ? 'check' : 'code'}
            disabled={!d}
            onClick={() => d && copy(d.html, 'html')}
          >
            {copied === 'html' ? 'Copied' : 'Copy for your website'}
          </Button>
          <Button icon={copied === 'text' ? 'check' : 'copy'} disabled={!d} onClick={() => d && copy(d.text, 'text')}>
            {copied === 'text' ? 'Copied' : 'Copy as text'}
          </Button>
        </div>
        <p className="text-[15px] text-muted">Not legal advice: read it once before you publish it.</p>
      </section>

      <section className="card p-6" aria-label="Preview">
        {!d ? (
          <div className="grid h-40 place-items-center text-muted">
            {r.error ? <p className="text-[16px]">{r.error}</p> : <Spinner />}
          </div>
        ) : (
          <article className="max-w-[68ch] text-[16px] leading-relaxed">
            <h3 className="text-[20px] font-semibold tracking-tight">{d.notice.title}</h3>
            {(all ? d.notice.parts : d.notice.parts.slice(0, 1)).map((p, i) => (
              <div key={i} className="mt-4">
                {p.heading && <h4 className="mb-1 font-semibold">{p.heading}</h4>}
                {p.list ? (
                  <ul className="list-disc space-y-1 pl-5">
                    {p.lines.map((l) => (
                      <li key={l}>{l}</li>
                    ))}
                  </ul>
                ) : (
                  p.lines.map((l) => (
                    <p key={l} className={p.heading ? '' : 'text-muted'}>
                      {l}
                    </p>
                  ))
                )}
              </div>
            ))}
            {all && (
              <div className="mt-5">
                <span className="inline-flex h-10 items-center rounded-full bg-hover px-4 text-[16px] font-medium">
                  Stop counting my visits
                </span>
              </div>
            )}
            <button
              type="button"
              onClick={() => setAll(!all)}
              aria-expanded={all}
              className="press mt-4 inline-flex items-center gap-1 text-[16px] font-medium text-ink-2 hover:text-ink"
            >
              {all ? 'Show less' : 'Read the whole notice'}
              <Icon name="chevronDown" size={15} className={`transition-transform ${all ? 'rotate-180' : ''}`} />
            </button>
          </article>
        )}
      </section>
    </div>
  );
}
