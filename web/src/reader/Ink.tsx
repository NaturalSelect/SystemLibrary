import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import type { Mark } from '../data'

export function inkPage(locator: string) {
  return locator.split('#ink:')[0]
}
export function inkPoints(locator: string) {
  const [page, points, extra] = locator.split('#ink:')
  if (extra !== undefined) return ''
  if (!/^page:[1-9]\d{0,6}$/.test(page) || !points || points.length > 50000) return ''
  const pairs = points.split(' ')
  if (
    pairs.length < 2 ||
    pairs.length > 4000 ||
    !pairs.every((pair) => /^(\d{1,4}|10000),(\d{1,4}|10000)$/.test(pair))
  )
    return ''
  return points
}

type Pen = { active: boolean; save: (locator: string, color: string) => void }
function Canvas({ page, marks, active, save, color }: { page: string; marks: Mark[]; color: string } & Pen) {
  const points = useRef<string[]>([])
  const line = useRef<SVGPolylineElement>(null)
  function append(e: PointerEvent<SVGSVGElement>) {
    const svg = e.currentTarget
    if (!svg.hasPointerCapture(e.pointerId) || points.current.length >= 4000) return
    const point = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM()!.inverse())
    const norm = (v: number) => Math.min(10000, Math.max(0, Math.round(v)))
    points.current.push(`${norm(point.x)},${norm(point.y)}`)
    line.current!.setAttribute('points', points.current.join(' '))
  }
  function clear() {
    points.current = []
    line.current?.removeAttribute('points')
  }
  return (
    <svg
      data-ink={page}
      viewBox="0 0 10000 10000"
      preserveAspectRatio="none"
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        zIndex: 5,
        pointerEvents: active ? 'auto' : 'none',
        touchAction: 'none',
        cursor: 'crosshair',
      }}
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="3"
      onClick={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      onTouchEnd={(e) => e.stopPropagation()}
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return
        e.stopPropagation()
        e.currentTarget.setPointerCapture(e.pointerId)
        clear()
        append(e)
      }}
      onPointerMove={append}
      onPointerUp={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
        e.stopPropagation()
        append(e)
        save(`${page}#ink:${points.current.join(' ')}`, color)
        clear()
      }}
      onPointerCancel={clear}
    >
      {marks.map((m) => (
        <polyline key={m.id} vectorEffect="non-scaling-stroke" stroke={m.color} points={inkPoints(m.locator)} />
      ))}
      <polyline ref={line} vectorEffect="non-scaling-stroke" stroke={color} />
    </svg>
  )
}

export function Ink({
  host,
  marks,
  active,
  close,
  save,
}: { host: HTMLElement; marks: Mark[]; close: () => void } & Pen) {
  const [pages, setPages] = useState<HTMLElement[]>([])
  const [color, setColor] = useState('#df4038')
  const strokes = marks.filter((m) => m.style === 'ink')
  useEffect(() => {
    const update = () => {
      const next = Array.from(host.querySelectorAll<HTMLElement>('.fixed-page[data-page] > .fixed-sheet'))
      setPages((prev) => (prev.length === next.length && prev.every((p, i) => p === next[i]) ? prev : next))
    }
    const observer = new MutationObserver(update)
    observer.observe(host, { childList: true, subtree: true })
    update()
    return () => observer.disconnect()
  }, [host])
  return (
    <>
      {active && (
        <div className="selection">
          <input aria-label="画笔颜色" type="color" value={color} onChange={(e) => setColor(e.target.value)} />
          <button onClick={close}>完成手绘</button>
        </div>
      )}
      {pages.map((node) => {
        const page = `page:${node.parentElement?.dataset.page}`
        const lines = strokes.filter((m) => inkPage(m.locator) === page)
        return (
          (active || !!lines.length) &&
          createPortal(<Canvas page={page} marks={lines} color={color} active={active} save={save} />, node, page)
        )
      })}
    </>
  )
}
