import { useEffect, useState } from 'react'
import { openDB } from 'idb'
import { message, type User } from '../data'
import type { Engine } from './engine'

const dictionaries = openDB('systemlibrary-dictionaries', 1, {
  upgrade(db) {
    db.createObjectStore('words')
  },
})

function Dictionary({ user, quote }: { user: User; quote: string }) {
  const [word, setWord] = useState(quote.trim())
  const [result, setResult] = useState('')
  const [status, setStatus] = useState('')
  async function lookup(value: string) {
    const found = await (await dictionaries).get('words', [user.id, value.trim().toLowerCase()])
    setResult(found || '本机词典未收录，可导入词表。')
  }
  useEffect(() => {
    if (word) void lookup(word)
  }, [])
  async function load(file: File) {
    if (file.size > 16 * 1024 * 1024) throw new Error('词表上限 16 MiB')
    const rows = (await file.text()).split(/\r?\n/).filter((line) => line.trim())
    if (!rows.length || rows.some((row) => row.indexOf('\t') < 1)) throw new Error('请检查制表符分隔的词表格式')
    const tx = (await dictionaries).transaction('words', 'readwrite')
    for (const line of rows) {
      const [key, ...parts] = line.split('\t')
      await tx.store.put(parts.join(' '), [user.id, key.trim().toLowerCase()])
    }
    await tx.done
    setStatus(`已导入 ${rows.length} 行`)
    if (word) await lookup(word)
  }
  return (
    <div className="stack">
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault()
          void lookup(word)
        }}
      >
        <input aria-label="词条" value={word} onChange={(e) => setWord(e.target.value)} required />
        <button className="soft">查词</button>
      </form>
      <div className="result">{result}</div>
      <label>
        导入本机词典
        <input
          type="file"
          accept=".tsv,.txt"
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) void load(file).catch((e) => setStatus(message(e)))
            e.target.value = ''
          }}
        />
      </label>
      <small>UTF-8 文本，每行用制表符分隔词条和释义。仅保存在此浏览器，重复词条更新释义。</small>
      {status}
    </div>
  )
}

function Scan({ engine, speak }: { engine: Engine; speak: (text: string) => void }) {
  const [text, setText] = useState('')
  const [status, setStatus] = useState('')
  const [working, setWorking] = useState(false)
  const [controller] = useState(() => new AbortController())
  useEffect(() => () => controller.abort(), [])
  async function scan() {
    const image = engine.pageImage?.()
    if (!image) {
      setStatus('页面尚未加载，请稍后重试')
      return
    }
    setWorking(true)
    setText('')
    setStatus('正在加载本机中英文识别模型…')
    try {
      const { createWorker, OEM } = await import('tesseract.js')
      if (controller.signal.aborted) return
      const worker = await createWorker(['chi_sim', 'eng'], OEM.LSTM_ONLY, {
        workerBlobURL: false,
        workerPath: '/ocr/worker.min.js',
        corePath: '/ocr/tesseract-core-lstm.wasm.js',
        langPath: '/ocr',
        cacheMethod: 'none',
        logger: ({ status, progress }) => {
          if (status === 'recognizing text') setStatus(`正在识别 ${Math.round(progress * 100)}%`)
        },
        errorHandler: () => setStatus('本地识别失败'),
      })
      const terminate = () => {
        void worker.terminate()
      }
      try {
        if (controller.signal.aborted) return
        controller.signal.addEventListener('abort', terminate)
        const { data } = await worker.recognize(image)
        setText(data.text.trim())
        setStatus(data.text.trim() ? '' : '未识别到文字')
      } finally {
        controller.signal.removeEventListener('abort', terminate)
        terminate()
      }
    } catch {
      setStatus('本地识别失败，请检查离线资源与设备内存')
    } finally {
      setWorking(false)
    }
  }
  return (
    <div className="stack">
      <button className="soft" disabled={working} onClick={scan}>
        本机识别当前页 · OCR
      </button>
      {status}
      {text && (
        <>
          <textarea aria-label="识别结果" rows={9} value={text} onChange={(e) => setText(e.target.value)} />
          {'speechSynthesis' in window && <button onClick={() => speak(text)}>朗读结果</button>}
        </>
      )}
    </div>
  )
}

export function Study({
  engine,
  user,
  quote,
  speak,
  draw,
}: {
  engine: Engine
  user: User
  quote?: string
  speak: (text: string) => void
  draw?: () => void
}) {
  const [dictionary, setDictionary] = useState(quote !== undefined)
  return (
    <div className="settings">
      <button className="soft" onClick={() => setDictionary(!dictionary)}>
        {dictionary ? '返回工具' : '本机词典'}
      </button>
      {dictionary ? (
        <Dictionary user={user} quote={quote ?? ''} />
      ) : (
        <>
          {draw && (
            <button className="soft" onClick={draw}>
              手绘批注
            </button>
          )}
          {engine.pageImage?.() && <Scan engine={engine} speak={speak} />}
          <small>导入本机词典后，选中文字即可离线查词。</small>
        </>
      )}
    </div>
  )
}
