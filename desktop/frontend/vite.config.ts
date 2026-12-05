import { renameSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

/**
 * 生产构建输出到 desktop/frontend/dist，供 Wails `//go:embed all:frontend/dist` 直接加载；
 * 正式构建仅打包 index.html，不把 preview.html 与预览样例打进正式产物。
 * 构建结束后自动保留 dist/.keep（被 Git 跟踪），避免干净检出时 go:embed 失败。
 * 独立预览构建使用 `vite build --mode preview`，输出至 dist-preview。
 */
export default defineConfig(({ mode }) => {
  const isPreview = mode === 'preview'
  /** 框架评审：`vite build --mode frame` 只打包 frame.html（空壳），输出到 dist 并改名为 index.html 供 Wails 加载 */
  const isFrame = mode === 'frame'
  /** 样板页：`vite build --mode specimen` 只打包 specimen.html，输出到 dist-preview/specimen */
  const isSpecimen = mode === 'specimen'
  const root = fileURLToPath(new URL('.', import.meta.url))
  const outDir = isPreview ? 'dist-preview' : isSpecimen ? 'dist-preview/specimen' : 'dist'
  const input: Record<string, string> = isPreview
    ? { preview: fileURLToPath(new URL('./preview.html', import.meta.url)) }
    : isFrame
      ? { frame: fileURLToPath(new URL('./frame.html', import.meta.url)) }
      : isSpecimen
        ? { specimen: fileURLToPath(new URL('./specimen.html', import.meta.url)) }
        : { main: fileURLToPath(new URL('./index.html', import.meta.url)) }

  return {
    base: './',
    plugins: [
      react(),
      {
        name: 'crew-preserve-dist-keep',
        closeBundle() {
          if (isPreview || isSpecimen) return
          if (isFrame) {
            renameSync(resolve(root, outDir, 'frame.html'), resolve(root, outDir, 'index.html'))
          }
          writeFileSync(resolve(root, outDir, '.keep'), '')
        },
      },
    ],
    resolve: {
      alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
    },
    build: {
      outDir,
      emptyOutDir: true,
      rollupOptions: {
        input,
      },
    },
    server: { port: 5173, strictPort: false, host: '127.0.0.1' },
    preview: { port: 4173, strictPort: false, host: '127.0.0.1' },
  }
})
