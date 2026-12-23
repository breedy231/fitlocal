import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';
import fs from 'fs';
import path from 'path';
import { kitOptions } from './kit.config.ts';

const certsDir = path.resolve(__dirname, '../../certs');
const certFile = path.join(certsDir, 'tailscale.crt');
const keyFile = path.join(certsDir, 'tailscale.key');
const hasCerts = fs.existsSync(certFile) && fs.existsSync(keyFile);

export default defineConfig({
  plugins: [
    sveltekit({
      ...kitOptions,
      adapter: adapter({
        fallback: 'index.html',
      }),
    }),
  ],
  build: {
    // Vite 6's default target. Vite 8's default drops browsers older than
    // Safari 16.4, so pin the old one to keep the same phones working.
    target: ['es2020', 'edge88', 'firefox78', 'chrome87', 'safari14'],
  },
  server: {
    host: '0.0.0.0',
    ...(hasCerts
      ? {
          https: {
            cert: fs.readFileSync(certFile),
            key: fs.readFileSync(keyFile),
          },
        }
      : {}),
    proxy: {
      '/api': {
        // 127.0.0.1, not localhost: the dev API binds IPv4 loopback only, and
        // localhost can resolve to ::1 first.
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
});
