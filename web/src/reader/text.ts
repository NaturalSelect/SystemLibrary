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

const chapter =
  /^((?:第[零〇一二三四五六七八九十百千万两\d]+[章节回卷部篇集]|序章|引子|前言|尾声|后记|chapter\s+[\divxlc]+).{0,70})$/i

function sections(text: string, markdown: boolean) {
  const heading = markdown ? /^#{1,4}\s+(.+)$/ : chapter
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

// NOTE: Split only at whole blocks so embedded images remain intact.
function htmlSections(text: string) {
  const body = DOMPurify.sanitize(text, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: [
      'article',
      'section',
      'div',
      'p',
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
      'br',
      'hr',
      'strong',
      'b',
      'em',
      'i',
      'u',
      's',
      'del',
      'sub',
      'sup',
      'small',
      'mark',
      'span',
      'blockquote',
      'pre',
      'code',
      'ol',
      'ul',
      'li',
      'dl',
      'dt',
      'dd',
      'ruby',
      'rt',
      'rp',
      'table',
      'thead',
      'tbody',
      'tfoot',
      'tr',
      'th',
      'td',
      'caption',
      'figure',
      'figcaption',
      'img',
    ],
    ALLOWED_ATTR: ['src', 'alt'],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  })
  if (!body) throw new Error('未发现正文')
  for (const img of body.querySelectorAll('img')) {
    if (!/^data:image\/(?:jpeg|png|webp);base64,/i.test(img.getAttribute('src') || '')) img.remove()
  }
  const list: { label: string; source: string }[] = []
  const block = document.createElement('template')
  const headings = 'h1,h2,h3,h4,h5,h6'
  let label = '正文'
  let length = 0
  function flush() {
    if (length) list.push({ label, source: block.innerHTML })
    block.content.replaceChildren()
    length = 0
  }
  function collect(parent: ParentNode) {
    for (const node of Array.from(parent.childNodes)) {
      if (
        node instanceof Element &&
        node.matches('article,section,div') &&
        node.querySelector(`${headings},article,section,div,p,table,pre,blockquote,figure,ul,ol`)
      ) {
        collect(node)
        continue
      }
      const text = node.textContent?.trim() || ''
      const heading =
        node instanceof Element &&
        (node.matches(headings) || (node.matches('p,div') && chapter.test(text))) &&
        text
      if ((heading && list.length < 4096) || length > 24000) {
        flush()
        label = heading ? heading.slice(0, 160) : `第 ${list.length + 1} 节`
      }
      length += text.length
      if (node instanceof Element) length += (node.matches('img') ? 1 : node.querySelectorAll('img').length) * 1000
      block.content.append(node)
    }
  }
  collect(body)
  flush()
  return list
}

export async function textBook(file: File) {
  const md = file.name.endsWith('.md')
  const htmlFile = file.name.endsWith('.html')
  const text = decode(await file.arrayBuffer())
  const parts = htmlFile ? htmlSections(text) : sections(text, md)
  if (!parts.length) throw new Error('未发现正文')
  const toc = parts.map(({ label }, i) => ({ href: String(i), label }))
  const sectionsList = parts.map(({ source }, index) => {
    let url = ''
    const html = () =>
      `<!doctype html><html lang="zh"><head><meta charset="utf-8"></head><body>${htmlFile ? source : render(source, md)}</body></html>`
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
