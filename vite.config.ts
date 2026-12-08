import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { idleLaserPatch } from './scripts/patch-excalidraw-idle.mjs';
import { selfHostExcalidrawFonts } from './scripts/self-host-excalidraw-fonts.mjs';
declare const process: { env: Record<string, string | undefined> };
const backendPort = process.env.BACKEND_PORT || '8787';
export default defineConfig({
  plugins: [react(), idleLaserPatch(), selfHostExcalidrawFonts()],
  optimizeDeps: { rolldownOptions: { plugins: [idleLaserPatch()] } },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, tags: ['$initial'], priority: 30 },
            { name: 'markdown', test: /node_modules[\\/](react-markdown|remark-gfm)[\\/]/, tags: ['$initial'], priority: 20 },
            { name: 'excalidraw', test: /node_modules[\\/]/, tags: ['$initial'], priority: 10 },
          ],
        },
      },
    },
  },
  server: {
    host: process.env.VITE_HOST || '127.0.0.1',
    port: Number(process.env.VITE_PORT || 5180),
    strictPort: true,
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${backendPort}`,
        changeOrigin: false,
        // SSE：关闭代理缓冲
        configure: (proxy) => {
          type Upstream = {
            headers: Record<string, string>; complete: boolean;
            once: (event: string, listener: () => void) => void;
            removeListener: (event: string, listener: () => void) => void;
          };
          type Downstream = { destroyed: boolean; destroy: () => void; once: (event: string, listener: () => void) => void };
          const events = proxy as unknown as { on: (event: 'proxyRes', handler: (res: Upstream, req: { url?: string }, client: Downstream) => void) => void };
          events.on('proxyRes', (proxyRes, req, client) => {
            if (req.url?.startsWith('/api/events') || /^\/api\/streams\/[^/]+\/(?:events|publisher-events)(?:[?]|$)/.test(req.url ?? '')) {
              proxyRes.headers['cache-control'] = 'no-cache, no-transform';
              proxyRes.headers['x-accel-buffering'] = 'no';
              // http-proxy otherwise leaves the browser stream open after a backend crash.
              const disconnected = () => { if (!client.destroyed) client.destroy(); };
              const closed = () => { if (!proxyRes.complete) disconnected(); };
              proxyRes.once('aborted', disconnected);
              proxyRes.once('close', closed);
              client.once('close', () => {
                proxyRes.removeListener('aborted', disconnected);
                proxyRes.removeListener('close', closed);
              });
            }
          });
        }
      }
    }
  }
});
