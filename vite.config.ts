import { defineConfig, type Plugin } from 'vite';
import { cpSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Shiki ships 260+ grammars; keep the common languages developers review so
// Rollup does not parse and emit hundreds of esoteric grammar chunks.
const SHIKI_LANGS = [
  'bat', 'bicep', 'c', 'cmake', 'cpp', 'csharp', 'css', 'csv', 'diff', 'docker',
  'dotenv', 'elixir', 'git-commit', 'git-rebase', 'go', 'graphql', 'haskell',
  'hcl', 'html', 'http', 'ini', 'java', 'javascript', 'json', 'json5', 'jsonc',
  'jsonl', 'jsx', 'kotlin', 'kusto', 'less', 'log', 'lua', 'make', 'markdown',
  'mdx', 'mermaid', 'nginx', 'objective-c', 'perl', 'php', 'powershell',
  'prisma', 'proto', 'python', 'r', 'regexp', 'ruby', 'rust', 'sass', 'scala',
  'scss', 'shellscript', 'sql', 'svelte', 'swift', 'terraform', 'toml', 'tsx',
  'typescript', 'vue', 'xml', 'yaml', 'zig',
] as const;

const SHIKI_LANG_ALIASES: Record<string, string> = {
  bash: 'shellscript',
  batch: 'bat',
  'c#': 'csharp',
  'c++': 'cpp',
  cjs: 'javascript',
  cs: 'csharp',
  dockerfile: 'docker',
  hs: 'haskell',
  htm: 'html',
  js: 'javascript',
  kql: 'kusto',
  kt: 'kotlin',
  kts: 'kotlin',
  makefile: 'make',
  md: 'markdown',
  mjs: 'javascript',
  objc: 'objective-c',
  properties: 'ini',
  protobuf: 'proto',
  ps: 'powershell',
  ps1: 'powershell',
  pwsh: 'powershell',
  py: 'python',
  rb: 'ruby',
  regex: 'regexp',
  rs: 'rust',
  sh: 'shellscript',
  shell: 'shellscript',
  tf: 'terraform',
  tfvars: 'terraform',
  ts: 'typescript',
  yml: 'yaml',
  zsh: 'shellscript',
};

// Avoid having Rollup re-parse Mermaid's ~1,400 unbundled dependencies on every
// build by serving Mermaid's own pre-bundled, code-split ESM distribution.
function prebuiltMermaidPlugin(outDir: string): Plugin {
  const mermaidDist = resolve(__dirname, 'node_modules/mermaid/dist');
  return {
    name: 'agentic-review-prebuilt-mermaid',
    apply: 'build',
    enforce: 'pre',
    resolveId(id) {
      if (id === 'mermaid') return { id: './mermaid/mermaid.esm.min.mjs', external: true };
      return null;
    },
    closeBundle() {
      const target = resolve(__dirname, outDir, 'assets/mermaid');
      mkdirSync(target, { recursive: true });
      cpSync(resolve(mermaidDist, 'mermaid.esm.min.mjs'), resolve(target, 'mermaid.esm.min.mjs'));
      cpSync(
        resolve(mermaidDist, 'chunks/mermaid.esm.min'),
        resolve(target, 'chunks/mermaid.esm.min'),
        { recursive: true, filter: src => !src.endsWith('.map') },
      );
    },
  };
}

// @pierre/diffs defaults to bundling all 75+ themes, all 260+ Shiki grammars,
// and an alternate @pierre/highlights backend that this app does not use.
function trimPierrePlugin(): Plugin {
  const VIRTUAL_HIGHLIGHTS = '\0pierre-unused-highlights';
  const VIRTUAL_THEMES = '\0pierre-trimmed-themes';
  const VIRTUAL_LANGS = '\0pierre-trimmed-langs';
  return {
    name: 'agentic-review-trim-pierre',
    apply: 'build',
    enforce: 'pre',
    resolveId(id) {
      if (id === '@pierre/highlights' || id === '@pierre/highlights/themes/loader') return VIRTUAL_HIGHLIGHTS;
      if (id === '@pierre/theming/themes') return VIRTUAL_THEMES;
      if (id === 'shiki/langs') return VIRTUAL_LANGS;
      return null;
    },
    load(id) {
      if (id === VIRTUAL_HIGHLIGHTS) {
        return `
          export const themes = {};
          export const isSupportedLanguage = () => false;
          export const codeToTokens = () => { throw new Error('Highlights backend disabled'); };
          export class LiveTokenizer { constructor() { throw new Error('Highlights backend disabled'); } }
          export default {};
        `;
      }
      if (id === VIRTUAL_THEMES) {
        return `
          const loaders = {
            'github-light-high-contrast': () => import('@shikijs/themes/github-light-high-contrast'),
            'github-dark-high-contrast': () => import('@shikijs/themes/github-dark-high-contrast'),
            'pierre-light': () => import('@pierre/theme/pierre-light'),
            'pierre-dark': () => import('@pierre/theme/pierre-dark'),
          };
          export const themes = {
            getTheme(name) {
              const load = loaders[name];
              return load ? { name, load } : undefined;
            },
          };
          export default themes;
        `;
      }
      if (id === VIRTUAL_LANGS) {
        const entries = SHIKI_LANGS.map(
          lang => `  ${JSON.stringify(lang)}: () => import('@shikijs/langs/${lang}'),`,
        );
        const aliases = Object.entries(SHIKI_LANG_ALIASES).map(
          ([alias, target]) => `  ${JSON.stringify(alias)}: () => import('@shikijs/langs/${target}'),`,
        );
        return `export const bundledLanguages = {\n${[...entries, ...aliases].join('\n')}\n};`;
      }
      return null;
    },
  };
}

function webSitePlugin(): Plugin {
  const landingPath = resolve(__dirname, 'web-index.html');
  const transformDemoHtml = (html: string) => html
    .replace('<span class="local-badge">LOCAL</span>', '<span class="local-badge">WEB DEMO</span>')
    .replace('<button id="open-folder">Open folder…</button>', '<button id="open-folder" hidden>Open folder…</button>')
    .replace(
      /<div class="welcome">[\s\S]*?<\/div>\s*<\/div>/,
      '<div class="empty">Loading browser demo…</div>',
    )
    .replace(
      'Local only · No server or account needed',
      'Browser demo · comments stay in memory',
    );

  return {
    name: 'agentic-review-web-site',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url?.split('?')[0];
        if (url === '/' || url === '/index.html') {
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.end(readFileSync(landingPath, 'utf8'));
          return;
        }
        if (url === '/demo.html') {
          req.url = '/index.html';
        }
        next();
      });
    },
    transformIndexHtml(html) {
      return transformDemoHtml(html);
    },
    enforce: 'post',
    generateBundle(_options, bundle) {
      const demo = bundle['index.html'];
      if (demo && demo.type === 'asset') {
        demo.fileName = 'demo.html';
        delete bundle['index.html'];
        bundle['demo.html'] = demo;
      }
      this.emitFile({
        type: 'asset',
        fileName: 'index.html',
        source: readFileSync(landingPath, 'utf8'),
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const isWeb = mode === 'web';
  const outDir = isWeb ? 'dist-web' : 'dist';
  return {
    base: isWeb ? './' : '/',
    clearScreen: false,
    server: {
      host: '127.0.0.1',
      port: isWeb ? 1421 : 1420,
      strictPort: true,
      // The Windows linker can hold exclusive locks on Cargo outputs during a build.
      watch: { ignored: ['**/src-tauri/target/**'] },
    },
    envPrefix: ['VITE_', 'TAURI_ENV_*'],
    plugins: [
      prebuiltMermaidPlugin(outDir),
      trimPierrePlugin(),
      ...(isWeb ? [webSitePlugin()] : []),
    ],
    resolve: isWeb
      ? {
          alias: [
            { find: /^\.\/bridge$/, replacement: resolve(__dirname, 'src/web-bridge.ts') },
          ],
        }
      : undefined,
    build: {
      target: 'es2022',
      outDir,
      reportCompressedSize: false,
    },
  };
});
