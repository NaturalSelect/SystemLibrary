import type { Preferences } from './engine'

export const defaults: Preferences = {
  theme: 'paper',
  font: 'serif',
  size: 20,
  spacing: 1.85,
  width: 800,
  scroll: false,
  zoom: 100,
  columns: 1,
  speed: 1,
}
export const themes = { paper: '纸张', light: '明亮', sage: '青瓷', night: '夜间' }
export function Settings({
  value,
  onChange,
  fixed,
  comic,
}: {
  value: Preferences
  onChange: (p: Preferences) => void
  fixed: boolean
  comic: boolean
}) {
  function change(p: Partial<Preferences>) {
    onChange({ ...value, ...p })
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
      <div className="segmented">
        <button className={!value.scroll ? 'selected' : ''} onClick={() => change({ scroll: false })}>
          翻页
        </button>
        <button className={value.scroll ? 'selected' : ''} onClick={() => change({ scroll: true })}>
          滚动
        </button>
      </div>
      {fixed ? (
        range('zoom', '缩放', 50, 300, 10, '%')
      ) : (
        <>
          <div className="segmented">
            {(['serif', 'sans-serif', 'monospace'] as const).map((font, i) => (
              <button
                key={font}
                style={{ fontFamily: font }}
                className={value.font === font ? 'selected' : ''}
                onClick={() => change({ font })}
              >
                {['宋体', '黑体', '等宽'][i]}
              </button>
            ))}
          </div>
          {range('size', '字号', 14, 38, 1, ' px')}
          {range('spacing', '行距', 1.25, 2.5, 0.05)}
          {range('width', '最大栏宽', 420, 1200, 20, ' px')}
          {!value.scroll && (
            <div className="segmented">
              <button className={value.columns === 1 ? 'selected' : ''} onClick={() => change({ columns: 1 })}>
                单栏
              </button>
              <button className={value.columns === 2 ? 'selected' : ''} onClick={() => change({ columns: 2 })}>
                宽屏双栏
              </button>
            </div>
          )}
        </>
      )}
      {!comic && range('speed', '朗读语速', 0.5, 2, 0.1, ' ×')}
      <button className="soft" onClick={() => onChange(defaults)}>
        恢复默认
      </button>
    </div>
  )
}
