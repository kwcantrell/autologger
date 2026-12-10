import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const API = process.env.STUDY_API_URL ?? 'http://localhost:8790';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5183,
    proxy: {
      '/api': API,
      '/auth': API,
      '/oauth/register': API,
      '/oauth/authorize': API,
      '/oauth/token': API,
      '/oauth/revoke': API,
      '/.well-known': API,
      '/mcp': API,
    },
  },
  build: { outDir: 'dist', sourcemap: true },
});
