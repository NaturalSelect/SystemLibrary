import DOMPurify from 'dompurify'
import { marked } from 'marked'

function decode(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength))
  if (bytes[0] === 255 && bytes[1] === 254) return new TextDecoder('utf-16le').decode(buffer)
  if (bytes[0] === 254 && bytes[1] === 255) return new TextDecoder('utf-16be').decode(buffer)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    return new TextDecoder('gb18030').decode(buffer)
  }
}

function sections(text: string, markdown: boolean) {
  const heading = markdown
    ? /^#{1,4}\s+(.+)$/
    : /^((?:第[零〇一二三四五六七八九十百千万两\d]+[章节回卷部篇集]|序章|引子|前言|尾声|后记|chapter\s+[\divxlc]+).{0,70})$/i
  const list: { label: string; source: string }[] = []
  let part = { label: '正文', source: '' }
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const title = line.trim().match(heading)?.[1]
    if (title || part.source.length > 24000) {
      if (part.source.trim()) list.push(part)
      part = { label: title || `第 ${list.length + 1} 节`, source: '' }
    }
    part.source += line + '\n'
  }
  if (part.source.trim()) list.push(part)
  return list
}
function render(source: string, markdown: boolean) {
  if (markdown)
    return DOMPurify.sanitize(marked.parse(source, { async: false }), {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ['style', 'form', 'input', 'button', 'audio', 'video', 'iframe'],
      FORBID_ATTR: ['style', 'srcset'],
    })
  const escaped = source.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return escaped
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => `<p>${l}</p>`)
    .join('')
}
export async function textBook(file: File) {
  const md = file.name.endsWith('.md')
  const parts = sections(decode(await file.arrayBuffer()), md)
  if (!parts.length) throw new Error('未发现正文')
  const toc = parts.map(({ label }, i) => ({ href: String(i), label }))
  const sectionsList = parts.map(({ source }, index) => {
    let url = ''
    const html = () =>
      `<!doctype html><html lang="zh"><head><meta charset="utf-8"></head><body>${render(source, md)}</body></html>`
    return {
      id: String(index),
      size: source.length,
      load: () => (url ||= URL.createObjectURL(new Blob([html()], { type: 'text/html' }))),
      unload: () => {
        URL.revokeObjectURL(url)
        url = ''
      },
      createDocument: () => new DOMParser().parseFromString(html(), 'text/html'),
    }
  })
  return {
    sections: sectionsList,
    toc,
    metadata: { language: 'zh' },
    splitTOCHref: (href: string) => [href],
    getTOCFragment: (doc: Document) => doc.body,
    resolveHref: (href: string) => ({ index: Number(href) }),
    isExternal: (href: string) => !/^\d+$/.test(href),
  }
}
