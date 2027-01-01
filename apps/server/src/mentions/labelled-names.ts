interface Labelled {
  name: string;
  group: 'made-up' | 'famous' | 'common';
  taken: string[];
  free: string[];
}

export const ASKED = [
  'github',
  'npm',
  'pypi',
  'crates',
  'docker',
  'huggingface',
  'bluesky',
  'mastodon',
  'youtube',
  'vercel',
  'netlify',
  'lovable',
  'framer',
  'fly',
  'pages',
];

export function madeUpNames(n = 100, seed = 20261222): string[] {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  const chars = letters + '0123456789';
  const out = new Set<string>();
  while (out.size < n) {
    let name = letters[Math.floor(next() * 26)]!;
    for (let i = 0; i < 11; i++) name += chars[Math.floor(next() * 36)]!;
    out.add(name);
  }
  return [...out];
}

const FAMOUS: Record<string, string[]> = {
  github: [
    'google',
    'microsoft',
    'facebook',
    'apple',
    'netflix',
    'vercel',
    'mozilla',
    'apache',
    'nodejs',
    'python',
    'rust-lang',
    'golang',
    'kubernetes',
    'openai',
    'supabase',
  ],
  npm: [
    'express',
    'lodash',
    'vue',
    'next',
    'axios',
    'typescript',
    'webpack',
    'chalk',
    'moment',
    'jquery',
    'prettier',
    'eslint',
    'vite',
    'zod',
  ],
  pypi: [
    'numpy',
    'pandas',
    'django',
    'flask',
    'pytest',
    'scipy',
    'boto3',
    'pillow',
    'fastapi',
    'pydantic',
    'matplotlib',
    'sqlalchemy',
    'httpx',
    'click',
  ],
  crates: [
    'tokio',
    'rand',
    'clap',
    'regex',
    'anyhow',
    'hyper',
    'reqwest',
    'syn',
    'quote',
    'log',
    'chrono',
    'rayon',
    'thiserror',
    'axum',
  ],
  docker: [
    'redis',
    'mysql',
    'python',
    'ubuntu',
    'alpine',
    'golang',
    'httpd',
    'traefik',
    'grafana',
    'bitnami',
    'circleci',
  ],
  huggingface: [
    'google',
    'meta-llama',
    'openai',
    'microsoft',
    'mistralai',
    'facebook',
    'stabilityai',
    'bigscience',
    'nvidia',
    'deepseek-ai',
    'allenai',
    'sentence-transformers',
  ],
  bluesky: ['atproto', 'aoc', 'bsky.app', 'pfrazee.com', 'nytimes.com', 'theverge.com', 'npr.org', 'github.com'],
  mastodon: ['mastodon', 'gargron', 'mastodonengineering'],
  youtube: [
    'google',
    'github',
    'mrbeast',
    'netflix',
    'microsoft',
    'nasa',
    'veritasium',
    'tedx',
    'fireship',
    'apple',
    'spotify',
  ],
};

const COMMON = [
  'nextjs',
  'swr',
  'turbo',
  'shadcn',
  'ui',
  'tailwindcss',
  'docs',
  'blog',
  'app',
  'hello',
  'portfolio',
  'demo',
  'test',
  'api',
  'status',
  'examples',
];
const HOSTS: Record<string, { taken: string[]; free: string[] }> = {
  vercel: {
    taken: [
      'nextjs',
      'swr',
      'turbo',
      'shadcn',
      'tailwindcss',
      'docs',
      'blog',
      'app',
      'hello',
      'portfolio',
      'test',
      'api',
      'examples',
    ],
    free: ['ui', 'demo', 'status'],
  },
  netlify: {
    taken: [
      'nextjs',
      'swr',
      'turbo',
      'shadcn',
      'ui',
      'tailwindcss',
      'docs',
      'blog',
      'app',
      'hello',
      'portfolio',
      'test',
      'api',
      'status',
      'examples',
    ],
    free: ['demo'],
  },
  lovable: {
    taken: ['swr', 'shadcn', 'ui', 'docs', 'app', 'test', 'status', 'examples'],
    free: ['nextjs', 'turbo', 'tailwindcss', 'blog', 'hello', 'portfolio', 'demo', 'api'],
  },
  framer: {
    taken: [
      'nextjs',
      'turbo',
      'shadcn',
      'ui',
      'docs',
      'blog',
      'app',
      'hello',
      'portfolio',
      'demo',
      'test',
      'api',
      'status',
      'examples',
    ],
    free: ['swr', 'tailwindcss'],
  },
  fly: {
    taken: ['nextjs', 'blog', 'examples'],
    free: [
      'swr',
      'turbo',
      'shadcn',
      'ui',
      'tailwindcss',
      'docs',
      'app',
      'hello',
      'portfolio',
      'demo',
      'test',
      'api',
      'status',
    ],
  },
  pages: {
    taken: [
      'nextjs',
      'swr',
      'turbo',
      'shadcn',
      'ui',
      'tailwindcss',
      'docs',
      'app',
      'hello',
      'portfolio',
      'demo',
      'status',
    ],
    free: ['blog', 'test', 'api', 'examples'],
  },
};

export function labelledSet(): Labelled[] {
  const byName = new Map<string, Labelled>();
  const of = (name: string, group: Labelled['group']) => {
    const had = byName.get(name);
    if (had) return had;
    const l: Labelled = { name, group, taken: [], free: [] };
    byName.set(name, l);
    return l;
  };
  for (const name of madeUpNames()) of(name, 'made-up').free.push(...ASKED);
  for (const [platform, names] of Object.entries(FAMOUS))
    for (const name of names) of(name, COMMON.includes(name) ? 'common' : 'famous').taken.push(platform);
  for (const [platform, said] of Object.entries(HOSTS)) {
    for (const name of said.taken) of(name, 'common').taken.push(platform);
    for (const name of said.free) of(name, 'common').free.push(platform);
  }
  return [...byName.values()];
}
