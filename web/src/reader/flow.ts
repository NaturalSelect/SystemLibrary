import { View, type Item } from 'foliate-js/view.js'
import { Overlayer } from 'foliate-js/overlayer.js'
import type { CreateEngine, Entry, Highlight, Preferences } from './engine'

function flatten(items: Item[], depth = 0): Entry[] {
  return items.flatMap((item) => [
    ...(item.href ? [{ label: item.label, target: item.href, depth }] : []),
    ...flatten(item.subitems ?? [], depth + 1),
  ])
}

export const createFlow: CreateEngine = (host, file, initial, events) => {
  const view = new View()
  host.append(view)
  let prefs = initial
  let disposed = false
  let marks: Highlight[] = []
  let selectionTimer: number | undefined
  const toc: Entry[] = []
  const configure = (next: Preferences) => {
    prefs = next
    const r = view.renderer
    if (!r?.setStyles) return
    const attrs = {
      'max-inline-size': `${next.width}px`,
      'max-column-count': String(next.columns),
      margin: '12px',
      gap: '9%',
      flow: next.scroll ? 'scrolled' : 'paginated',
    }
    for (const [key, value] of Object.entries(attrs)) if (r.getAttribute(key) !== value) r.setAttribute(key, value)
    const style = getComputedStyle(host)
    const ink = style.color
    const paper = style.getPropertyValue('--paper')
    const font =
      next.font === 'serif'
        ? 'Georgia, "Songti SC", "Noto Serif CJK SC", "Noto Sans SC Variable", serif'
        : next.font === 'monospace'
          ? 'monospace, "Noto Sans SC Variable"'
          : 'system-ui, "Noto Sans SC Variable", sans-serif'
    r.setStyles(`
      @import url('${location.origin}/fonts/index.css');
      html, body, body * { color: ${ink} !important; background-color: transparent !important; }
      html { --theme-bg-color: ${paper}; background: ${paper} !important; color-scheme: ${next.theme === 'night' ? 'dark' : 'light'}; }
      html, body { font: ${next.size}px/${next.spacing} ${font} !important; }
      p, li, div, blockquote, span { font-family: ${font} !important; line-height: ${next.spacing} !important; }
      p { font-size: 1rem !important; margin-block: .65em !important; white-space: pre-wrap; }
      h1,h2,h3 { line-height: 1.4 !important; }
      img, svg, video, table { max-width: 100% !important; }
      pre { white-space: pre-wrap; overflow-wrap: anywhere; }
      a { color: ${next.theme === 'night' ? '#8dd6c2' : '#216859'} !important; }
      ::selection { background: #dbad6580; }
    `)
  }
  function paint(list: Highlight[], remove = false) {
    for (const mark of list) {
      view.addAnnotation({ value: mark.locator, color: mark.color }, remove).catch(() => {
        if (!disposed) events.error('部分标注无法定位')
      })
    }
  }
  view.addEventListener('create-overlay', () => paint(marks))
  view.addEventListener('draw-annotation', (e) => {
    const { draw, annotation } = (e as CustomEvent).detail
    draw(Overlayer.highlight, { color: annotation.color })
  })
  view.addEventListener('external-link', (e) => e.preventDefault())
  view.addEventListener('load', (e) => {
    const { doc, index }: { doc: Document; index: number } = (e as CustomEvent).detail
    doc.addEventListener('keydown', (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return
      const copy = new KeyboardEvent('keydown', { key: event.key, cancelable: true })
      if (!window.dispatchEvent(copy)) event.preventDefault()
    })
    doc.addEventListener('selectionchange', () => {
      clearTimeout(selectionTimer)
      selectionTimer = window.setTimeout(() => {
        const sel = doc.getSelection()
        const quote = sel?.toString().trim()
        events.select(quote && sel?.rangeCount ? { locator: view.getCFI(index, sel.getRangeAt(0)), quote } : null)
      }, 220)
    })
    doc.addEventListener('click', (event) => {
      if (event.defaultPrevented || doc.getSelection()?.toString()) return
      const rect = host.getBoundingClientRect()
      const frame = doc.defaultView?.frameElement?.getBoundingClientRect()
      const x = (event.clientX + (frame?.left ?? 0) - rect.x) / rect.width
      events.tap(x < 0.28 ? 'left' : x > 0.72 ? 'right' : 'center')
    })
  })
  view.addEventListener('relocate', () => {
    const loc = view.lastLocation
    if (!loc?.cfi || disposed) return
    const r = view.renderer
    const chapter = loc.tocItem?.label || `第 ${(loc.section?.current ?? 0) + 1} 节`
    const label =
      !prefs.scroll && r.pages > 2
        ? `${r.page} / ${r.pages - 2}`
        : `${(loc.section?.current ?? 0) + 1} / ${loc.section?.total ?? 1} 节`
    events.move({ locator: loc.cfi, fraction: Math.min(1, Math.max(0, loc.fraction || 0)), chapter, label })
  })
  return {
    toc,
    configure,
    async open(locator) {
      const book = /\.(txt|md)$/.test(file.name) ? await (await import('./text')).textBook(file) : file
      if (disposed) return
      await view.open(book)
      if (disposed) return
      configure(prefs)
      toc.push(...flatten(view.book.toc ?? []))
      if (!toc.length)
        view.book.sections.forEach((_, i) =>
          toc.push({ label: `第 ${i + 1} 节`, target: view.getCFI(i), depth: 0 }),
        )
      await view.init({ lastLocation: locator })
      if (!disposed && !view.lastLocation) await view.goTo(0)
    },
    turn(delta) {
      if (delta > 0) void view.next()
      else void view.prev()
    },
    go(target) {
      if (typeof target === 'number') void view.goToFraction(target)
      else void view.goTo(target)
    },
    async *search(query, signal) {
      for await (const group of view.search({ query })) {
        if (signal.aborted || disposed || group === 'done') return
        for (const {
          cfi,
          excerpt: { pre, match, post },
        } of group.subitems ?? []) {
          yield { label: pre + match + post, target: cfi, depth: 0 }
        }
      }
    },
    highlight(next) {
      paint(marks, true)
      marks = next
      paint(marks)
    },
    text: () => view.lastLocation?.range?.toString().trim() ?? '',
    destroy() {
      disposed = true
      clearTimeout(selectionTimer)
      view.remove()
      if (view.lastLocation) view.close()
      view.book?.destroy?.()
    },
  }
}
