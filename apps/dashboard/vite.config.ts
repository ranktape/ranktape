import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import * as icons from 'simple-icons';

/**
 * simple-icons is one file with 3,400 logos, and one file can't be cut in two: the few logos of the first
 * screen would bring all our others along. So each logo named in an import becomes a file of its own here,
 * with only what we draw.
 */
function eachLogoApart(): Plugin {
  const NAMED = /import \{([^}]+)\} from 'simple-icons';/;
  return {
    name: 'each-logo-apart',
    enforce: 'pre',
    transform: (code) =>
      NAMED.test(code)
        ? code.replace(NAMED, (_all, names: string) =>
            (names.match(/\w+/g) ?? []).map((n) => `import ${n} from 'logo:${n}';`).join(' '),
          )
        : null,
    resolveId: (id) => (id.startsWith('logo:') ? `\0${id}` : null),
    load(id) {
      if (!id.startsWith('\0logo:')) return null;
      const icon = (icons as unknown as Record<string, { hex: string; path: string }>)[id.slice(6)];
      if (!icon) throw new Error(`simple-icons has no ${id.slice(6)}`);
      return `export default ${JSON.stringify({ hex: icon.hex, path: icon.path })}`;
    },
  };
}

export default defineConfig({
  plugins: [eachLogoApart(), react(), tailwindcss()],
  // RankTape Earth lives with the website scripts (customers' sites use the same engine).
  resolve: {
    alias: { '@ranktape/earth': fileURLToPath(new URL('../../packages/tracker/src/earth', import.meta.url)) },
  },
  server: {
    port: 5173,
    proxy: Object.fromEntries(
      ['/api', '/js', '/tape.js', '/l/', '/w/', '/verified', '/oauth', '/.well-known', '/mcp', '/docs'].map((p) => [
        p,
        'http://localhost:3300',
      ]),
    ),
  },
});
