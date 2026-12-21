import { View, type Item } from 'foliate-js/view.js'
import { Overlayer } from 'foliate-js/overlayer.js'
import type { CreateEngine, Entry, Highlight, Preferences } from './engine'

function typography(css: string) {
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(css)
  const allowed =
    /^(font-(family|size|weight|style)|line-height|letter-spacing|word-spacing|text-(align|indent|decoration|transform)|color|background-color|margin(-[a-z-]+)?|padding(-[a-z-]+)?)$/
  return Array.from(sheet.cssRules)
    .flatMap((rule) => {
      if (!(rule instanceof CSSStyleRule) || !/^[\w\s.,#>*:+~-]+$/.test(rule.selectorText)) return []
      const clean = document.createElement('span').style
      for (const name of Array.from(rule.style)) {
        const value = rule.style.getPropertyValue(name)
        if (allowed.test(name) && !/[\\;{}@]|url\s*\(/i.test(value)) clean.setProperty(name, value, 'important')
      }
      return [`${rule.selectorText}{${clean.cssText}}`]
    })
    .join('\n')
}

function spokenRange(range: Range, start: number, end: number) {
  const root = range.commonAncestorContainer
  const doc = root.ownerDocument!
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const sentence = doc.createRange()
  let offset = 0
  for (
    let node: Node | null = root.nodeType === Node.TEXT_NODE ? root : walker.nextNode();
    node;
    node = walker.nextNode()
  ) {
    if (!range.intersectsNode(node)) continue
    const from = node === range.startContainer ? range.startOffset : 0
    const to = node === range.endContainer ? range.endOffset : node.textContent!.length
    const next = offset + to - from
    if (start >= offset && start < next) sentence.setStart(node, from + start - offset)
    if (end <= next) {
      sentence.setEnd(node, from + end - offset)
      return sentence
    }
    offset = next
  }
}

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
      margin: `${next.margin}px`,
      gap: `${next.gap}%`,
      flow: next.scroll ? 'scrolled' : 'paginated',
    }
    for (const [key, value] of Object.entries(attrs)) if (r.getAttribute(key) !== value) r.setAttribute(key, value)
    r.toggleAttribute('animated', next.animated && !next.scroll)
    const style = getComputedStyle(host)
    const ink = style.color
    const paper = getComputedStyle(host.parentElement!).backgroundColor
    const texture =
      next.texture === 'dots'
        ? 'radial-gradient(currentColor 0.45px,transparent 0.65px) 0 0 / 18px 18px'
        : next.texture === 'lines'
          ? `repeating-linear-gradient(transparent 0 ${next.size * next.spacing - 1}px, #80808026 ${next.size * next.spacing}px)`
          : 'none'
    const font =
      next.font === 'custom' && next.family
        ? `"${CSS.escape(next.family)}", "Noto Sans SC Variable", serif`
        : next.font === 'serif'
          ? 'Georgia, "Songti SC", "Noto Serif CJK SC", "Noto Sans SC Variable", serif'
          : next.font === 'monospace'
            ? 'monospace, "Noto Sans SC Variable"'
            : 'system-ui, "Noto Sans SC Variable", sans-serif'
    r.setStyles(`
      @import url('${location.origin}/fonts/index.css');
      html, body, body * { color: ${ink} !important; background-color: transparent !important; }
      html { --theme-bg-color: ${paper}; background: ${paper} ${texture} !important; color-scheme: ${next.theme === 'night' ? 'dark' : 'light'}; }
      html, body { ${next.vertical ? 'writing-mode: vertical-rl !important;' : ''} letter-spacing:${next.letter}em !important; font: ${next.size}px/${next.spacing} ${font} !important; }
      p, li, div, blockquote, span { font-family: ${font} !important; line-height: ${next.spacing} !important; }
      p { font-size: 1rem !important; margin-block: ${next.paragraph}em !important; text-indent:${next.indent}em !important; text-align:${next.align} !important; white-space: pre-wrap; }
      h1,h2,h3 { line-height: 1.4 !important; }
      img, svg, video, table { max-width: 100% !important; }
      pre { white-space: pre-wrap; overflow-wrap: anywhere; }
      a { color: ${next.theme === 'night' ? '#8dd6c2' : '#216859'} !important; }
      ::selection, ::highlight(speech) { background: #dbad6580; }
      ${typography(next.css)}
    `)
  }
  function paint(list: Highlight[], remove = false) {
    for (const mark of list) {
      view.addAnnotation({ value: mark.locator, color: mark.color, style: mark.style }, remove).catch(() => {
        if (!disposed) events.error('部分标注无法定位')
      })
    }
  }
  view.addEventListener('create-overlay', () => paint(marks))
  view.addEventListener('draw-annotation', (e) => {
    const { draw, annotation } = (e as CustomEvent).detail
    const styles = {
      underline: Overlayer.underline,
      strike: Overlayer.strikethrough,
      wave: Overlayer.squiggly,
      highlight: Overlayer.highlight,
    }
    draw(styles[annotation.style as keyof typeof styles] ?? Overlayer.highlight, {
      color: annotation.color,
      writingMode: prefs.vertical ? 'vertical-rl' : 'horizontal-tb',
    })
  })
  view.addEventListener('external-link', (e) => e.preventDefault())
  view.addEventListener('load', (e) => {
    const { doc, index }: { doc: Document; index: number } = (e as CustomEvent).detail
    let touch: Touch | undefined
    doc.addEventListener(
      'touchstart',
      (e) => {
        touch = !prefs.scroll && (prefs.rtl || prefs.vertical) && e.touches.length === 1 ? e.touches[0] : undefined
        if (touch) e.stopPropagation()
      },
      true,
    )
    doc.addEventListener(
      'touchmove',
      (e) => {
        if (touch) e.stopPropagation()
      },
      true,
    )
    doc.addEventListener('touchcancel', () => {
      touch = undefined
    })
    doc.addEventListener(
      'touchend',
      (e) => {
        if (!touch) return
        e.stopPropagation()
        const dx = e.changedTouches[0].screenX - touch.screenX
        const dy = e.changedTouches[0].screenY - touch.screenY
        touch = undefined
        if (Math.abs(dx) > Math.max(42, Math.abs(dy)) && !doc.getSelection()?.toString()) {
          e.preventDefault()
          events.tap(dx < 0 ? 'right' : 'left')
        }
      },
      { capture: true, passive: false },
    )
    doc.addEventListener('keydown', (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return
      const copy = new KeyboardEvent('keydown', { key: event.key, shiftKey: event.shiftKey, cancelable: true })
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
  function atScrollEnd() {
    const r = view.renderer
    return r.start + r.size >= r.viewSize - 2 && r.atEnd
  }
  view.addEventListener('relocate', () => {
    const loc = view.lastLocation
    if (!loc?.cfi || disposed) return
    const r = view.renderer
    const chapter = loc.tocItem?.label || `第 ${(loc.section?.current ?? 0) + 1} 节`
    const label =
      !prefs.scroll && r.pages > 2
        ? `${r.page} / ${r.pages - 2}`
        : `${(loc.section?.current ?? 0) + 1} / ${loc.section?.total ?? 1} 节`
    const fraction = prefs.scroll && atScrollEnd() ? 1 : Math.min(1, Math.max(0, loc.fraction || 0))
    events.move({ locator: loc.cfi, fraction, chapter, label })
  })
  return {
    toc,
    currentEntry() {
      const loc = view.lastLocation
      return loc?.tocItem ? toc.find((item) => item.target === loc.tocItem?.href) : toc[loc?.section?.current ?? 0]
    },
    clearSelection: () => view.deselect(),
    flushScroll: () => view.renderer?.flushScroll?.(),
    configure,
    async open(locator) {
      const book = /\.(txt|md|html)$/.test(file.name) ? await (await import('./text')).textBook(file) : file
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
    text: () => view.lastLocation?.range?.toString() ?? '',
    highlightSpeech(start, end) {
      const range = view.lastLocation?.range
      const win = range?.startContainer.ownerDocument?.defaultView
      if (!range || !win?.CSS.highlights) return
      win.CSS.highlights.delete('speech')
      const sentence = end > start && spokenRange(range, start, end)
      if (sentence) win.CSS.highlights.set('speech', new win.Highlight(sentence))
    },
    scrollBy(pixels) {
      if (atScrollEnd()) return false
      void view.renderer.next(pixels)
      return true
    },
    destroy() {
      disposed = true
      clearTimeout(selectionTimer)
      view.remove()
      if (view.lastLocation) view.close()
      view.book?.destroy?.()
    },
  }
}
