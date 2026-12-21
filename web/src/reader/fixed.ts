import {
  getDocument,
  GlobalWorkerOptions,
  TextLayer,
  type PDFDocumentProxy,
  type PDFDocumentLoadingTask,
} from 'pdfjs-dist/legacy/build/pdf.mjs'
import worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import { ZipReader, BlobReader, BlobWriter, type Entry as ZipEntry } from '@zip.js/zip.js'
import type { CreateEngine, Entry, Highlight, Preferences } from './engine'
import './fixed.css'

GlobalWorkerOptions.workerSrc = worker
const pageNumber = (locator: string) => Number.parseInt(locator.slice(5), 10) || 1
const target = (page: number) => `page:${page}`
const label = (page: number) => `第 ${page} 页`

async function outline(pdf: PDFDocumentProxy) {
  const entries: Entry[] = []
  const tree = await pdf.getOutline()
  async function walk(nodes: typeof tree, depth: number) {
    for (const node of nodes) {
      const dest = typeof node.dest === 'string' ? await pdf.getDestination(node.dest) : node.dest
      if (dest?.length) {
        const index = typeof dest[0] === 'number' ? dest[0] : await pdf.getPageIndex(dest[0])
        entries.push({ label: node.title, target: target(index + 1), depth })
      }
      if (node.items?.length) await walk(node.items, depth + 1)
    }
  }
  if (tree) await walk(tree, 0)
  return entries
}

function drawHighlights(page: HTMLElement, marks: Highlight[]) {
  page.querySelectorAll('.fixed-mark').forEach((m) => m.remove())
  for (const mark of marks) {
    const [location, boxes] = mark.locator.split('@')
    if (!boxes || location !== target(Number(page.dataset.page))) continue
    for (const box of boxes.split(';')) {
      const [left, top, width, height] = box.split(',').map(Number)
      const el = document.createElement('i')
      el.className = 'fixed-mark'
      Object.assign(el.style, {
        left: `${left}%`,
        top: `${top}%`,
        width: `${width}%`,
        height: `${height}%`,
        backgroundColor: mark.color,
      })
      page.append(el)
    }
  }
}

export const createFixed: CreateEngine = (host, file, initial, events) => {
  const comic = file.name.endsWith('.cbz')
  const toc: Entry[] = []
  let pdf: PDFDocumentProxy | undefined
  let loading: PDFDocumentLoadingTask | undefined
  let archive: ZipReader<Blob> | undefined
  let entries: ZipEntry[] = []
  let prefs = initial
  let count = 0
  let current = 1
  let disposed = false
  let ready = false
  let highlights: Highlight[] = []
  let list: HTMLElement[] = []
  const tasks = new Map<HTMLElement, AbortController>()
  const ratios = new Map<number, number>()
  const text = new Map<number, string>()
  const scroller = document.createElement('div')
  scroller.className = 'fixed-viewport'
  host.append(scroller)

  function relocate(page: number) {
    current = page
    events.move({
      locator: target(page),
      fraction: page / count,
      label: `${page} / ${count}`,
      chapter: label(page),
    })
  }
  function dimensions(el: HTMLElement, ratio: number) {
    const width = prefs.scroll
      ? Math.min(1080, scroller.clientWidth)
      : Math.min(scroller.clientWidth, scroller.clientHeight * ratio)
    const w = Math.max(1, Math.floor((width * prefs.zoom) / 100))
    el.style.width = `${w}px`
    el.style.height = `${Math.max(1, Math.round(w / ratio))}px`
  }
  function resizePage(el: HTMLElement, ratio: number) {
    const page = Number(el.dataset.page)
    ratios.set(page, ratio)
    const before = el.offsetHeight
    dimensions(el, ratio)
    if (prefs.scroll && page < current) scroller.scrollTop += el.offsetHeight - before
  }
  async function drawImage(el: HTMLElement, page: number, signal: AbortSignal) {
    const entry = entries[page - 1]
    const type = entry.filename.toLowerCase().split('.').at(-1)!.replace('jpg', 'jpeg')
    const image = await entry.getData!(new BlobWriter(`image/${type}`), { useWebWorkers: false, signal })
    if (signal.aborted) return
    const img = new Image()
    img.alt = label(page)
    img.draggable = false
    img.src = URL.createObjectURL(image)
    try {
      await img.decode()
      if (signal.aborted) return
      resizePage(el, img.naturalWidth / img.naturalHeight)
      el.replaceChildren(img)
    } finally {
      URL.revokeObjectURL(img.src)
    }
  }
  async function drawPDF(el: HTMLElement, page: number, signal: AbortSignal) {
    const sheet = await pdf!.getPage(page)
    if (signal.aborted) return
    const base = sheet.getViewport({ scale: 1 })
    resizePage(el, base.width / base.height)
    const scale = el.clientWidth / base.width
    const viewport = sheet.getViewport({ scale })
    const density = Math.min(
      Math.max(devicePixelRatio, 1.5),
      Math.sqrt(8_000_000 / (viewport.width * viewport.height)),
      8192 / Math.max(viewport.width, viewport.height),
    )
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width * density)
    canvas.height = Math.ceil(viewport.height * density)
    const layer = document.createElement('div')
    layer.className = 'fixed-text'
    layer.style.setProperty('--total-scale-factor', String(scale * sheet.userUnit))
    layer.dataset.mainRotation = String(viewport.rotation)
    el.replaceChildren(canvas, layer)
    const render = sheet.render({ canvas, viewport, transform: [density, 0, 0, density, 0, 0] })
    const words = new TextLayer({ textContentSource: sheet.streamTextContent(), container: layer, viewport })
    signal.addEventListener(
      'abort',
      () => {
        render.cancel()
        words.cancel()
        canvas.width = 0
        canvas.height = 0
        sheet.cleanup()
      },
      { once: true },
    )
    await Promise.all([render.promise, words.render()])
    if (signal.aborted) return
    text.set(page, words.textContentItemsStr.join(' '))
    drawHighlights(el, highlights)
  }
  async function render(el: HTMLElement) {
    if (tasks.has(el) || disposed || !scroller.contains(el)) return
    const task = new AbortController()
    tasks.set(el, task)
    const page = Number(el.dataset.page)
    try {
      if (comic) await drawImage(el, page, task.signal)
      else await drawPDF(el, page, task.signal)
    } catch (e) {
      if (!task.signal.aborted) {
        el.textContent = `${label(page)}加载失败`
        events.error(el.textContent)
        console.error(e)
      }
    }
  }
  function release(el: HTMLElement) {
    tasks.get(el)?.abort()
    tasks.delete(el)
    el.replaceChildren()
  }
  const observer = new IntersectionObserver(
    (changes) => {
      for (const entry of changes) {
        const el = entry.target as HTMLElement
        if (entry.isIntersecting) void render(el)
        else release(el)
      }
    },
    { root: scroller, rootMargin: '350px 0px' },
  )
  function clear() {
    observer.disconnect()
    for (const el of tasks.keys()) release(el)
    scroller.replaceChildren()
  }
  function makePage(n: number) {
    const el = document.createElement('div')
    el.className = 'fixed-page'
    el.dataset.page = String(n)
    el.setAttribute('aria-label', label(n))
    dimensions(el, ratios.get(n) ?? ratios.get(1) ?? 0.7)
    return el
  }
  function layout() {
    clear()
    scroller.classList.toggle('continuous', prefs.scroll)
    if (prefs.scroll) {
      list = Array.from({ length: count }, (_, i) => makePage(i + 1))
      const fragment = document.createDocumentFragment()
      for (const el of list) fragment.append(el)
      scroller.append(fragment)
      scroller.scrollTop = list[current - 1].offsetTop
      for (const el of list) observer.observe(el)
    } else {
      const el = makePage(current)
      list = [el]
      scroller.append(el)
      scroller.scrollTop = 0
    }
    scroller.scrollLeft = Math.max(0, (scroller.scrollWidth - scroller.clientWidth) / 2)
    return render(prefs.scroll ? list[current - 1] : list[0])
  }
  async function show(n: number) {
    if (!ready) return
    const next = Math.max(1, Math.min(count, n))
    const changed = next !== current
    current = next
    if (!comic) window.getSelection()?.removeAllRanges()
    if (prefs.scroll) {
      scroller.scrollTop = list[next - 1].offsetTop
      await render(list[next - 1])
    } else if (changed) await layout()
    if (!disposed && current === next) relocate(next)
  }
  let frame = 0
  scroller.addEventListener('scroll', () => {
    if (!prefs.scroll || frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      if (disposed || !ready || !prefs.scroll) return
      const y = scroller.scrollTop + scroller.clientHeight * 0.3
      let low = 0,
        high = list.length - 1
      while (low < high) {
        const mid = Math.ceil((low + high) / 2)
        if (list[mid].offsetTop <= y) low = mid
        else high = mid - 1
      }
      const page =
        Math.abs(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop) < 2 ? count : low + 1
      if (current !== page) relocate(page)
    })
  })
  let size = ''
  const resize = new ResizeObserver(() => {
    const next = `${host.clientWidth}:${host.clientHeight}`
    if (size !== next && ready) void layout()
    size = next
  })
  resize.observe(host)
  let touch: Touch | undefined
  scroller.addEventListener(
    'touchstart',
    (e) => {
      touch = e.touches.length === 1 ? e.touches[0] : undefined
    },
    { passive: true },
  )
  scroller.addEventListener('touchend', (e) => {
    if (!touch || prefs.scroll || scroller.scrollWidth > scroller.clientWidth || window.getSelection()?.toString())
      return
    const dx = e.changedTouches[0].clientX - touch.clientX
    const dy = e.changedTouches[0].clientY - touch.clientY
    if (Math.abs(dx) > Math.max(55, Math.abs(dy) * 1.6)) show(current + (dx < 0 ? 1 : -1))
  })
  scroller.addEventListener('click', (e) => {
    if (window.getSelection()?.toString()) return
    const x = (e.clientX - scroller.getBoundingClientRect().left) / scroller.clientWidth
    events.tap(x < 0.25 ? 'left' : x > 0.75 ? 'right' : 'center')
  })
  function selection() {
    const sel = window.getSelection()
    if (!sel?.rangeCount || !sel.toString().trim()) {
      events.select(null)
      return
    }
    const range = sel.getRangeAt(0)
    const page = range.startContainer.parentElement?.closest<HTMLElement>('.fixed-page')
    if (!page || !scroller.contains(page) || !page.contains(range.endContainer)) {
      events.select(null)
      return
    }
    const area = page.getBoundingClientRect()
    const boxes = Array.from(range.getClientRects())
      .filter((r) => r.width && r.height)
      .map((rect) =>
        [
          (rect.x - area.x) / area.width,
          (rect.y - area.y) / area.height,
          rect.width / area.width,
          rect.height / area.height,
        ]
          .map((n) => (n * 100).toFixed(3))
          .join(','),
      )
    events.select({
      locator: `${target(Number(page.dataset.page))}@${boxes.join(';')}`,
      quote: sel.toString().trim(),
    })
  }
  if (!comic) document.addEventListener('selectionchange', selection)
  return {
    toc,
    async open(locator) {
      if (comic) {
        archive = new ZipReader(new BlobReader(file), { useWebWorkers: false })
        const order = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
        entries = (await archive.getEntries())
          .filter(
            (e) =>
              !e.directory &&
              !/(^|\/)(?:__MACOSX|\.)/.test(e.filename) &&
              /\.(?:png|jpe?g|webp)$/i.test(e.filename),
          )
          .sort((a, b) => order.compare(a.filename, b.filename))
        count = entries.length
      } else {
        const data = await file.arrayBuffer()
        if (disposed) return
        loading = getDocument({
          data,
          cMapUrl: `${location.origin}/cmaps/`,
          cMapPacked: true,
          standardFontDataUrl: `${location.origin}/standard_fonts/`,
          wasmUrl: `${location.origin}/wasm/`,
          isEvalSupported: false,
        })
        pdf = await loading.promise
        count = pdf.numPages
        const first = (await pdf.getPage(1)).getViewport({ scale: 1 })
        ratios.set(1, first.width / first.height)
        toc.push(...(await outline(pdf).catch(() => [])))
      }
      if (disposed) return
      if (!count) throw new Error('未找到可读页面')
      if (!toc.length) for (let n = 1; n <= count; n++) toc.push({ label: label(n), target: target(n), depth: 0 })
      current = Math.min(count, Math.max(1, pageNumber(locator)))
      await layout()
      if (!disposed) {
        ready = true
        relocate(current)
      }
    },
    go(value) {
      show(typeof value === 'number' ? Math.ceil(value * count) : pageNumber(value))
    },
    turn(delta) {
      show(current + delta)
    },
    configure(next: Preferences) {
      const changed = next.scroll !== prefs.scroll || next.zoom !== prefs.zoom
      prefs = next
      if (changed && ready) void layout()
    },
    async *search(query, signal) {
      if (!pdf) return
      const needle = query.toLowerCase()
      for (let n = 1; n <= count && !signal.aborted && !disposed; n++) {
        if (!text.has(n)) {
          const page = await pdf.getPage(n)
          const words = await page.getTextContent()
          text.set(n, words.items.map((item) => ('str' in item ? item.str : '')).join(' '))
        }
        const line = text.get(n)!
        const index = line.toLowerCase().indexOf(needle)
        if (index >= 0)
          yield {
            label: `${label(n)} · ${line.slice(Math.max(0, index - 32), index + query.length + 32)}`,
            target: target(n),
            depth: 0,
          }
      }
    },
    highlight(marks) {
      highlights = marks
      for (const el of tasks.keys()) drawHighlights(el, marks)
    },
    text: () => text.get(current) ?? '',
    destroy() {
      disposed = true
      resize.disconnect()
      cancelAnimationFrame(frame)
      document.removeEventListener('selectionchange', selection)
      clear()
      scroller.remove()
      void loading?.destroy()
      void archive?.close()
    },
  }
}
