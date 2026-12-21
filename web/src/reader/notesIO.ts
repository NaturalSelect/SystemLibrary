import Papa from 'papaparse'
import { isFixed, percent, uid, type Book, type Mark } from '../data'
import { saveText } from '../ui'
import { inkPoints } from './Ink'

export const styles = { highlight: '高亮', underline: '下划线', strike: '删除线', wave: '波浪线' }
export function markKind(m: Mark) {
  return m.style === 'ink' ? '手绘' : m.quote ? '摘录' : '书签'
}
export function matches(m: Mark, query: string) {
  return [m.chapter, m.note, m.quote, ...(m.tags ?? [])]
    .join(' ')
    .toLowerCase()
    .includes(query.trim().toLowerCase())
}

export function exportNotes(book: Book, marks: Mark[], format: string) {
  const rows = marks.map(({ id, locator, fraction, chapter, quote, color, note, style, tags }) => ({
    book: book.id,
    id,
    locator,
    fraction,
    chapter,
    quote,
    color,
    note,
    style: style ?? 'highlight',
    tags: tags ?? [],
  }))
  let text: string
  if (format === 'json') text = JSON.stringify(rows, null, 2)
  else if (format === 'csv')
    text =
      '\ufeff' +
      Papa.unparse(
        rows.map((m) => ({ ...m, tags: JSON.stringify(m.tags) })),
        { escapeFormulae: /^\s*[=+@\-\t\r]|^'/ },
      )
  else {
    const md = format === 'md'
    text =
      (md ? '# ' : '') +
      book.title +
      '\n\n' +
      rows
        .map(
          (m) =>
            `${md ? '## ' : ''}${m.chapter} · ${percent(m.fraction)} · ${markKind(m)} ${m.tags.map((s) => '#' + s).join(' ')}\n\n${md && m.quote ? '> ' + m.quote.replaceAll('\n', '\n> ') : m.quote}\n\n${m.note}`,
        )
        .join('\n\n')
  }
  saveText(`${book.title} · 阅读笔记.${format}`, text)
}

function validLocation(book: Book, m: Mark) {
  if (typeof m.locator !== 'string') return false
  if (m.style === 'ink') return isFixed(book.format) && !!inkPoints(m.locator)
  if (isFixed(book.format)) return /^page:[1-9]\d{0,6}(?:@[0-9.,;:|\[\] -]+)?$/.test(m.locator)
  return /^epubcfi\(\/\d+[^()\r\n]*\)$/.test(m.locator)
}

export async function importNotes(file: File, book: Book, marks: Mark[]) {
  if (file.size > 10 * 1024 * 1024) throw new Error('笔记文件上限 10 MiB')
  const text = await file.text()
  let rows
  if (/\.csv$/i.test(file.name)) {
    const csv = Papa.parse<Record<string, string>>(text, {
      header: true,
      skipEmptyLines: true,
      transform: (s) => s.replace(/^'(?=\s*[=+@\-\t\r]|')/, ''),
    })
    if (csv.errors.length) throw new Error('CSV 格式错误')
    rows = csv.data.map((r) => ({ ...r, fraction: Number(r.fraction), tags: JSON.parse(r.tags || '[]') }))
  } else rows = JSON.parse(text)
  if (!Array.isArray(rows) || rows.length > 5000) throw new Error('请导入不超过 5000 条的笔记列表')
  const key = (m: Mark) => JSON.stringify([m.locator, m.quote, m.note])
  const known = new Set(marks.map(key))
  const ids = new Set(marks.map((m) => m.id))
  const fresh: Mark[] = []
  for (const row of rows) {
    if (!row || row.book !== book.id) throw new Error('笔记不属于当前图书')
    const { locator, fraction, chapter, quote, color, note, style = 'highlight', tags = [] } = row
    const mark: Mark = { id: uid(), locator, fraction, chapter, quote, color, note, style, tags }
    if (
      !validLocation(book, mark) ||
      !Number.isFinite(fraction) ||
      fraction < 0 ||
      fraction > 1 ||
      ![chapter, quote, color, note].every((v) => typeof v === 'string') ||
      !/^#[a-f\d]{6}$/i.test(color) ||
      typeof style !== 'string' ||
      (style !== 'ink' && !Object.hasOwn(styles, style)) ||
      !Array.isArray(tags) ||
      tags.length > 32 ||
      tags.some((tag) => typeof tag !== 'string' || !tag.trim() || new TextEncoder().encode(tag).length > 128) ||
      new Blob([JSON.stringify(mark)]).size > 256 * 1024
    )
      throw new Error('笔记格式或定位信息无效')
    if (ids.has(row.id) || known.has(key(mark))) continue
    known.add(key(mark))
    fresh.push(mark)
  }
  return fresh
}
