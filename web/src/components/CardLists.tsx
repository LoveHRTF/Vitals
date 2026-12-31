// 设置 → 卡片：三个界面各一张列表——主界面、菜单栏面板、悬浮窗。
// 每张列表里拖一行就是改那个界面上的顺序，开关就是显示 / 不显示；三张列表互不影响。
// 主界面那张和主界面上直接拖卡片读写的是同一份顺序（config.card_order），所以两边始终一致。
import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { arrange, availableCards, listPatch, type Surface } from '../cards'
import { tr } from '../i18n'
import { useStore } from '../store'

const SURFACES: { surface: Surface; en: string; zh: string; hintEn: string; hintZh: string }[] = [
  { surface: 'main', en: 'Dashboard', zh: '主界面', hintEn: 'Dragging cards on the dashboard changes this order too.', hintZh: '在主界面上直接拖卡片，这里的顺序也跟着变。' },
  { surface: 'panel', en: 'Menu bar panel', zh: '菜单栏面板', hintEn: 'The list that opens from the menu bar icon.', hintZh: '点菜单栏图标弹出的那一列。' },
  { surface: 'gauge', en: 'Floating window', zh: '悬浮窗', hintEn: 'The small always-on-top window, opened from the button next to Settings.', hintZh: '设置按钮旁边的按钮打开的小窗，始终在最前面。' },
]

export function CardLists() {
  const snapshot = useStore((s) => s.snapshot)
  const config = useStore((s) => s.config)
  // 没拿到硬件信息之前不知道有哪些盘、有没有风扇和电池：这时排出来的顺序不完整，先不让改
  if (!snapshot || !config) return null
  return (
    <div className="card-lists">
      {SURFACES.map((s) => <CardList key={s.surface} {...s} />)}
    </div>
  )
}

type Drag = { id: string; from: number; to: number; dy: number; step: number; startY: number }

function CardList({ surface, en, zh, hintEn, hintZh }: (typeof SURFACES)[number]) {
  const snapshot = useStore((s) => s.snapshot)
  const config = useStore((s) => s.config)
  const setConfig = useStore((s) => s.setConfig)

  const available = availableCards(surface, snapshot, config)
  const labels = new Map(available.map((c) => [c.id, c.label]))
  const savedLists = arrange(surface, config, available.map((c) => c.id))
  // 刚改完、配置还没存回来的这一小会儿，列表先按改后的样子显示
  const [local, setLocal] = useState<{ all: string[]; shown: string[] } | null>(null)
  const savedKey = `${savedLists.all.join('|')}#${savedLists.shown.join('|')}`
  useEffect(() => { setLocal(null) }, [savedKey])
  const { all, shown } = local ?? savedLists
  const on = new Set(shown)

  const save = (nextAll: string[], nextShown: string[]) => {
    setLocal({ all: nextAll, shown: nextShown })
    api.setConfig(listPatch(surface, config, nextAll, nextShown)).then(setConfig).catch(() => setLocal(null))
  }
  const toggle = (id: string) => save(all, on.has(id) ? shown.filter((x) => x !== id) : all.filter((x) => on.has(x) || x === id))
  const move = (from: number, to: number) => {
    if (to === from || to < 0 || to >= all.length) return
    const next = [...all]
    next.splice(to, 0, next.splice(from, 1)[0])
    save(next, next.filter((id) => on.has(id)))
  }

  // 拖一行：这一行跟着指针走，别的行让出位置；松手才保存
  const list = useRef<HTMLUListElement>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const dragRef = useRef<Drag | null>(null)
  const update = (next: Drag | null) => { dragRef.current = next; setDrag(next) }
  const onPointerDown = (e: React.PointerEvent<HTMLLIElement>, id: string, index: number) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('.toggle')) return
    // 触屏上只有把手能拖：整行都能拖的话，手指按在列表上就没法滚动页面了
    if (e.pointerType === 'touch' && !(e.target as HTMLElement).closest('.card-row-grip')) return
    const rows = [...(list.current?.children ?? [])] as HTMLElement[]
    const step = rows.length > 1 ? rows[1].getBoundingClientRect().top - rows[0].getBoundingClientRect().top : e.currentTarget.offsetHeight
    e.currentTarget.setPointerCapture(e.pointerId)
    update({ id, from: index, to: index, dy: 0, step, startY: e.clientY })
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current
    if (!d) return
    const dy = Math.max(-d.from * d.step, Math.min((all.length - 1 - d.from) * d.step, e.clientY - d.startY))
    update({ ...d, dy, to: d.from + Math.round(dy / d.step) })
  }
  const onPointerUp = () => {
    const d = dragRef.current
    if (!d) return
    update(null)
    move(d.from, d.to)
  }
  const offset = (index: number) => {
    if (!drag) return undefined
    if (index === drag.from) return `translateY(${drag.dy}px)`
    if (drag.from < drag.to && index > drag.from && index <= drag.to) return `translateY(${-drag.step}px)`
    if (drag.to < drag.from && index >= drag.to && index < drag.from) return `translateY(${drag.step}px)`
    return undefined
  }

  return (
    <div className="card-list" data-surface={surface}>
      <div className="card-list-title">{tr(en, zh)}</div>
      <div className="hint card-list-hint">{tr(hintEn, hintZh)}</div>
      <ul ref={list} className={drag ? 'sorting' : ''}>
        {all.map((id, index) => {
          const label = labels.get(id) ?? id
          const shownHere = on.has(id)
          return (
            <li
              key={id} data-card-id={id} data-on={shownHere}
              className={`card-row${shownHere ? '' : ' off'}${drag?.id === id ? ' dragging' : ''}`}
              style={{ transform: offset(index) }}
              onPointerDown={(e) => onPointerDown(e, id, index)} onPointerMove={onPointerMove}
              onPointerUp={onPointerUp} onPointerCancel={() => update(null)}
            >
              {/* 把手也是键盘入口：聚焦后按上 / 下方向键移动这一行 */}
              <button
                className="card-row-grip" aria-label={tr(`Reorder ${label}: arrow keys move it`, `调整“${label}”的位置：按上下方向键移动`)}
                onKeyDown={(e) => {
                  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
                  e.preventDefault()
                  move(index, index + (e.key === 'ArrowUp' ? -1 : 1))
                }}
              >
                <svg width="10" height="14" viewBox="0 0 10 14" aria-hidden="true">
                  {[2, 7, 12].flatMap((y) => [2, 8].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.3" fill="currentColor" />))}
                </svg>
              </button>
              <span className="card-row-name" title={label}>{label}</span>
              <button
                className={`toggle ${shownHere ? 'on' : ''}`} aria-pressed={shownHere}
                aria-label={tr(`Show ${label}`, `显示“${label}”`)} onClick={() => toggle(id)}
              >
                <span className="knob" />
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
