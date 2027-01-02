import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atOnce } from '../lib/gently';
import { proofOf } from './asks';
import { codeOf, undraw } from './drawn';
import { readFront } from './front';
import { stopwatch } from '../../../../packages/engine/src/broken.testing';

const draw = (code: string) => atOnce(undraw(code));
const answers = (html: string) => Object.fromEntries(proofOf(atOnce(readFront(html, 'mine.com')), 'mine.com'));

describe('a real app, packed the way real ones are', () => {
  const dir = mkdtempSync(join(tmpdir(), 'undraw-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  // With the dashboard's own React.
  const react: Bun.BunPlugin = {
    name: 'react',
    setup: (b) =>
      void b.onResolve({ filter: /^react(-dom)?(\/|$)/ }, ({ path }) => ({
        path: Bun.resolveSync(path, join(import.meta.dir, '../../../dashboard')),
      })),
  };
  const files: Record<string, string> = {
    'main.tsx': `import { createRoot } from 'react-dom/client'; import { App } from './App'; createRoot(document.getElementById('root')!).render(<App />);`,
    'App.tsx': `import { lazy, Suspense } from 'react'; import Index from './Index';
      const Foot = lazy(() => import('./Foot')); const Docs = lazy(() => import('./Docs'));
      const Settings = () => <h2>Your secret plan costs $99 a month</h2>;
      const Route = (p: { path: string; element: any }) => (location.pathname === p.path ? p.element : null);
      export const App = () => <Suspense fallback={<p>Loading</p>}><Route path="/" element={<Index />} /><Route path="/docs" element={<Docs />} /><Route path="/settings" element={<Settings />} /><Foot /></Suspense>;`,
    'Index.tsx': `import { useState } from 'react';
      const faqs = [{ question: 'Is it free?', answer: 'For a week.' }, { question: 'Can I leave?', answer: 'Any day.' }, { question: 'Where are my files?', answer: 'With you.' }];
      const nowhere = [{ title: 'Trusted by 900+ teams' }]; export const other = () => nowhere;
      const Title = ({ children }: any) => <h2 className="text-3xl">{children}</h2>;
      export default function Index() {
        const [n, set] = useState(0);
        return <main><h1>Invoices in a <span>minute</span></h1><a href="/blog">Read us</a><button onClick={() => set(n + 1)}>Get started</button><Title>Simple pricing</Title>
          {[9, 29].map((p) => <p key={p}>{\`$\${p} a month\`}</p>)}{faqs.map((f) => <details key={f.question}><summary>{f.question}</summary>{f.answer}</details>)}<p>{n > 3 ? 'many' : "it's you"}</p></main>;
      }`,
    'Foot.tsx': `export default () => <footer><a href="https://discord.gg/abc">Chat</a></footer>;`,
    'Docs.tsx': `export default () => <h1>The documents</h1>;`,
  };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  const pack = async (minify: boolean) =>
    (
      await Bun.build({
        entrypoints: [join(dir, 'main.tsx')],
        minify,
        splitting: minify,
        plugins: [react],
        define: { 'process.env.NODE_ENV': '"production"' },
      })
    ).outputs;

  test('its first page comes back out of the code: headings, links, buttons, a price in a text, the questions', async () => {
    const [main] = await pack(true);
    const { html, words, later } = draw(await main!.text());
    expect(html).toContain('<h1>');
    expect(html).toContain('Invoices in a <span>minute</span>');
    expect(html).toContain('<a href="/blog">Read us</a>');
    expect(html).toContain('<button>Get started</button>');
    expect(html).toContain("it's you");
    expect(answers(html)).toEqual({ prices: '“Simple pricing”', blog: '/blog', docs: '“Is it free?”' });
    expect(words).toBeGreaterThan(10);
    // Not the page of the settings, not a list nobody shows, and of the two files that come later only the
    // one it uses.
    expect(html).not.toContain('secret plan');
    expect(html).not.toContain('900+');
    expect(later.length).toBe(1);
  });

  test('code nobody made small says the same', async () => {
    const [main] = await pack(false);
    expect(answers(draw(await main!.text()).html)).toMatchObject({
      prices: '“Simple pricing”',
      blog: '/blog',
      docs: '“Is it free?”',
      community: 'discord.gg/abc',
    });
  });
});

describe('the many ways it is written', () => {
  const same = '<h2>Simple pricing</h2><a href="/blog">Read us</a>';
  test.each([
    [
      'esbuild',
      'const A=()=>s.jsxs("main",{children:[s.jsx("h2",{className:"x",children:"Simple pricing"}),s.jsx("a",{href:"/blog",children:"Read us"})]});R.createRoot(q).render(s.jsx(A,{}));',
    ],
    [
      'rolldown',
      'var A=()=>(0,p.jsxs)(`main`,{children:[(0,p.jsx)(`h2`,{children:`Simple pricing`}),(0,p.jsx)(`a`,{href:`/blog`,children:`Read us`})]});(0,d.createRoot)(q).render((0,p.jsx)(A,{}));',
    ],
    [
      'a packer that renames what draws',
      'var A=()=>Gu("main",{children:[I("h2",{children:"Simple pricing"}),I("a",{href:"/blog",children:"Read us"})]});R.render(I(A,{}));',
    ],
    [
      'React before 2020, words behind the props',
      'const A=()=>e.createElement("main",null,e.createElement("h2",{className:"x"},"Simple pricing"),e.createElement("a",{href:"/blog"},"Read us"));R.render(e.createElement(A,null),q);',
    ],
    [
      'webpack: everything inside one function',
      '(()=>{var t={1:(e,t,n)=>{t.A=()=>(0,r.jsxs)("main",{children:[(0,r.jsx)("h2",{children:"Simple pricing"}),(0,r.jsx)("a",{href:"/blog",children:"Read us"})]})}};n(1);a.createRoot(q).render((0,r.jsx)(t.A,{}))})();',
    ],
    [
      'Vue',
      'const a={class:"x"},A=(q,z)=>(k(),H("main",null,[P("h2",a,"Simple pricing",-1),P("a",{href:"/blog"},"Read us")]));m(A).mount("#app")',
    ],
  ])('%s', (_, code) => {
    expect(draw(code).html.replace(/<\/?main>|<\/?div>/g, '')).toBe(same);
  });

  /** What stands inside <main>, and the lists after it. */
  const first = (inside: string, more = '') =>
    draw(`${more}const A=()=>s.jsx("main",{children:${inside}});R.createRoot(q).render(s.jsx(A,{}));`)
      .html.replaceAll('<div></div>', '')
      .replace(/<\/?main>/g, '|')
      .replace(/\s+/g, ' ');
  test('a text with gaps, in a text with gaps; a pattern with marks in it; a division', () => {
    expect(first('s.jsx("p",{children:`from ${n?`$${a[`x`]}`:"free"} to ${b/2} a month`})')).toBe(
      '|<p>from $ x free to a month</p>|',
    );
    expect(first('[a.replace(/["\'`]/g,"")/2,s.jsx("h2",{children:"Next"})]')).toContain('<h2>Next</h2>');
    expect(first('s.jsx("p",{children:"It\\u2019s \\"fine\\" \\x26 good\\n"})')).toBe(
      '|<p>It’s &quot;fine&quot; &amp; good </p>|',
    );
  });
  test('what has a name is said, what only dresses it is not', () => {
    expect(
      first(
        's.jsx(Card,{title:"Simple pricing",icon:"star",className:"p-4 text-xl",description:"Pay by the month",id:"plans"})',
      ),
    ).toBe('|<dt>Simple pricing</dt> Pay by the month<div id="plans"></div>|');
    expect(
      first(
        'Q.map(x=>s.jsx("h3",{children:x.t}))',
        'const Q=[{t:"Who is it for?",variant:"wide"}],Z=[{title:"Nowhere"}];',
      ),
    ).toBe('|<h3></h3>| Who is it for?');
    expect(first('s.jsx("p",{onClick:()=>{if(typeof x=="string")go("/hidden")},children:"Go"})')).toBe('|<p>Go</p>|');
  });
  test('a door to another page is not this page, however it is hung', () => {
    const pages = 'const S=()=>s.jsx("h2",{children:"Settings"}),H=()=>s.jsx("h1",{children:"Home"});';
    expect(first('[s.jsx(T,{path:"/",component:H}),s.jsx(T,{path:"/settings",component:S})]', pages)).toBe(
      '||<h1>Home</h1>',
    );
    expect(
      first('s.jsx(T,{path:"/",element:s.jsx(H,{}),children:s.jsx(T,{path:"settings",element:s.jsx(S,{})})})', pages),
    ).not.toContain('Settings');
    // Its element may stand before its path, and the line of an icon is no path.
    expect(first('s.jsx(T,{element:s.jsx(S,{}),path:"/settings"})', pages)).not.toContain('Settings');
    expect(first('s.jsx(Card,{path:"M12 2v4",title:"Fast"})')).toContain('<dt>Fast</dt>');
    // A list of places to go is a list of links.
    expect(
      first('N.map(n=>s.jsx("a",{href:n.path,children:n.label}))', 'const N=[{path:"/pricing",label:"What you pay"}];'),
    ).toContain('<a href="/pricing"></a>');
  });
});

test('the files of code are the site’s own: the module of today, or the last of the older kind', () => {
  const page =
    '<script src="https://cdn.other.com/t.js" type="module"></script><script>go()</script><script type="module" crossorigin src="/assets/index-Ab1.js"></script><script src="/~badge.js" defer></script>';
  expect(codeOf(page, 'https://mine.com/')).toEqual(['https://mine.com/assets/index-Ab1.js']);
  expect(
    codeOf(
      "<script defer src='/s/a.js'></script><script defer src=/s/b.js></script><script defer src=./s/main.js></script>",
      'https://mine.com/x/',
    ),
  ).toEqual(['https://mine.com/s/b.js', 'https://mine.com/x/s/main.js']);
  expect(
    codeOf(
      '<script src="data:text/javascript,1"></script><script src="http://["></script><script src=""></script>',
      'https://mine.com/',
    ).filter((u) => u !== 'https://mine.com/'),
  ).toEqual([]);
});

test('a file made to be hard is given up on, or read in small steps', () => {
  const fill = (s: string, n = 1_000_000) => s.repeat(Math.ceil(n / s.length)).slice(0, n);
  const hard = {
    round: fill('('),
    pairs: fill('{}'),
    ticks: fill('`'),
    gaps: fill('`${'),
    'marks never closed': fill('\\"'),
    'a mark and marks that do not count': `"${fill('\\"')}`,
    patterns: fill('(/a[/'),
    notes: fill('/*'),
    drawings: fill('jsx("a",{'),
    'drawn in drawn': fill('jsx("p",{children:'),
    'many links in one': `jsx("a",{${fill('href:"/x",')}})`,
    'doors in doors': fill('{path:"/a",x:'),
    starts: fill('render('),
    'one name': fill('a'),
    'one long name with a colon': `const a={${fill('a')}:1};x.render(jsx(a))`,
    'all use all': `${Array.from({ length: 300 }, (_, i) => `const a${i}=[${Array.from({ length: 300 }, (_, j) => `a${(i + j) % 300}`).join(',')}];`).join('')}x.render(jsx(a0))`,
    headings: `x.render(jsx("p",{children:[${fill('{title:"Pricing"},')}]}))`,
  };
  for (const [how, code] of Object.entries(hard)) {
    let steps = 0;
    const took = stopwatch();
    for (const g = undraw(code); !g.next().done; ) steps++;
    expect([how, took() < 1500]).toEqual([how, true]);
    // It never goes on long without letting others in, unless it gave up at once.
    if (steps === 0) expect([how, took() < 100]).toEqual([how, true]);
  }
});
