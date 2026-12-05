import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { proxy: { '/api': 'http://localhost:4000', '/socket.io': { target: 'http://localhost:4000', ws: true } } },
  build: { rollupOptions: { output: { manualChunks(id) {
    if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/')) return 'react-vendor';
    if (id.includes('node_modules/recharts/')) return 'charts';
    if (id.includes('node_modules/lucide-react/')) return 'icons';
    if (id.includes('node_modules/@tanstack/') || id.includes('node_modules/react-router/')) return 'app-vendor';
  } } } },
});
