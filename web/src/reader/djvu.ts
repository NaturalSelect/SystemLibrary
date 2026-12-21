import init, { WasmDocument } from 'djvu-rs'

type Zone = { t: string; x: number; y: number; w: number; h: number }

function textLayer(canvas: HTMLCanvasElement, zones: Zone[], displayWidth: number) {
  const layer = document.createElement('div')
  layer.className = 'fixed-text'
  const ctx = canvas.getContext('2d')!
  ctx.font = '100px sans-serif'
  const textDivs: HTMLSpanElement[] = []
  for (const zone of zones) {
    if (!zone.t || zone.h <= 0 || zone.w <= 0) continue
    const span = document.createElement('span')
    span.textContent = zone.t
    const scale = (zone.w * 100) / (zone.h * ctx.measureText(zone.t).width)
    Object.assign(span.style, {
      left: `${(100 * zone.x) / canvas.width}%`,
      top: `${(100 * zone.y) / canvas.height}%`,
      font: `${(zone.h * displayWidth) / canvas.width}px/1 sans-serif`,
      transform: `scaleX(${scale})`,
    })
    layer.append(span)
    textDivs.push(span)
  }
  return { layer, words: { textDivs, textContentItemsStr: textDivs.map((span) => span.textContent!) } }
}

export async function openDjvu(file: File) {
  await init()
  const doc = WasmDocument.from_bytes(new Uint8Array(await file.arrayBuffer()))
  return {
    count: doc.page_count(),
    text(number: number) {
      const page = doc.page(number - 1)
      try {
        return page.text() ?? ''
      } finally {
        page.free()
      }
    },
    render(number: number, size: (ratio: number) => number) {
      const canvas = document.createElement('canvas')
      const page = doc.page(number - 1)
      try {
        const dpi = Math.max(
          1,
          Math.min(
            200,
            page.dpi(),
            Math.floor((2400 * page.dpi()) / Math.max(page.width_at(page.dpi()), page.height_at(page.dpi()))),
          ),
        )
        const width = page.width_at(dpi),
          height = page.height_at(dpi)
        if (!width || !height || width * height > 16000000) throw new Error('DjVu 页面尺寸无效')
        const pixels = page.render(dpi)
        canvas.width = width
        canvas.height = height
        canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0)
        const zones = JSON.parse(page.text_zones_json(dpi) ?? '[]')
        const { layer, words } = textLayer(canvas, zones, size(width / height))
        return {
          canvas,
          layer,
          words,
          text: words.textDivs.length ? words.textContentItemsStr.join(' ') : (page.text() ?? ''),
        }
      } finally {
        page.free()
      }
    },
    close: () => doc.free(),
  }
}
