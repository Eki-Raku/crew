import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// 只跑 test-ui/；旧工程的 test/*.test.js 由 npm test（node --test）负责。
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'jsdom',
    include: ['test-ui/**/*.test.{ts,tsx}'],
    setupFiles: ['test-ui/setup.ts'],
    restoreMocks: true,
  },
})
