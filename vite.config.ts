import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Vite 建置與開發伺服器設定
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: false,
  },
});
