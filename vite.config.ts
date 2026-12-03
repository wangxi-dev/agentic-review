import { defineConfig, type Plugin } from 'vite';
import { resolve } from 'node:path';

function webHtmlPlugin(): Plugin {
  return {
    name: 'agentic-review-web-html',
    transformIndexHtml(html) {
      return html
        .replace('<span class="local-badge">LOCAL</span>', '<span class="local-badge">WEB SANDBOX</span>')
        .replace('<button id="open-folder">Open folder…</button>', '<button id="open-folder" hidden>Open folder…</button>')
        .replace('<button id="export" class="primary" disabled>Export comments</button>', '<button id="export" class="primary" disabled>Download comments</button>')
        .replace(
          /<div class="welcome">[\s\S]*?<\/div>\s*<\/div>/,
          '<div class="empty">Loading browser sandbox…</div>',
        )
        .replace(
          'Local only · No server or account needed',
          'Browser sandbox · comments stay in memory',
        )
        .replace(
          'JSON + Markdown · temporary session files (cleared on exit)',
          'Copy or download comments before leaving',
        );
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
    plugins: isWeb ? [webHtmlPlugin()] : [],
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
