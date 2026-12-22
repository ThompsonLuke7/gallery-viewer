import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// In development the Pages Functions backend runs under `wrangler pages dev` on :8788
// (`npm run dev` starts both). Vite serves the frontend with HMR and proxies /api to it.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: 'http://127.0.0.1:8788', changeOrigin: false },
    },
  },
})
