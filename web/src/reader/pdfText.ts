import type { TextContent, TextItem } from 'pdfjs-dist/types/src/display/api'

export type TextRun = { node: Text; start: number }

const eastAsian = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}，。！？；：、]/u

// NOTE: PDF.js runs can end mid-word. Use the baseline and type size to distinguish wrapping from paragraph breaks.
export function pdfText(content: TextContent) {
  const starts: number[] = []
  let text = ''
  let last: TextItem | undefined
  let lineBreak = false
  let lineStart = 0
  for (const item of content.items) {
    if (!('str' in item)) continue
    if (!item.str.trim()) {
      starts.push(text.length)
      if (item.str && text && !text.endsWith(' ')) text += ' '
      lineBreak ||= item.hasEOL
      continue
    }
    const [, , , , x, y] = item.transform
    if (last) {
      const size = Math.max(last.height, item.height, 1)
      const dy = last.transform[5] - y
      const newLine = lineBreak || Math.abs(dy) > size * 0.7
      const indent = x - lineStart
      const sizeChanged = Math.abs(last.height - item.height) > size * 0.2
      if (newLine && (dy < 0 || dy > size * 1.65 || indent > size || sizeChanged)) {
        text += '\n'
      } else if (newLine && /[a-z]-$/i.test(last.str) && text.endsWith('-') && /^[a-z]/.test(item.str)) {
        text = text.slice(0, -1)
      } else if (
        (newLine || x - last.transform[4] - last.width > size * 0.2) &&
        !/\s/.test(text.at(-1)!) &&
        !/^[\s,.!?;:]/.test(item.str) &&
        !eastAsian.test(text.at(-1)!) &&
        !eastAsian.test(item.str[0])
      ) {
        text += ' '
      }
      if (newLine) lineStart = x
    } else lineStart = x
    starts.push(text.length)
    text += item.str
    last = item
    lineBreak = item.hasEOL
  }
  return { text, starts }
}

export function renderProse(surface: HTMLElement, text: string) {
  const article = document.createElement('article')
  article.className = 'pdf-prose'
  const runs: TextRun[] = []
  let start = 0
  for (const line of text.split('\n')) {
    const p = document.createElement('p')
    p.dir = 'auto'
    const node = document.createTextNode(line)
    runs.push({ node, start })
    p.append(node)
    if (start) article.append('\n')
    article.append(p)
    start += line.length + 1
  }
  surface.replaceChildren(article)
  return runs
}

export function textRanges(runs: TextRun[], start: number, end: number) {
  const ranges: Range[] = []
  for (const run of runs) {
    if (run.start >= end) break
    const from = Math.max(0, start - run.start)
    const to = Math.min(run.node.length, end - run.start)
    if (from >= to) continue
    const range = document.createRange()
    range.setStart(run.node, from)
    range.setEnd(run.node, to)
    ranges.push(range)
  }
  return ranges
}
