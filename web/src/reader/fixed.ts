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
const spreadGap = 10

// NOTE: Only the surface is recycled so ink stays attached to the uncropped sheet.
type Page = HTMLDivElement & {
  sheet: HTMLDivElement
  surface: HTMLDivElement
  words?: Pick<TextLayer, 'textDivs' | 'textContentItemsStr'>
  image?: HTMLCanvasElement | HTMLImageElement
}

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

// NOTE: Existing locators are percentages of the original page before user rotation and cropping.
function boxesFor(range: Range, page: Page, rotation: number) {
  const area = page.sheet.getBoundingClientRect()
  if (!area.width || !area.height) return []
  return Array.from(range.getClientRects())
    .filter((r) => r.width && r.height)
    .map((rect) => {
      const x = ((rect.left - area.left) / area.width) * 100
      const y = ((rect.top - area.top) / area.height) * 100
      const w = (rect.width / area.width) * 100
      const h = (rect.height / area.height) * 100
      switch (rotation) {
        case 90:
          return [y, 100 - x - w, h, w]
        case 180:
          return [100 - x - w, 100 - y - h, w, h]
        case 270:
          return [100 - y - h, x, h, w]
        default:
          return [x, y, w, h]
      }
    })
}

function overlay([left, top, width, height]: number[], className: string) {
  const el = document.createElement('i')
  el.className = className
  Object.assign(el.style, {
    left: `${left}%`,
    top: `${top}%`,
    width: `${width}%`,
    height: `${height}%`,
  })
  return el
}

function drawHighlights(page: Page, marks: Highlight[]) {
  page.surface.querySelectorAll('.fixed-mark').forEach((m) => m.remove())
  for (const mark of marks) {
    const [location, boxes] = mark.locator.split('@')
    if (mark.style === 'ink' || !boxes || location !== target(Number(page.dataset.page))) continue
    for (const box of boxes.split(';')) {
      const values = box.split(',').map(Number)
      if (values.length !== 4 || !values.every(Number.isFinite)) continue
      const el = overlay(values, 'fixed-mark')
      el.dataset.style = mark.style || 'highlight'
      el.style.color = mark.color
      page.surface.append(el)
    }
  }
}

export const createFixed: CreateEngine = (host, file, initial, events) => {
  const comic = file.name.toLowerCase().endsWith('.cbz')
  const toc: Entry[] = []
  let djvu: Awaited<ReturnType<typeof import('./djvu').openDjvu>> | undefined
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
  let list: Page[] = []
  const tasks = new Map<Page, { controller: AbortController; done: Promise<void> }>()
  const ratios = new Map<number, number>()
  const text = new Map<number, string>()
  const scroller = document.createElement('div')
  scroller.className = 'fixed-viewport'
  host.append(scroller)

  const spread = (settings = prefs) => !settings.scroll && settings.spread
  const firstPage = (page = current) => (spread() ? page - ((page - 1) % 2) : page)
  const paired = () => spread() && firstPage() < count
  const focusedPage = () => list[prefs.scroll ? current - 1 : current - firstPage()]

  let reported = ''
  function relocate() {
    const first = firstPage()
    const last = paired() ? first + 1 : first
    const pages = first === last ? String(first) : `${first}–${last}`
    const key = `${current}:${pages}`
    if (key === reported) return
    reported = key
    // NOTE: Both visible pages count towards progress, but bookmarks target the focused page.
    events.move({
      locator: target(current),
      fraction: last / count,
      label: `${pages} / ${count}`,
      chapter: label(current),
    })
  }
  function dimensions(el: Page, ratio: number) {
    const rotation = prefs.rotation || 0
    const swapped = rotation % 180 !== 0
    const aspect = swapped ? 1 / ratio : ratio
    const slot = paired() ? (scroller.clientWidth - spreadGap) / 2 : scroller.clientWidth
    const width = prefs.scroll ? Math.min(1080, slot) : Math.min(slot, scroller.clientHeight * aspect)
    const w = Math.max(1, Math.floor((width * prefs.zoom) / 100))
    const h = Math.max(1, Math.round(w / aspect))
    el.style.width = `${w}px`
    el.style.height = `${h}px`
    const visible = 1 - Math.min(20, Math.max(0, prefs.crop || 0)) / 50
    el.sheet.style.width = `${(swapped ? h : w) / visible}px`
    el.sheet.style.height = `${(swapped ? w : h) / visible}px`
    el.sheet.style.transform = `translate(-50%, -50%) rotate(${rotation}deg)`
  }
  function alignHorizontal() {
    const extra = Math.max(0, scroller.scrollWidth - scroller.clientWidth)
    const right = prefs.rtl ? current === firstPage() : current !== firstPage()
    scroller.scrollLeft = paired() ? (right ? extra : 0) : extra / 2
  }
  // NOTE: A clamped jump can trigger a scroll event for a neighbouring page.
  let anchoredTop: number | undefined
  let remainder = 0
  function anchor(top: number) {
    remainder = 0
    scroller.scrollTop = top
    anchoredTop = scroller.scrollTop
  }
  function resizePage(el: Page, ratio: number) {
    const page = Number(el.dataset.page)
    if (ratios.get(page) === ratio) return
    ratios.set(page, ratio)
    const top = scroller.scrollTop
    const before = el.offsetHeight
    dimensions(el, ratio)
    if (!prefs.scroll) alignHorizontal()
    else if (page < current) {
      const adjusted = top + el.offsetHeight - before
      if (top === anchoredTop) anchor(adjusted)
      else scroller.scrollTop = adjusted
    } else if (top === anchoredTop) anchoredTop = scroller.scrollTop
  }
  async function drawImage(el: Page, page: number, signal: AbortSignal) {
    const entry = entries[page - 1]
    const type = entry.filename.toLowerCase().split('.').at(-1)!.replace('jpg', 'jpeg')
    const image = await entry.getData!(new BlobWriter(`image/${type}`), { useWebWorkers: false, signal })
    if (signal.aborted) return
    const img = new Image()
    img.alt = label(page)
    img.draggable = false
    // NOTE: OCR may read the image URL again after decoding.
    const url = URL.createObjectURL(image)
    signal.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true })
    img.src = url
    await img.decode()
    if (signal.aborted) return
    resizePage(el, img.naturalWidth / img.naturalHeight)
    el.surface.replaceChildren(img)
    el.image = img
  }
  async function drawPDF(el: Page, page: number, signal: AbortSignal) {
    const sheet = await pdf!.getPage(page)
    if (signal.aborted) return
    const base = sheet.getViewport({ scale: 1 })
    resizePage(el, base.width / base.height)
    const scale = parseFloat(el.sheet.style.width) / base.width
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
    el.surface.replaceChildren(canvas, layer)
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
    el.words = words
    el.image = canvas
    text.set(page, words.textContentItemsStr.join(' '))
  }
  // NOTE: Reading order stays logical even in right-to-left spreads.
  const readingPages = () => (prefs.scroll ? list.slice(current - 1, current) : list)
  const pageText = (el: Page) => text.get(Number(el.dataset.page)) ?? ''
  let speech: { start: number; end: number } | undefined
  function highlightSpeech(start: number, end: number) {
    for (const el of tasks.keys()) el.surface.querySelectorAll('.fixed-speech').forEach((m) => m.remove())
    speech = end > start ? { start, end } : undefined
    if (!speech) return
    let offset = 0
    for (const el of readingPages()) {
      const words = el.words
      if (words) {
        const range = document.createRange()
        const fragment = document.createDocumentFragment()
        let pos = offset
        // NOTE: Speech offsets include a space between runs, even empty ones.
        for (let i = 0; i < words.textDivs.length && pos < end; i++) {
          const node = words.textDivs[i].firstChild
          const length = words.textContentItemsStr[i].length
          if (node && pos + length > start) {
            range.setStart(node, Math.max(0, start - pos))
            range.setEnd(node, Math.min(length, end - pos))
            for (const box of boxesFor(range, el, prefs.rotation)) fragment.append(overlay(box, 'fixed-speech'))
          }
          pos += length + 1
        }
        el.surface.append(fragment)
      }
      offset += pageText(el).length + 1
    }
  }
  function render(el: Page) {
    const pending = tasks.get(el)
    if (pending || disposed || !scroller.contains(el)) return pending?.done
    const controller = new AbortController()
    const done = paint(el, controller.signal)
    tasks.set(el, { controller, done })
    return done
  }
  async function paint(el: Page, signal: AbortSignal) {
    const page = Number(el.dataset.page)
    try {
      if (comic) await drawImage(el, page, signal)
      else if (djvu) {
        const result = djvu.render(page, (ratio) => {
          resizePage(el, ratio)
          return parseFloat(el.sheet.style.width)
        })
        el.surface.replaceChildren(result.canvas, result.layer)
        el.image = result.canvas
        el.words = result.words
        text.set(page, result.text)
      } else await drawPDF(el, page, signal)
      if (signal.aborted) return
      drawHighlights(el, highlights)
      if (speech && readingPages().includes(el)) highlightSpeech(speech.start, speech.end)
    } catch (e) {
      if (!signal.aborted) {
        el.surface.textContent = `${label(page)}加载失败`
        events.error(el.surface.textContent)
        console.error(e)
      }
    }
  }
  function release(el: Page) {
    const task = tasks.get(el)
    if (!task) return
    task.controller.abort()
    tasks.delete(el)
    el.words = undefined
    el.image = undefined
    el.surface.replaceChildren()
  }
  const observer = new IntersectionObserver(
    (changes) => {
      for (const entry of changes) {
        const el = entry.target as Page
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
    const sheet = document.createElement('div')
    const surface = document.createElement('div')
    sheet.className = 'fixed-sheet'
    surface.className = 'fixed-surface'
    sheet.append(surface)
    const el: Page = Object.assign(document.createElement('div'), { sheet, surface })
    el.append(sheet)
    el.className = 'fixed-page'
    el.dataset.page = String(n)
    el.setAttribute('aria-label', label(n))
    dimensions(el, ratios.get(n) ?? ratios.get(1) ?? 0.7)
    return el
  }
  async function renderCurrent() {
    const page = focusedPage()
    await Promise.all(readingPages().map(render))
    if (!disposed && ready && page === focusedPage()) relocate()
  }
  function layout() {
    const previous = prefs.scroll && scroller.classList.contains('continuous') ? list[current - 1] : undefined
    const offset = previous ? (scroller.scrollTop - previous.offsetTop) / Math.max(1, previous.offsetHeight) : 0
    clear()
    scroller.classList.toggle('continuous', prefs.scroll)
    if (prefs.scroll) {
      list = Array.from({ length: count }, (_, i) => makePage(i + 1))
      const fragment = document.createDocumentFragment()
      for (const el of list) fragment.append(el)
      scroller.append(fragment)
      const page = focusedPage()
      anchor(page.offsetTop + Math.max(-scroller.clientHeight * 0.3, offset * page.offsetHeight))
      for (const el of list) observer.observe(el)
    } else {
      list = [makePage(firstPage())]
      if (paired()) {
        list.push(makePage(firstPage() + 1))
        const row = document.createElement('div')
        row.className = 'fixed-spread'
        row.style.gap = `${spreadGap}px`
        if (prefs.rtl) row.style.flexDirection = 'row-reverse'
        row.append(...list)
        scroller.append(row)
      } else scroller.append(list[0])
      scroller.scrollTop = 0
    }
    alignHorizontal()
    return renderCurrent()
  }
  function resizeLayout() {
    const { scrollLeft, scrollTop, scrollWidth, scrollHeight, clientWidth, clientHeight } = scroller
    const x = (scrollLeft + clientWidth / 2) / scrollWidth
    const y = (scrollTop + clientHeight / 2) / scrollHeight
    void layout()
    if (scrollWidth > clientWidth) scroller.scrollLeft = x * scroller.scrollWidth - clientWidth / 2
    if (!prefs.scroll && scrollHeight > clientHeight) scroller.scrollTop = y * scroller.scrollHeight - clientHeight / 2
  }
  function focus(page: number) {
    if (speech && current !== page) highlightSpeech(0, 0)
    current = page
  }
  function show(n: number) {
    if (!ready || disposed) return
    const next = Math.max(1, Math.min(count, n))
    const direction = (next > current ? 1 : -1) * (prefs.rtl ? -1 : 1)
    const changed = firstPage(next) !== firstPage()
    focus(next)
    if (!comic) window.getSelection()?.removeAllRanges()
    if (!prefs.scroll && changed) {
      void layout()
      if (prefs.animated && !matchMedia('(prefers-reduced-motion: reduce)').matches)
        scroller.firstElementChild?.animate(
          [
            { transform: `translateX(${direction * 8}%)`, opacity: 0.55 },
            { transform: 'translateX(0)', opacity: 1 },
          ],
          { duration: 230, easing: 'ease-out' },
        )
      return
    }
    if (prefs.scroll) anchor(focusedPage().offsetTop)
    else alignHorizontal()
    void renderCurrent()
  }
  function turn(delta: -1 | 1) {
    const next = firstPage() + delta * (spread() ? 2 : 1)
    if (next >= 1 && next <= count) show(next)
  }
  const atEnd = () => scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 1
  function scrollBy(pixels: number) {
    if (!ready || disposed || !prefs.scroll) return false
    remainder += pixels
    const step = Math.trunc(remainder)
    remainder -= step
    if (step) scroller.scrollTop += step
    if (!atEnd()) return true
    if (current !== count) {
      focus(count)
      relocate()
    }
    return false
  }
  let frame = 0
  function flushScroll() {
    if (disposed || !ready || !prefs.scroll || anchoredTop === scroller.scrollTop) return
    anchoredTop = undefined
    const y = scroller.scrollTop + scroller.clientHeight * 0.3
    let low = 0,
      high = list.length - 1
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      if (list[mid].offsetTop <= y) low = mid
      else high = mid - 1
    }
    const page = atEnd() ? count : low + 1
    if (current !== page) {
      focus(page)
      relocate()
    }
  }
  scroller.addEventListener('scroll', () => {
    if (!prefs.scroll || frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      flushScroll()
    })
  })
  let size = `${host.clientWidth}:${host.clientHeight}`
  const resize = new ResizeObserver(() => {
    const next = `${host.clientWidth}:${host.clientHeight}`
    if (size !== next && ready) resizeLayout()
    size = next
  })
  resize.observe(host)
  let touch: Touch | undefined
  scroller.addEventListener(
    'touchstart',
    (e) => {
      touch = e.touches.length === 1 && !(e.target as Element).closest('[data-ink]') ? e.touches[0] : undefined
    },
    { passive: true },
  )
  scroller.addEventListener('touchcancel', () => {
    touch = undefined
  })
  scroller.addEventListener('touchend', (e) => {
    const start = touch
    touch = undefined
    if (!start || prefs.scroll || scroller.scrollWidth > scroller.clientWidth || window.getSelection()?.toString())
      return
    const dx = e.changedTouches[0].clientX - start.clientX
    const dy = e.changedTouches[0].clientY - start.clientY
    const forward = prefs.rtl ? dx > 0 : dx < 0
    if (Math.abs(dx) > Math.max(55, Math.abs(dy) * 1.6)) turn(forward ? 1 : -1)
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
    const page = range.startContainer.parentElement?.closest<Page>('.fixed-page')
    if (!page || !scroller.contains(page) || !page.surface.contains(range.endContainer)) {
      events.select(null)
      return
    }
    const boxes = boxesFor(range, page, prefs.rotation).map((box) => box.map((n) => n.toFixed(3)).join(','))
    if (!boxes.length) {
      events.select(null)
      return
    }
    events.select({
      locator: `${target(Number(page.dataset.page))}@${[...new Set(boxes)].join(';')}`,
      quote: sel.toString().trim(),
    })
  }
  if (!comic) document.addEventListener('selectionchange', selection)
  return {
    toc,
    currentEntry: () => toc.findLast((entry) => pageNumber(entry.target) <= current),
    clearSelection: () => window.getSelection()?.removeAllRanges(),
    flushScroll,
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
      } else if (/\.djvu?$/.test(file.name)) {
        djvu = await (await import('./djvu')).openDjvu(file)
        if (disposed) {
          djvu.close()
          return
        }
        count = djvu.count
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
        relocate()
      }
    },
    go(value) {
      show(typeof value === 'number' ? value : pageNumber(value))
    },
    turn,
    scrollBy,
    pages: () => ({ current, count }),
    pageImage: () => focusedPage()?.image,
    highlightSpeech,
    configure(next: Preferences) {
      const changed =
        next.scroll !== prefs.scroll ||
        next.rotation !== prefs.rotation ||
        next.crop !== prefs.crop ||
        spread(next) !== spread() ||
        (spread(next) && next.rtl !== prefs.rtl)
      if (speech && spread() !== spread(next)) highlightSpeech(0, 0)
      const zoomed = next.zoom !== prefs.zoom
      prefs = next
      if (changed && ready) void layout()
      else if (zoomed && ready) resizeLayout()
    },
    async *search(query, signal) {
      if (comic) return
      const needle = query.toLowerCase()
      for (let n = 1; n <= count && !signal.aborted && !disposed; n++) {
        if (!text.has(n) && djvu) {
          text.set(n, djvu.text(n))
          if (n % 20 === 0) await new Promise((resolve) => setTimeout(resolve, 0))
        }
        if (!text.has(n) && pdf) {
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
    text: () => (comic ? '' : readingPages().map(pageText).join('\n')),
    destroy() {
      disposed = true
      resize.disconnect()
      cancelAnimationFrame(frame)
      document.removeEventListener('selectionchange', selection)
      clear()
      list = []
      scroller.remove()
      djvu?.close()
      void loading?.destroy()
      void archive?.close()
    },
  }
}
