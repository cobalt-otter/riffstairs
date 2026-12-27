import { initial, validate } from './model.js'

const projectKey = 'riffstairs.1.project'
const logKey = 'riffstairs.1.log'
// null means no entry yet. undefined means we could not check what is there.
function read(key) {
  try {
    return localStorage.getItem(key)
  } catch {
    return undefined
  }
}
function write(key, text) {
  try {
    localStorage.setItem(key, text)
    return read(key) === text
  } catch {
    return false
  }
}
// Cooperating tabs serialize the read/compare/write sequence. File origins with
// no Web Locks still check the latest storage value immediately before writing.
const pending = new Set()
async function locked(work) {
  if (!navigator.locks?.request) return work()
  let result
  function commit() {
    if (pending.delete(commit)) result = work()
    return result
  }
  pending.add(commit)
  try {
    return await navigator.locks.request('riffstairs.1.storage', commit)
  } catch {
    pending.delete(commit)
    return false
  }
}
// Navigation may release a queued Web Lock before it runs. Flush in edit order
// with the same stale-write check. A restored page cannot apply these twice.
window.addEventListener('pagehide', () => {
  for (const commit of pending) commit()
})

let last = read(projectKey)
let conflict = false
let unreadable = false
let failed = false
export function loadProject() {
  if (last == null) return initial()
  try {
    return validate(JSON.parse(last))
  } catch {
    unreadable = true
    return initial()
  }
}
export function recovery() {
  return unreadable && !conflict ? last : null
}
export function warning() {
  if (conflict)
    return 'Another tab changed the project. Autosave paused here. Export any edits and reload.'
  if (unreadable)
    return 'Unreadable autosave preserved. Download it from Project, then reset to enable autosave.'
  if (last === undefined || failed)
    return 'Storage unavailable · export to keep edits. The previous saved project may still be on this device.'
  return ''
}
function compareProject() {
  const latest = read(projectKey)
  if (latest === undefined || last === undefined) return false
  if (latest !== last) conflict = true
  return !conflict
}
export async function persistProject(p, reset = false) {
  // Serialize a validated snapshot before yielding to another edit.
  const text = JSON.stringify(validate(p))
  const ok = await locked(() => {
    if ((!reset && unreadable) || !compareProject() || !write(projectKey, text)) return false
    last = text
    unreadable = false
    return true
  })
  failed = !ok
  return ok
}

let unsaved = []
function savedSessions() {
  const text = read(logKey)
  if (text === null) return []
  try {
    const entries = JSON.parse(text)
    if (Array.isArray(entries))
      return entries
        .filter(
          (s) => s && Number.isFinite(s.seconds) && Number.isInteger(s.loops) && Number.isFinite(s.date),
        )
        .slice(0, 60)
  } catch {
    /* keep unreadable history intact */
  }
  return null
}
export function sessions() {
  return [...unsaved, ...(savedSessions() ?? [])].slice(0, 60)
}
export async function appendSession(entry) {
  const ok = await locked(() => {
    // Never republish this tab's copy of a log another tab may have cleared.
    const current = savedSessions()
    return current !== null && write(logKey, JSON.stringify([entry, ...current].slice(0, 60)))
  })
  if (!ok) unsaved = [entry, ...unsaved].slice(0, 60)
  return ok
}
export async function clearSessions() {
  const ok = await locked(() => write(logKey, '[]'))
  if (ok) unsaved = []
  return ok
}
export function watchStorage(projectChanged, logChanged) {
  window.addEventListener('storage', (e) => {
    if (e.key === projectKey || e.key === null) {
      if (!compareProject()) projectChanged()
    }
    if (e.key === logKey || e.key === null) {
      if (!e.newValue || e.newValue === '[]') unsaved = []
      logChanged()
    }
  })
}
