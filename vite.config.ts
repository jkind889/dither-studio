import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5185,
  },
  build: {
    rollupOptions: {
      // Two apps on one core: Dither Studio at / and Things That Glow at /glow/
      input: ['index.html', 'glow/index.html'],
    },
  },
});
