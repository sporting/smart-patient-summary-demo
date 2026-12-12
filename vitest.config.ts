import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Vitest 單元與元件測試設定（使用 jsdom 模擬瀏覽器環境）
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['src/**/*.test.{ts,tsx}', 'src/**/*.spec.{ts,tsx}'],
  },
});
