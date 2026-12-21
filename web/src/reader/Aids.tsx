import { useEffect, useState, type RefObject } from 'react'
import type { Engine, Preferences } from './engine'
import type { Notice } from '../data'

type Mode = { kind: 'page' | 'scroll' | 'rapid'; rate: number } | { kind: 'speech'; text?: string } | null

export function useReadingAids(
  engine: RefObject<Engine | null>,
  locator: string,
  prefs: Preferences,
  language: string,
  paused: boolean,
  notify: Notice,
) {
  const [mode, start] = useState<Mode>(null)
  const [word, setWord] = useState('')
  const [sleep, setSleep] = useState(0)
  const [ruler, setRuler] = useState(false)
  const [top, setTop] = useState(45)
  useEffect(() => {
    if (!sleep) return
    const timer = setTimeout(() => {
      start(null)
      setSleep(0)
      notify('睡眠定时已结束')
    }, sleep * 60000)
    return () => clearTimeout(timer)
  }, [sleep])
  useEffect(() => {
    const reader = engine.current
    if (!reader || !mode || paused) return
    if (mode.kind === 'page') {
      const id = setInterval(() => {
        if (!document.hidden) reader.turn(1)
      }, mode.rate * 1000)
      return () => clearInterval(id)
    }
    if (mode.kind === 'scroll') {
      if (!prefs.scroll) {
        start(null)
        return
      }
      const id = setInterval(() => {
        if (!document.hidden && !reader.scrollBy?.(mode.rate / 5)) start(null)
      }, 200)
      return () => clearInterval(id)
    }
    const sample = mode.kind === 'speech' ? mode.text : undefined
    const text = sample || reader.text()
    if (!text.trim()) {
      notify('本页没有可读文字，可尝试识别扫描页')
      start(null)
      return
    }
    let stopped = false
    let timer = 0
    function advance() {
      if (sample) {
        start(null)
        return
      }
      reader!.turn(1, 'page')
      timer = window.setTimeout(() => start(null), 3000)
    }
    if (mode.kind === 'rapid') {
      const words = text.match(/[\p{Script=Han}]{1,3}|[\p{Script=Latin}\d'-]+|[^\s]/gu) ?? []
      let index = 0
      const next = () => {
        if (index === words.length) {
          advance()
          return
        }
        if (!document.hidden) setWord(words[index++])
        timer = window.setTimeout(next, 60000 / mode.rate)
      }
      next()
      return () => clearTimeout(timer)
    }
    const voice = speechSynthesis.getVoices().find((v) => v.voiceURI === prefs.voice)
    const lines = text.matchAll(/[^。！？.!?\n]{1,150}[。！？.!?\n]*|[。！？.!?\n]+/gu)
    function speak() {
      if (stopped) return
      let match = lines.next().value
      while (match && !match[0].trim()) match = lines.next().value
      if (!match) {
        advance()
        return
      }
      const line = new SpeechSynthesisUtterance(match[0])
      line.rate = prefs.speed
      line.voice = voice ?? null
      line.lang = voice?.lang || language || (/\p{Script=Han}/u.test(match[0]) ? 'zh-CN' : 'en-US')
      if (!sample) reader!.highlightSpeech?.(match.index, match.index + match[0].length)
      line.onend = speak
      line.onerror = () => {
        if (!stopped) {
          start(null)
          notify('朗读失败，请检查设备语音包')
        }
      }
      speechSynthesis.speak(line)
    }
    speak()
    return () => {
      stopped = true
      clearTimeout(timer)
      reader.highlightSpeech?.(0, 0)
      speechSynthesis.cancel()
    }
  }, [
    mode,
    mode?.kind === 'scroll' || mode?.kind === 'page' ? '' : locator,
    paused,
    prefs.speed,
    prefs.voice,
    prefs.scroll,
  ])
  const overlay = (
    <>
      {ruler && (
        <div
          className="read-ruler"
          aria-label="阅读标尺"
          style={{ top: `${top}%` }}
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId))
              setTop(Math.max(12, Math.min(78, (e.clientY / innerHeight) * 100)))
          }}
        />
      )}
      {mode?.kind === 'rapid' && (
        <button className="rapid" onClick={() => start(null)}>
          {word}
          <small>点击停止速读</small>
        </button>
      )}
    </>
  )
  return { mode, start, overlay, sleep, setSleep, ruler, setRuler }
}

export function Aids({
  aids,
  scroll,
  close,
  canRead,
}: {
  aids: ReturnType<typeof useReadingAids>
  scroll: () => void
  close: () => void
  canRead: boolean
}) {
  function choose(mode: Mode) {
    aids.start(mode)
    close()
  }
  return (
    <div className="settings">
      <button className="soft" onClick={() => choose(null)}>
        停止自动阅读
      </button>
      <button
        className="soft"
        onClick={() => {
          aids.setRuler(!aids.ruler)
          close()
        }}
      >
        {aids.ruler ? '关闭' : '开启'}阅读标尺 · 拖动调整
      </button>
      <label>
        睡眠定时
        <select value={aids.sleep} onChange={(e) => aids.setSleep(Number(e.target.value))}>
          {[0, 5, 15, 30, 60, 90].map((n) => (
            <option value={n} key={n}>
              {n ? `${n} 分钟后停止` : '关闭'}
            </option>
          ))}
        </select>
      </label>
      <label>
        自动滚动 · 像素/秒
        <div className="segmented">
          {[10, 20, 40, 60].map((rate) => (
            <button
              key={rate}
              onClick={() => {
                scroll()
                choose({ kind: 'scroll', rate })
              }}
            >
              {rate}
            </button>
          ))}
        </div>
      </label>
      {canRead && (
        <label>
          速读 · 词组/分钟
          <div className="segmented">
            {[120, 200, 300, 400].map((rate) => (
              <button key={rate} onClick={() => choose({ kind: 'rapid', rate })}>
                {rate}
              </button>
            ))}
          </div>
        </label>
      )}
      <div>
        定时翻页
        {[10, 20, 30, 45, 60, 90].map((rate) => (
          <button key={rate} className="entry" onClick={() => choose({ kind: 'page', rate })}>
            每 {rate} 秒翻页
          </button>
        ))}
      </div>
    </div>
  )
}
