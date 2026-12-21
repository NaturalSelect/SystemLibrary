import { useEffect, useState } from 'react'
import type { Preferences } from './engine'

export const defaults: Preferences = {
  theme: 'paper',
  paper: '#f6efdf',
  ink: '#453a2d',
  texture: 'none',
  font: 'serif',
  family: '',
  gap: 9,
  margin: 12,
  paragraph: 0.65,
  indent: 0,
  letter: 0,
  align: 'start',
  vertical: false,
  rtl: false,
  volumeKeys: false,
  animated: false,
  css: '',
  spread: false,
  rotation: 0,
  crop: 0,
  voice: '',
  size: 20,
  spacing: 1.85,
  width: 800,
  scroll: false,
  zoom: 100,
  pdfReflow: false,
  columns: 1,
  speed: 1,
}
export const themes = {
  paper: '纸张',
  light: '明亮',
  sage: '青瓷',
  night: '夜间',
  system: '系统',
  custom: '自定义',
}

export function useTheme(theme: Preferences['theme']) {
  const [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches)
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)')
    const change = () => setDark(media.matches)
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [])
  return theme === 'system' ? (dark ? 'night' : 'light') : theme
}

function Voices({ value, choose }: { value: string; choose: (name: string) => void }) {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([])
  useEffect(() => {
    const update = () => setVoices(speechSynthesis.getVoices())
    update()
    speechSynthesis.addEventListener('voiceschanged', update)
    return () => speechSynthesis.removeEventListener('voiceschanged', update)
  }, [])
  return (
    <label>
      朗读声音
      <select value={value} onChange={(e) => choose(e.target.value)}>
        <option value="">设备默认</option>
        {voices.map((v) => (
          <option key={v.voiceURI} value={v.voiceURI}>
            {v.name} · {v.lang}
            {v.localService ? '' : ' · 联网'}
          </option>
        ))}
      </select>
      <small>系统默认或联网声音可能将朗读的文字发送给语音服务。</small>
    </label>
  )
}
export function Settings({
  value,
  onChange,
  fixed,
  comic,
  pdf,
}: {
  value: Preferences
  onChange: (p: Preferences) => void
  fixed: boolean
  comic: boolean
  pdf: boolean
}) {
  const reflow = pdf && value.pdfReflow
  function change(p: Partial<Preferences>) {
    onChange({ ...value, ...p })
  }
  function toggle(name: 'rtl' | 'vertical' | 'animated' | 'spread' | 'volumeKeys', label: string) {
    return (
      <label>
        <input type="checkbox" checked={value[name]} onChange={(e) => change({ [name]: e.target.checked })} />{' '}
        {label}
      </label>
    )
  }
  function range(name: keyof Preferences, label: string, min: number, max: number, step = 1, suffix = '') {
    return (
      <label>
        {label}
        <span>
          {value[name]}
          {suffix}
        </span>
        <input
          aria-label={label}
          type="range"
          min={min}
          max={max}
          step={step}
          value={Number(value[name])}
          onChange={(e) => change({ [name]: Number(e.target.value) })}
        />
      </label>
    )
  }
  return (
    <div className="settings">
      {pdf && (
        <div>
          <div className="segmented" role="group" aria-label="PDF 阅读模式">
            <button
              aria-pressed={!reflow}
              className={!reflow ? 'selected' : ''}
              onClick={() => change({ pdfReflow: false })}
            >
              原版排版
            </button>
            <button
              aria-pressed={reflow}
              className={reflow ? 'selected' : ''}
              onClick={() => change({ pdfReflow: true })}
            >
              文字重排
            </button>
          </div>
          <small>
            {reflow
              ? '仅显示文字，图表和手绘请切回原版。没有文字的页面会自动显示原页。'
              : '小屏阅读可切换到文字重排，自由调整字号和行距。'}
          </small>
        </div>
      )}
      <div className="themes">
        {(Object.keys(themes) as (keyof typeof themes)[]).map((theme) => (
          <button
            key={theme}
            className={theme === value.theme ? 'selected' : ''}
            data-theme={theme}
            onClick={() => change({ theme })}
          >
            文<span>{themes[theme]}</span>
          </button>
        ))}
      </div>
      {value.theme === 'custom' && (
        <div className="row">
          {(['paper', 'ink'] as const).map((key, i) => (
            <label key={key}>
              {i ? '文字颜色' : '纸张颜色'}
              <input type="color" value={value[key]} onChange={(e) => change({ [key]: e.target.value })} />
            </label>
          ))}
        </div>
      )}
      {!fixed && (
        <div className="segmented">
          {(['none', 'lines', 'dots'] as const).map((texture, i) => (
            <button
              key={texture}
              className={value.texture === texture ? 'selected' : ''}
              onClick={() => change({ texture })}
            >
              {['纯色', '横线', '点阵'][i]}
            </button>
          ))}
        </div>
      )}
      <div className="segmented">
        <button className={!value.scroll ? 'selected' : ''} onClick={() => change({ scroll: false })}>
          翻页
        </button>
        <button className={value.scroll ? 'selected' : ''} onClick={() => change({ scroll: true })}>
          滚动
        </button>
      </div>
      {toggle('rtl', comic ? '日漫模式 · 从右向左翻页' : '从右向左翻页')}
      <div>
        {toggle('volumeKeys', '音量键翻页')}
        <small>音量减翻下一页，音量加翻上一页。部分系统或浏览器不会把音量键传给网页。</small>
      </div>
      {!value.scroll && toggle('animated', '翻页动画')}
      {fixed && !reflow ? (
        <>
          {!value.scroll && toggle('spread', '双页显示')}
          {range('zoom', '缩放', 50, 300, 10, '%')}
          {range('crop', '四边裁切', 0, 20, 1, '%')}
          <button className="soft" onClick={() => change({ rotation: (value.rotation + 90) % 360 })}>
            顺时针旋转 · {value.rotation}°
          </button>
        </>
      ) : (
        <>
          <div className="segmented">
            {(['serif', 'sans-serif', 'monospace', 'custom'] as const).map((font, i) => (
              <button
                key={font}
                style={{ fontFamily: font === 'custom' ? undefined : `${font}, "Noto Sans SC Variable"` }}
                className={value.font === font ? 'selected' : ''}
                onClick={() => change({ font })}
              >
                {['宋体', '黑体', '等宽', '自定'][i]}
              </button>
            ))}
          </div>
          {value.font === 'custom' && (
            <label>
              设备已安装的字体名称
              <input
                value={value.family}
                maxLength={100}
                onChange={(e) => change({ family: e.target.value })}
                placeholder="例如 楷体"
              />
            </label>
          )}
          {!fixed && toggle('vertical', '中文竖排')}
          {range('size', '字号', 14, 38, 1, ' px')}
          {range('spacing', '行距', 1.25, 2.5, 0.05)}
          {range('letter', '字距', 0, 0.3, 0.01, ' em')}
          {range('paragraph', '段距', 0, 2, 0.05, ' em')}
          {range('indent', '首行缩进', 0, 4, 0.5, ' 字')}
          {range('margin', '页边距', 0, 80, 2, ' px')}
          {!fixed && range('gap', '栏间距', 0, 25, 1, '%')}
          <div className="segmented">
            {(['start', 'justify'] as const).map((align, i) => (
              <button
                key={align}
                className={value.align === align ? 'selected' : ''}
                onClick={() => change({ align })}
              >
                {i ? '两端对齐' : '起始对齐'}
              </button>
            ))}
          </div>
          {range('width', '最大栏宽', 420, 1200, 20, ' px')}
          {!fixed && !value.scroll && (
            <div className="segmented">
              <button className={value.columns === 1 ? 'selected' : ''} onClick={() => change({ columns: 1 })}>
                单栏
              </button>
              <button className={value.columns === 2 ? 'selected' : ''} onClick={() => change({ columns: 2 })}>
                宽屏双栏
              </button>
            </div>
          )}
          {!fixed && (
            <label>
              书内自定义 CSS
              <textarea
                rows={4}
                maxLength={4000}
                value={value.css}
                placeholder="p { text-indent: 2em; }"
                onChange={(e) => change({ css: e.target.value })}
              />
              <small>仅应用文字、边距和颜色等排版规则，不加载外部资源。</small>
            </label>
          )}
        </>
      )}
      {'speechSynthesis' in window && (
        <>
          <Voices value={value.voice} choose={(voice) => change({ voice })} />
          {range('speed', '朗读语速', 0.5, 2, 0.1, ' ×')}
        </>
      )}
      <button className="soft" onClick={() => onChange(defaults)}>
        恢复默认
      </button>
    </div>
  )
}
