import { defineConfig, type Plugin } from 'vite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function webSitePlugin(): Plugin {
  const landingPath = resolve(__dirname, 'web-index.html');
  const transformDemoHtml = (html: string) => html
    .replace('<span class="local-badge">LOCAL</span>', '<span class="local-badge">WEB DEMO</span>')
    .replace('<button id="open-folder">Open folder…</button>', '<button id="open-folder" hidden>Open folder…</button>')
    .replace('<button id="export" class="primary" disabled>Export comments</button>', '<button id="export" class="primary" disabled>Download comments</button>')
    .replace(
      /<div class="welcome">[\s\S]*?<\/div>\s*<\/div>/,
      '<div class="empty">Loading browser demo…</div>',
    )
    .replace(
      'Local only · No server or account needed',
      'Browser demo · comments stay in memory',
    )
    .replace(
      'JSON + Markdown · temporary session files (cleared on exit)',
      'Copy or download comments before leaving',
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
    plugins: isWeb ? [webSitePlugin()] : [],
    resolve: isWeb
      ? {
          alias: [
            { find: /^\.\/bridge$/, replacement: resolve(__dirname, 'src/web-bridge.ts') },
          ],
        }
      : undefined,
    build: {
      target: 'es2022',
      outDir: isWeb ? 'dist-web' : 'dist',
    },
  };
});
