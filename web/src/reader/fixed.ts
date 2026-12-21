import {
  getDocument,
  GlobalWorkerOptions,
  TextLayer,
  type PDFDocumentProxy,
  type PDFDocumentLoadingTask,
} from 'pdfjs-dist/legacy/build/pdf.mjs'
import worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import { ZipReader, BlobReader, BlobWriter, type Entry as ZipEntry } from '@zip.js/zip.js'
import { readingFont, type CreateEngine, type Entry, type Highlight, type Preferences } from './engine'
import { pdfText, renderProse, textRanges, type TextRun } from './pdfText'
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
  runs?: TextRun[]
  rotation: number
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
function boxesFor(range: Range, page: Page) {
  const area = page.sheet.getBoundingClientRect()
  if (!area.width || !area.height) return []
  return Array.from(range.getClientRects())
    .filter((r) => r.width && r.height)
    .map((rect) => {
      const x = ((rect.left - area.left) / area.width) * 100
      const y = ((rect.top - area.top) / area.height) * 100
      const w = (rect.width / area.width) * 100
      const h = (rect.height / area.height) * 100
      switch (page.rotation) {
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

// NOTE: Text offsets survive a change of font or width. Older original-page marks store rectangles instead.
function markBoxes(page: Page, location: string, quote: string) {
  if (/^\d+:\d+$/.test(location)) {
    const [start, end] = location.split(':').map(Number)
    return textRanges(page.runs ?? [], start, end).flatMap((range) => boxesFor(range, page))
  }
  if (page.classList.contains('reflow')) {
    const text = page.surface.textContent
    const start = text.indexOf(quote)
    if (start < 0 || text.lastIndexOf(quote) !== start) return []
    return textRanges(page.runs ?? [], start, start + quote.length).flatMap((range) => boxesFor(range, page))
  }
  return location
    .split(';')
    .map((box) => box.split(',').map(Number))
    .filter((values) => values.length === 4 && values.every(Number.isFinite))
}

function drawHighlights(page: Page, marks: Highlight[]) {
  page.surface.querySelectorAll('.fixed-mark').forEach((m) => m.remove())
  for (const mark of marks) {
    const [location, boxes] = mark.locator.split('@')
    if (mark.style === 'ink' || !boxes || location !== target(Number(page.dataset.page))) continue
    for (const values of markBoxes(page, boxes, mark.quote)) {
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

  const reflow = (settings = prefs) => !!pdf && settings.pdfReflow
  const spread = (settings = prefs) => !reflow(settings) && !settings.scroll && settings.spread
  const firstPage = (page = current) => (spread() ? page - ((page - 1) % 2) : page)
  const paired = () => spread() && firstPage() < count
  const focusedPage = () => list[prefs.scroll ? current - 1 : current - firstPage()]

  function pageTravel(el: Page) {
    return el.classList.contains('reflow') ? Math.max(0, el.offsetHeight - scroller.clientHeight) : 0
  }
  let reflowOffset = 0
  let reported = ''
  function relocate() {
    const first = firstPage()
    const last = paired() ? first + 1 : first
    const pages = first === last ? String(first) : `${first}–${last}`
    const page = focusedPage()
    const travel = pageTravel(page)
    const offset = travel ? Math.min(1, Math.max(0, (scroller.scrollTop - page.offsetTop) / travel)) : 1
    if (travel) reflowOffset = offset
    const key = `${current}:${pages}:${offset}`
    if (key === reported) return
    reported = key
    // NOTE: Both visible pages count towards progress, but bookmarks target the focused page.
    events.move({
      locator: target(current),
      fraction: (last - 1 + offset) / count,
      label: `${pages} / ${count}`,
      chapter: label(current),
    })
  }
  function dimensions(el: Page, ratio: number) {
    const rotation = reflow() ? 0 : prefs.rotation
    el.rotation = rotation
    const swapped = rotation % 180 !== 0
    const aspect = swapped ? 1 / ratio : ratio
    const slot = paired() ? (scroller.clientWidth - spreadGap) / 2 : scroller.clientWidth
    const width = prefs.scroll ? Math.min(1080, slot) : Math.min(slot, scroller.clientHeight * aspect)
    const w = Math.max(1, Math.floor((width * (reflow() ? 100 : prefs.zoom)) / 100))
    const h = Math.max(1, Math.round(w / aspect))
    el.style.width = `${w}px`
    el.style.height = `${h}px`
    const visible = reflow() ? 1 : 1 - Math.min(20, Math.max(0, prefs.crop || 0)) / 50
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
    const before = el.offsetHeight
    const top = scroller.scrollTop
    dimensions(el, ratio)
    if (!prefs.scroll) alignHorizontal()
    else compensateHeight(el, before, top)
  }
  function compensateHeight(el: Page, before: number, top: number) {
    if (Number(el.dataset.page) < current) {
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
  function styleProse() {
    const style = scroller.style
    style.setProperty('--pdf-font', readingFont(prefs))
    style.setProperty('--pdf-size', `${prefs.size}px`)
    style.setProperty('--pdf-spacing', String(prefs.spacing))
    style.setProperty('--pdf-letter', `${prefs.letter}em`)
    style.setProperty('--pdf-margin', `${prefs.margin}px`)
    style.setProperty('--pdf-indent', `${prefs.indent}em`)
    style.setProperty('--pdf-paragraph', `${prefs.paragraph}em`)
    style.setProperty('--pdf-align', prefs.align)
    style.setProperty('--pdf-width', `${prefs.width}px`)
  }
  function fitProse(el: Page) {
    const before = el.offsetHeight
    const top = scroller.scrollTop
    const offset = top - el.offsetTop
    const height = el.sheet.offsetHeight
    if (height === before) return
    el.style.height = `${height}px`
    if (el === focusedPage() && offset > 0 && before) anchor(el.offsetTop + (offset * height) / before)
    else if (prefs.scroll) compensateHeight(el, before, top)
    if (ready && el === focusedPage()) relocate()
  }
  const proseResize = new ResizeObserver((entries) => {
    for (const { target } of entries) {
      const page = target.parentElement as Page
      if (!tasks.has(page)) continue
      fitProse(page)
      drawHighlights(page, highlights)
      if (speech && page === focusedPage()) highlightSpeech(speech.start, speech.end)
    }
  })
  async function drawPDF(el: Page, page: number, signal: AbortSignal) {
    const sheet = await pdf!.getPage(page)
    if (signal.aborted) return
    const content = await sheet.getTextContent().catch(() => undefined)
    if (signal.aborted) return
    const { text: body, starts } = content ? pdfText(content) : { text: '', starts: [] }
    text.set(page, body)
    if (reflow() && body.trim()) {
      el.rotation = 0
      el.classList.add('reflow')
      el.style.removeProperty('width')
      el.sheet.removeAttribute('style')
      el.runs = renderProse(el.surface, body)
      const restore = reflowOffset
      fitProse(el)
      if (el === focusedPage() && restore) {
        anchor(el.offsetTop + restore * pageTravel(el))
        if (ready) relocate()
      }
      proseResize.observe(el.sheet)
      sheet.cleanup()
      return
    }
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
    const words = content && new TextLayer({ textContentSource: content, container: layer, viewport })
    signal.addEventListener(
      'abort',
      () => {
        render.cancel()
        words?.cancel()
        canvas.width = 0
        canvas.height = 0
        sheet.cleanup()
      },
      { once: true },
    )
    await Promise.all([render.promise, words?.render()])
    if (signal.aborted) return
    el.runs = words?.textDivs.flatMap((span, i) =>
      span.firstChild ? [{ node: span.firstChild as Text, start: starts[i] }] : [],
    )
    el.image = canvas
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
      const fragment = document.createDocumentFragment()
      for (const range of textRanges(el.runs ?? [], start - offset, end - offset)) {
        for (const box of boxesFor(range, el)) fragment.append(overlay(box, 'fixed-speech'))
      }
      el.surface.append(fragment)
      if (reflow()) el.surface.querySelector('.fixed-speech')?.scrollIntoView({ block: 'nearest' })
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
        let start = 0
        el.runs = result.words.textDivs.map((span) => {
          const run = { node: span.firstChild as Text, start }
          start += run.node.length + 1
          return run
        })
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
    proseResize.unobserve(el.sheet)
    el.runs = undefined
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
    const el: Page = Object.assign(document.createElement('div'), { sheet, surface, rotation: 0 })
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
    if (reflow()) styleProse()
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
    if (current === page) return
    if (speech) highlightSpeech(0, 0)
    reflowOffset = 0
    current = page
  }
  function reveal(page: Page, locator: string) {
    const location = locator.split('@')[1]
    if (!location || !pdf) return
    const quote = highlights.find((mark) => mark.locator === locator)?.quote ?? ''
    const boxes = markBoxes(page, location, quote)
    if (!boxes.length) return
    scroller.querySelectorAll('.fixed-match').forEach((match) => match.remove())
    const matches = boxes.map((box) => overlay(box, 'fixed-match'))
    page.surface.append(...matches)
    matches[0].scrollIntoView({ block: 'center', inline: 'nearest' })
    window.setTimeout(() => matches.forEach((match) => match.remove()), 2400)
  }
  async function show(n: number, locator = '', offset = 0) {
    if (!ready || disposed) return
    const next = Math.max(1, Math.min(count, n))
    const direction = (next > current ? 1 : -1) * (prefs.rtl ? -1 : 1)
    const changed = firstPage(next) !== firstPage()
    focus(next)
    if (!comic) window.getSelection()?.removeAllRanges()
    if (!prefs.scroll && changed) {
      const loaded = layout()
      if (prefs.animated && !matchMedia('(prefers-reduced-motion: reduce)').matches)
        scroller.firstElementChild?.animate(
          [
            { transform: `translateX(${direction * 8}%)`, opacity: 0.55 },
            { transform: 'translateX(0)', opacity: 1 },
          ],
          { duration: 230, easing: 'ease-out' },
        )
      await loaded
    } else {
      if (prefs.scroll || reflow()) anchor(focusedPage().offsetTop)
      else alignHorizontal()
      await renderCurrent()
    }
    if (disposed || current !== next) return
    const page = focusedPage()
    if (offset && pageTravel(page)) anchor(page.offsetTop + offset * pageTravel(page))
    if (locator) reveal(page, locator)
    relocate()
  }
  function turn(delta: -1 | 1, unit: 'screen' | 'page' = 'screen') {
    const page = focusedPage()
    if (reflow() && unit === 'screen' && pageTravel(page)) {
      const top = page.offsetTop
      const bottom = top + pageTravel(page)
      const step = Math.max(scroller.clientHeight / 2, scroller.clientHeight - prefs.spacing * prefs.size)
      const y = scroller.scrollTop
      if (delta > 0 ? y < bottom - 1 : y > top + 1) {
        anchor(delta > 0 ? Math.min(bottom, y + step) : Math.max(top, y - step))
        relocate()
        return
      }
    }
    const next = firstPage() + delta * (spread() ? 2 : 1)
    if (next >= 1 && next <= count) void show(next, '', delta < 0 ? 1 : 0)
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
    if (disposed || !ready || anchoredTop === scroller.scrollTop) return
    anchoredTop = undefined
    if (!prefs.scroll) {
      if (reflow()) relocate()
      return
    }
    const y = scroller.scrollTop + scroller.clientHeight * 0.3
    let low = 0,
      high = list.length - 1
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      if (list[mid].offsetTop <= y) low = mid
      else high = mid - 1
    }
    const page = atEnd() ? count : low + 1
    if (current !== page || reflow()) {
      focus(page)
      relocate()
    }
  }
  scroller.addEventListener('scroll', () => {
    if ((!prefs.scroll && !reflow()) || frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      flushScroll()
    })
  })
  let size = `${host.clientWidth}:${host.clientHeight}`
  const resize = new ResizeObserver(() => {
    const next = `${host.clientWidth}:${host.clientHeight}`
    if (size !== next && ready) {
      if (!reflow()) resizeLayout()
      else {
        for (const el of list) {
          if (!el.classList.contains('reflow')) dimensions(el, ratios.get(Number(el.dataset.page)) ?? ratios.get(1)!)
        }
        relocate()
      }
    }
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
    if (page.classList.contains('reflow')) {
      const prefix = document.createRange()
      prefix.selectNodeContents(page.surface)
      prefix.setEnd(range.startContainer, range.startOffset)
      const start = prefix.toString().length
      events.select({
        locator: `${target(Number(page.dataset.page))}@${start}:${start + range.toString().length}`,
        quote: sel.toString().trim(),
      })
      return
    }
    const boxes = boxesFor(range, page).map((box) => box.map((n) => n.toFixed(3)).join(','))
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
    async open(locator, fraction) {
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
      const offset = (fraction ?? 0) * count - (current - 1)
      if (reflow() && offset > 0) reflowOffset = Math.min(offset, 1)
      await layout()
      if (!disposed) {
        ready = true
        reveal(focusedPage(), locator)
        relocate()
      }
    },
    go(value, fraction) {
      const n = typeof value === 'number' ? value : pageNumber(value)
      const offset = fraction === undefined ? 0 : Math.max(0, Math.min(1, fraction * count - (n - 1)))
      void show(n, typeof value === 'string' ? value : '', offset)
    },
    turn,
    scrollBy,
    pages: () => ({ current, count }),
    pageImage: () => focusedPage()?.image,
    highlightSpeech,
    configure(next: Preferences) {
      const changed =
        reflow(next) !== reflow() ||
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
      else if (reflow()) styleProse()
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
          text.set(n, pdfText(words).text)
        }
        const line = text.get(n)!
        const index = line.toLowerCase().indexOf(needle)
        if (index >= 0)
          yield {
            label: `${label(n)} · ${line.slice(Math.max(0, index - 32), index + query.length + 32)}`,
            target: pdf ? `${target(n)}@${index}:${index + query.length}` : target(n),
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
      proseResize.disconnect()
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
