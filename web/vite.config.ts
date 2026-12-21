import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { viteStaticCopy } from 'vite-plugin-static-copy'

export default defineConfig({
  server: { proxy: { '/api': 'http://localhost:8080' } },
  optimizeDeps: { exclude: ['foliate-js'] },
  plugins: [
    react(),
    {
      name: 'foliate-book-sandbox',
      enforce: 'pre',
      transform(code, id) {
        if (!id.includes('/foliate-js/')) return
        // NOTE: Resize and font callbacks can outlive the chapter frame they were scheduled for.
        if (id.endsWith('/paginator.js')) {
          // NOTE: Only skip scroll events at the reported offset. Capture pending movement before the frame closes.
          code = code
            .replace(
              '#justAnchored = false',
              `#reportedStart = 0
              flushScroll() {
                if (this.scrolled && this.#view?.document?.body && this.start !== this.#reportedStart)
                  this.#afterScroll('scroll')
              }`,
            )
            .replace(
              "if (this.#justAnchored) this.#justAnchored = false\n                else this.#afterScroll('scroll')",
              'this.flushScroll()',
            )
            .replace('else this.#justAnchored = true', 'this.#reportedStart = this.start')
            // NOTE: Foliate excludes text exactly at the viewport edge, advancing one line on each reopen.
            .replace('return this.#scrollTo(offset, reason)', 'return this.#scrollTo(Math.max(0, offset - 1), reason)')
            .replace(
              'if (!this.#view) return\n        this.#view.render',
              'if (!this.#view?.document?.body) return\n        this.#view.render',
            )
            .replace(
              'if (!doc) return\n        const htmlStyle',
              'if (!doc?.documentElement) return\n        const htmlStyle',
            )
            .replaceAll('this.#view.docBackground', 'this.#view?.docBackground')
            .replace('then(() => this.#view.expand())', 'then(() => this.#view?.expand())')
            .replace(
              'const { documentElement } = this.document',
              'if (!this.document?.documentElement) return\n        const { documentElement } = this.document',
            )
        }
        // NOTE: Published Foliate omits the vendor bundles and enables scripts in book frames.
        return code
          .replaceAll('./vendor/zip.js', '@zip.js/zip.js')
          .replaceAll('./vendor/fflate.js', 'fflate')
          .replaceAll('allow-same-origin allow-scripts', 'allow-same-origin')
      },
    },
    {
      name: 'reader-fonts',
      transformIndexHtml: () => [{ tag: 'link', attrs: { rel: 'stylesheet', href: '/fonts/index.css' } }],
    },
    viteStaticCopy({
      targets: [
        { src: '../{LICENSE,NOTICE}', dest: '.' },
        { src: 'node_modules/tesseract.js/dist/worker.min.js', dest: 'ocr' },
        { src: 'node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js', dest: 'ocr' },
        { src: 'node_modules/@tesseract.js-data/{chi_sim,eng}/4.0.0_best_int/*.gz', dest: 'ocr' },
        ...['cmaps', 'standard_fonts', 'wasm'].map((name) => ({
          src: `node_modules/pdfjs-dist/${name}`,
          dest: '.',
        })),
        { src: 'node_modules/@fontsource-variable/noto-sans-sc/{files,index.css,LICENSE}', dest: 'fonts' },
      ],
    }),
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: 'SystemLibrary · 私人图书馆',
        short_name: 'SystemLibrary',
        lang: 'zh-CN',
        display: 'standalone',
        background_color: '#f7f8f5',
        theme_color: '#194e45',
        icons: [192, 512].map((size) => ({
          src: `/icon-${size}.png`,
          sizes: `${size}x${size}`,
          type: 'image/png',
        })),
      },
      workbox: {
        globPatterns: ['LICENSE', 'NOTICE', '**/*.{js,mjs,css,html,svg,png,woff2,wasm,gz,bcmap,ttf,pfb}'],
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        navigateFallbackDenylist: [/^\/api\//, /^\/healthz/, /^\/(LICENSE|NOTICE)$/],
      },
    }),
  ],
})
