import { NotionDataSource } from '@notionhq/custom-blocks/data-sources'
import { createPage } from '@notionhq/custom-blocks/pages'
import type { NotionPage, NotionPageData } from '@notionhq/custom-blocks/pages'
import { NotionCustomBlock, useQuerySubscription, useTheme } from '@notionhq/custom-blocks/react'
import { useEffect, useRef, useState } from 'react'
import type { MouseEvent, PointerEvent, ReactNode } from 'react'
import { flushSync } from 'react-dom'
import ReactDOM from 'react-dom/client'
import './index.css'

/* ---------- data helpers ---------- */

type Row = { id: string; page: NotionPage; data: NotionPageData }
const groceries = NotionDataSource.fromKey('groceries')
async function refreshRow(page: NotionPage, id: string): Promise<Row> {
  const result = await page.get()
  if (result.status === 'error') throw new Error(result.error.message)
  return { id, page, data: result.data }
}

function title(row: Row) {
  const v = row.data.getPropertyByKey('name')
  if (v?.type !== 'title') return 'Untitled'
  return v.title?.map(t => t.plainText).join('') ?? 'Untitled'
}
function isDone(row: Row) {
  const v = row.data.getPropertyByKey('done')
  return v?.type === 'checkbox' && v.checkbox === true
}
function isArchived(row: Row) {
  const v = row.data.getPropertyByKey('archived')
  return v?.type === 'checkbox' && v.checkbox === true
}
function archivedAt(row: Row) {
  const v = row.data.getPropertyByKey('archivedAt')
  return v?.type === 'date' ? (v.date?.start ?? null) : null
}
function addedAt(row: Row) {
  const v = row.data.getPropertyByKey('addedAt')
  return (v?.type === 'created_time' ? v.createdTime : null) ?? row.data.createdTime
}

function dayKey(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
function localDay(raw: string | null) {
  if (!raw) return ''
  const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T12:00:00`) : new Date(raw)
  return Number.isNaN(d.getTime()) ? '' : dayKey(d)
}
function dayLabel(key: string) {
  if (!key) return 'Earlier'
  const now = new Date()
  if (key === dayKey(now)) return 'Today'
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (key === dayKey(yesterday)) return 'Yesterday'
  const d = new Date(`${key}T12:00:00`)
  return d.getFullYear() === now.getFullYear()
    ? d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

type Entry = { id: string; name: string; done: boolean; day: string; sort: string; row?: Row }

function groupByDay(entries: Entry[]) {
  const groups = new Map<string, Entry[]>()
  for (const entry of entries) groups.set(entry.day, [...(groups.get(entry.day) ?? []), entry])
  return [...groups.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([day, rows]) => [day, rows.sort((a, b) => b.sort.localeCompare(a.sort))] as const)
}

async function pool<T>(items: T[], size: number, run: (item: T) => Promise<void>) {
  const queue = [...items]
  await Promise.all(
    Array.from({ length: Math.min(size, queue.length) }, async () => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) await run(next)
    }),
  )
}

/* ---------- icons ---------- */

function Icon({ children, size = 20 }: { children: ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  )
}
const ListIcon = () => <Icon><path d="M9 6.5h11M9 12h11M9 17.5h11" /><path d="M4 6.5h.01M4 12h.01M4 17.5h.01" strokeWidth="2.6" /></Icon>
const ClockIcon = () => <Icon><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></Icon>
const ArchiveIcon = () => <Icon><rect x="3.5" y="4.5" width="17" height="4.5" rx="1.5" /><path d="M5.5 9v8.5a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V9M10 13h4" /></Icon>
const UndoIcon = () => <Icon><path d="M8.5 5 4.5 9l4 4" /><path d="M4.5 9h9a5.5 5.5 0 0 1 0 11H10" /></Icon>
const PlusIcon = ({ size }: { size?: number }) => <Icon size={size}><path d="M12 5.5v13M5.5 12h13" /></Icon>
const ArrowUpIcon = () => <Icon size={18}><path d="M12 19V5.5M6 11l6-6 6 6" strokeWidth="2.4" /></Icon>
const CheckIcon = ({ size = 14 }: { size?: number }) => <Icon size={size}><path d="m5 12.5 4.5 4.5L19 7.5" strokeWidth="2.8" pathLength={1} /></Icon>
const SunIcon = () => <Icon><circle cx="12" cy="12" r="3.8" /><path d="M12 3v1.8M12 19.2V21M3 12h1.8M19.2 12H21M5.6 5.6l1.3 1.3M17.1 17.1l1.3 1.3M18.4 5.6l-1.3 1.3M6.9 17.1l-1.3 1.3" /></Icon>
const MoonIcon = () => <Icon><path d="M19.5 14.2A8 8 0 0 1 9.8 4.5a8 8 0 1 0 9.7 9.7Z" /></Icon>
const SearchIcon = () => <Icon size={18}><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4 4" /></Icon>

/* ---------- app ---------- */

const LIMIT = 999
const UNDO_MS = 6000
const THEME_KEY = 'groceries-theme'
type Mode = 'light' | 'dark'

function savedMode(): Mode | null {
  try {
    const value = window.localStorage.getItem(THEME_KEY)
    return value === 'light' || value === 'dark' ? value : null
  } catch { return null }
}

// Liquid highlight: bloom a soft light from the exact point that was pressed.
function bloom(e: PointerEvent<HTMLElement>) {
  const el = (e.target as HTMLElement).closest<HTMLElement>('button, label.row')
  if (!el || (el instanceof HTMLButtonElement && el.disabled)) return
  const rect = el.getBoundingClientRect()
  el.style.setProperty('--x', `${e.clientX - rect.left}px`)
  el.style.setProperty('--y', `${e.clientY - rect.top}px`)
  el.removeAttribute('data-tap')
  void el.offsetWidth
  el.setAttribute('data-tap', '')
}

function App() {
  const notionTheme = useTheme()
  const [override, setOverride] = useState<Mode | null>(savedMode)
  const theme: Mode = override ?? (notionTheme === 'dark' ? 'dark' : 'light')
  const [confirm, setConfirm] = useState<'open' | 'closing' | null>(null)
  const active = useQuerySubscription(groceries.createQuery({ filter: { key: 'archived', checkbox: { equals: false } }, sorts: [{ key: 'addedAt', direction: 'descending' }] }), { limit: LIMIT })
  const history = useQuerySubscription(groceries.createQuery({ filter: { key: 'archived', checkbox: { equals: true } }, sorts: [{ key: 'archivedAt', direction: 'descending' }] }), { limit: LIMIT })

  const liveRows = [...active.items, ...history.items].map(({ page, data }) => ({ id: page.target.pageId, page, data }))

  // Rows changed in this session, shown immediately until the live query catches up.
  const [localRows, setLocalRows] = useState<Record<string, Row>>({})
  useEffect(() => {
    const server = new Map<string, Row>(liveRows.map(row => [row.id, row]))
    setLocalRows(prev => {
      const next = { ...prev }
      let changed = false
      for (const [id, row] of Object.entries(prev)) {
        const live = server.get(id)
        if (live && title(live) === title(row) && isDone(live) === isDone(row) && isArchived(live) === isArchived(row) && archivedAt(live) === archivedAt(row)) {
          delete next[id]
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [active.items, history.items, localRows])

  const [tab, setTab] = useState<'list' | 'history'>('list')
  const [text, setText] = useState('')
  const [search, setSearch] = useState('')
  const [adding, setAdding] = useState<{ id: string; name: string; at: string }[]>([])
  const [doneOverride, setDoneOverride] = useState<Record<string, boolean>>({})
  const [leaving, setLeaving] = useState<string[]>([])
  const [working, setWorking] = useState(false)
  const [undo, setUndo] = useState<Row[] | null>(null)
  const [readded, setReadded] = useState<Record<string, 'busy' | 'done'>>({})
  const [error, setError] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const tempId = useRef(0)
  // Saves still on their way to Notion; archiving waits for them so nothing is missed.
  const inflight = useRef(new Set<Promise<unknown>>())
  const track = <T,>(promise: Promise<T>) => {
    inflight.current.add(promise)
    void promise.finally(() => inflight.current.delete(promise))
    return promise
  }
  const undoTimer = useRef<number | undefined>(undefined)
  const errorTimer = useRef<number | undefined>(undefined)

  const fail = (message: string, cause?: unknown) => {
    if (cause) console.error(message, cause)
    setError(message)
    window.clearTimeout(errorTimer.current)
    errorTimer.current = window.setTimeout(() => setError(''), 5000)
  }
  useEffect(() => () => { window.clearTimeout(undoTimer.current); window.clearTimeout(errorTimer.current) }, [])

  const merged = new Map<string, Row>(liveRows.map(row => [row.id, row]))
  Object.values(localRows).forEach(row => merged.set(row.id, row))
  const activeRows = [...merged.values()].filter(row => !isArchived(row))
  const archivedRows = [...merged.values()].filter(isArchived)
  const activeRowsRef = useRef(activeRows)
  activeRowsRef.current = activeRows

  const createItem = async (name: string, pendingId?: string) => {
    const settle = () => { if (pendingId) setAdding(list => list.filter(x => x.id !== pendingId)) }
    try {
      const result = await createPage({
        parent: groceries,
        properties: {
          name: { type: 'title', title: [{ plainText: name }] },
          done: { type: 'checkbox', checkbox: false },
          archived: { type: 'checkbox', checkbox: false },
        },
      })
      if (result.status === 'error') throw new Error(result.error.message)
      const row = await refreshRow(result.page, result.page.target.pageId)
      setLocalRows(prev => ({ ...prev, [row.id]: row }))
      settle()
      return true
    } catch (e) {
      settle()
      fail(`Couldn’t add ${name}`, e)
      return false
    }
  }

  const add = () => {
    const name = text.trim()
    if (!name) return
    const id = `adding-${++tempId.current}`
    setText('')
    setError('')
    setAdding(list => [...list, { id, name, at: new Date().toISOString() }])
    void track(createItem(name, id)).then(ok => { if (!ok) setText(current => current || name) })
    inputRef.current?.focus()
  }

  const toggle = async (row: Row, current: boolean) => {
    if (row.id in doneOverride || working) return
    setDoneOverride(o => ({ ...o, [row.id]: !current }))
    try {
      const r = await row.page.updateByKey({ properties: { done: { type: 'checkbox', checkbox: !current } } })
      if (r.status === 'error') throw new Error(r.error.message)
      const updated = await refreshRow(row.page, row.id)
      setLocalRows(prev => ({ ...prev, [updated.id]: updated }))
    } catch (e) {
      fail('Couldn’t update item', e)
    } finally {
      setDoneOverride(o => { const next = { ...o }; delete next[row.id]; return next })
    }
  }

  const toggleTheme = (e: MouseEvent<HTMLButtonElement>) => {
    const next: Mode = theme === 'dark' ? 'light' : 'dark'
    try { window.localStorage.setItem(THEME_KEY, next) } catch { /* choice lasts for this session only */ }
    const doc = document as Document & { startViewTransition?: (update: () => void) => { ready: Promise<void> } }
    if (!doc.startViewTransition || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return setOverride(next)
    // Reveal the new theme as a circle growing out of the button.
    const rect = e.currentTarget.getBoundingClientRect()
    const x = rect.left + rect.width / 2
    const y = rect.top + rect.height / 2
    const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y))
    const transition = doc.startViewTransition(() => flushSync(() => setOverride(next)))
    transition.ready
      .then(() => document.documentElement.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        { duration: 560, easing: 'cubic-bezier(.4,0,.2,1)', pseudoElement: '::view-transition-new(root)' },
      ))
      .catch(() => {})
  }

  const closeConfirm = () => {
    setConfirm(state => (state === 'open' ? 'closing' : state))
    window.setTimeout(() => setConfirm(state => (state === 'closing' ? null : state)), 170)
  }
  useEffect(() => {
    if (confirm !== 'open') return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeConfirm() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [confirm])

  const archiveCount = activeRows.length + adding.length
  const canArchive = archiveCount > 0 && !working && !active.hasMore
  const archiveAll = async () => {
    if (!canArchive) return
    closeConfirm()
    setWorking(true); setError('')
    await Promise.allSettled([...inflight.current])
    await new Promise(resolve => window.setTimeout(resolve, 0))
    const targets = activeRowsRef.current
    setLeaving(targets.map(r => r.id))
    const stamp = new Date().toISOString()
    const moved: Row[] = []
    let failed = 0
    await pool(targets, 4, async row => {
      try {
        const r = await row.page.updateByKey({ properties: { archived: { type: 'checkbox', checkbox: true }, archivedAt: { type: 'date', date: { start: stamp } } } })
        if (r.status === 'error') failed++
        else moved.push(await refreshRow(row.page, row.id))
      } catch { failed++ }
    })
    setLocalRows(prev => { const next = { ...prev }; for (const page of moved) next[page.id] = page; return next })
    setLeaving([]); setWorking(false)
    if (failed) fail(`Couldn’t archive ${failed} item${failed === 1 ? '' : 's'}`)
    if (moved.length) {
      setUndo(moved)
      window.clearTimeout(undoTimer.current)
      undoTimer.current = window.setTimeout(() => setUndo(null), UNDO_MS)
    }
  }

  const undoArchive = async () => {
    if (!undo || working) return
    const pages = undo
    window.clearTimeout(undoTimer.current)
    setUndo(null); setWorking(true); setError('')
    const restored: Row[] = []
    let failed = 0
    await pool(pages, 4, async page => {
      try {
        const r = await page.page.updateByKey({ properties: { archived: { type: 'checkbox', checkbox: false }, archivedAt: { type: 'date', date: null } } })
        if (r.status === 'error') failed++
        else restored.push(await refreshRow(page.page, page.id))
      } catch { failed++ }
    })
    setLocalRows(prev => { const next = { ...prev }; for (const page of restored) next[page.id] = page; return next })
    setWorking(false)
    if (failed) fail(`Couldn’t restore ${failed} item${failed === 1 ? '' : 's'}`)
  }

  const addAgain = async (row: Row) => {
    if (readded[row.id]) return
    setReadded(s => ({ ...s, [row.id]: 'busy' }))
    const ok = await createItem(title(row))
    const clear = () => setReadded(s => { const next = { ...s }; delete next[row.id]; return next })
    if (!ok) return clear()
    setReadded(s => ({ ...s, [row.id]: 'done' }))
    window.setTimeout(clear, 1400)
  }

  const listEntries: Entry[] = [
    ...activeRows.map(row => {
      const at = addedAt(row)
      return { id: row.id, name: title(row), done: doneOverride[row.id] ?? isDone(row), day: localDay(at), sort: at ?? '', row }
    }),
    ...adding.map(item => ({ id: item.id, name: item.name, done: false, day: localDay(item.at), sort: item.at })),
  ]
  const query = search.trim().toLowerCase()
  const historyEntries: Entry[] = archivedRows
    .filter(row => title(row).toLowerCase().includes(query))
    .map(row => {
      const at = archivedAt(row)
      return { id: row.id, name: title(row), done: isDone(row), day: localDay(at), sort: at ?? '', row }
    })
  const loadError = (active.status === 'error' ? active.error.message : '') || (history.status === 'error' ? history.error.message : '')
  const message = error || (loadError ? 'Couldn’t load groceries' : '')

  return (
    <main className="app" data-mode={theme} onPointerDown={bloom}>
      <div className="shell">
        <header className="bar">
          <h1>Groceries</h1>
          <div className="actions">
            {tab === 'list' && undo && (
              <button className="icon-btn glass undo" onClick={() => void undoArchive()} aria-label="Undo archive" title="Undo">
                <svg className="ring" viewBox="0 0 44 44" aria-hidden="true"><circle cx="22" cy="22" r="20.5" pathLength="100" /></svg>
                <UndoIcon />
              </button>
            )}
            {tab === 'list' && !undo && archiveCount > 0 && (
              <button className="icon-btn glass" onClick={() => (confirm === 'open' ? closeConfirm() : setConfirm('open'))} disabled={!canArchive} aria-label="Archive all" title="Archive all" aria-haspopup="dialog" aria-expanded={confirm === 'open'}>
                <ArchiveIcon />
              </button>
            )}
            <button className="icon-btn glass" onClick={toggleTheme} aria-label={theme === 'dark' ? 'Light mode' : 'Dark mode'} title={theme === 'dark' ? 'Light mode' : 'Dark mode'}>
              <span className="swap" key={theme}>{theme === 'dark' ? <SunIcon /> : <MoonIcon />}</span>
            </button>
            <nav className="seg glass" aria-label="Views" data-tab={tab}>
              <span className="thumb" aria-hidden="true" />
              <button aria-label="List" title="List" aria-current={tab === 'list' ? 'page' : undefined} onClick={() => { setConfirm(null); setTab('list') }}><ListIcon /></button>
              <button aria-label="History" title="History" aria-current={tab === 'history' ? 'page' : undefined} onClick={() => { setConfirm(null); setTab('history') }}><ClockIcon /></button>
            </nav>
          </div>
          {confirm && tab === 'list' && (
            <>
              <div className="scrim" data-state={confirm} onClick={closeConfirm} aria-hidden="true" />
              <div className="sheet glass" data-state={confirm} role="dialog" aria-label="Archive all">
                <p>Archive {archiveCount} {archiveCount === 1 ? 'item' : 'items'}?</p>
                <div className="sheet-actions">
                  <button className="pill" onClick={closeConfirm}>Cancel</button>
                  <button className="pill primary" autoFocus onClick={() => void archiveAll()}>Archive</button>
                </div>
              </div>
            </>
          )}
        </header>

        {tab === 'list' ? (
          <div className="field glass">
            <PlusIcon />
            <label className="sr-only" htmlFor="new-item">Add item</label>
            <input
              id="new-item" ref={inputRef} placeholder="Add item" value={text} maxLength={2000}
              autoComplete="off" enterKeyHint="done"
              onChange={e => setText(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); add() } }}
            />
            <button className="send" data-on={!!text.trim()} disabled={!text.trim()} onPointerDown={e => e.preventDefault()} onClick={add} aria-label="Add item"><ArrowUpIcon /></button>
          </div>
        ) : (
          <div className="field glass">
            <SearchIcon />
            <label className="sr-only" htmlFor="search">Search history</label>
            <input id="search" type="search" placeholder="Search" value={search} autoComplete="off" enterKeyHint="search" onChange={e => setSearch(e.target.value)} />
          </div>
        )}

        {message && <div role="status" className="alert glass"><i aria-hidden="true" />{message}</div>}

        {tab === 'list' ? (
          <section aria-label="List" className="groups">
            {active.status === 'loading' && !listEntries.length ? <Skeleton /> : listEntries.length === 0 ? <p className="empty">No items</p> : groupByDay(listEntries).map(([day, rows]) => (
              <section className="group" key={day || 'earlier'}>
                <h2>{dayLabel(day)}</h2>
                <ul className="card glass">
                  {rows.map(entry => {
                    const row = entry.row
                    return (
                      <li key={entry.id} className={!row ? 'pending' : leaving.includes(entry.id) ? 'leaving' : undefined}>
                        <label className="row">
                          <input type="checkbox" checked={entry.done} disabled={!row || working} onChange={() => { if (row) void track(toggle(row, entry.done)) }} />
                          <span className="check" aria-hidden="true"><CheckIcon /></span>
                          <span className={entry.done ? 'name done' : 'name'}><span>{entry.name}</span></span>
                        </label>
                      </li>
                    )
                  })}
                </ul>
              </section>
            ))}
            {active.hasMore && <p className="note">Showing first {LIMIT}</p>}
          </section>
        ) : (
          <section aria-label="History" className="groups">
            {history.status === 'loading' && !historyEntries.length ? <Skeleton /> : historyEntries.length === 0 ? <p className="empty">{query ? 'No results' : 'No history'}</p> : groupByDay(historyEntries).map(([day, rows]) => (
              <section className="group" key={day || 'earlier'}>
                <h2>{dayLabel(day)}</h2>
                <ul className="card glass plain">
                  {rows.map(entry => {
                    const row = entry.row
                    const state = readded[entry.id]
                    return (
                      <li key={entry.id}>
                        <div className="row">
                          <span className="name">{entry.name}</span>
                          <button className="mini" data-state={state} disabled={state === 'busy'} onClick={() => { if (row) void addAgain(row) }} aria-label={state === 'done' ? `${entry.name} added` : `Add ${entry.name} again`} title="Add again">
                            {state === 'done' ? <CheckIcon size={16} /> : <PlusIcon size={18} />}
                          </button>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </section>
            ))}
            {history.hasMore && <p className="note">Showing latest {LIMIT}</p>}
          </section>
        )}
      </div>
    </main>
  )
}

function Skeleton() {
  return (
    <ul className="card glass skeleton" aria-label="Loading" aria-busy="true">
      {[62, 44, 54].map(width => <li key={width}><span style={{ width: `${width}%` }} /></li>)}
    </ul>
  )
}

const root = document.getElementById('root')
if (!root) throw new Error('Missing root')
ReactDOM.createRoot(root).render(<NotionCustomBlock><App /></NotionCustomBlock>)
