declare module 'foliate-js/view.js' {
  interface Item {
    label: string
    href?: string
    subitems?: Item[]
  }
  export class View extends HTMLElement {
    book: { toc?: Item[]; sections: unknown[]; destroy?: () => void }
    renderer: HTMLElement & {
      setStyles?: (css: string) => void
      flushScroll?: () => void
      page: number
      pages: number
      start: number
      scrollProp: 'scrollLeft' | 'scrollTop'
      containerPosition: number
      scrollBy(dx: number, dy: number): void
      snap(vx: number, vy: number): void
      size: number
      viewSize: number
      next(distance: number): Promise<void>
      atEnd: boolean
    }
    lastLocation?: {
      range?: Range
      cfi: string
      fraction: number
      tocItem?: Item
      section?: { current: number; total: number }
    }
    open(book: unknown): Promise<void>
    init(options: { lastLocation: string }): Promise<void>
    close(): void
    deselect(): void
    next(): Promise<void>
    prev(): Promise<void>
    goTo(target: number | string): Promise<unknown>
    goToFraction(n: number): Promise<void>
    getCFI(index: number, range?: Range): string
    search(opts: {
      query: string
    }): AsyncGenerator<
      'done' | { subitems?: { cfi: string; excerpt: { pre: string; match: string; post: string } }[] }
    >
    addAnnotation(mark: { value: string; color: string; style?: string }, remove?: boolean): Promise<unknown>
  }
}
declare module 'foliate-js/overlayer.js' {
  export class Overlayer {
    static underline: typeof Overlayer.highlight
    static strikethrough: typeof Overlayer.highlight
    static squiggly: typeof Overlayer.highlight
    static highlight: (rects: DOMRect[], options: { color: string }) => SVGElement
  }
}
