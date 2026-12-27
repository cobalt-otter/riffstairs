// Seconds belong to the original recording. Speeds and volumes are percentages.
export const colors = ['#b8f56b', '#b09aff', '#ffac73', '#68d9ea', '#ff849d', '#ffd56e']
export const minimum = 0.12
export const limit = 12 * 60
export const demo = { kind: 'demo', name: 'Dusk Runner', size: 0, duration: 50 }
export const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n))
export const round = (t) => Math.round(t * 1000) / 1000

export function initial(source = demo) {
  const builtIn = source.kind === 'demo'
  const sections = builtIn
    ? [
        {
          name: 'Main riff',
          color: 0,
          a: 10,
          b: 20,
          note: 'Keep the offbeats light and even.',
          enabled: true,
        },
        {
          name: 'Bridge',
          color: 1,
          a: 20,
          b: 30,
          note: 'Listen for the bass change in bar three.',
          enabled: true,
        },
        {
          name: 'Lead break',
          color: 2,
          a: 30,
          b: 45,
          note: 'Aim for a clean landing on each downbeat.',
          enabled: true,
        },
      ]
    : []
  return {
    format: 'riffstairs',
    version: 1,
    source,
    sections,
    a: builtIn ? 10 : 0,
    b: builtIn ? 20 : source.duration,
    bpm: builtIn ? 96 : 100,
    meter: 4,
    offset: 0,
    snap: builtIn,
    loop: true,
    speed: 80,
    pitch: true,
    click: false,
    count: 0,
    gap: 0,
    volume: 80,
    clickVolume: 45,
    ladder: true,
    start: 70,
    step: 10,
    target: 100,
    reps: 2,
  }
}

export function time(seconds, precise = false) {
  const n = Math.max(0, Math.round(seconds * 1000))
  return (
    String(Math.floor(n / 60000)).padStart(2, '0') +
    ':' +
    String(Math.floor(n / 1000) % 60).padStart(2, '0') +
    (precise ? '.' + String(n % 1000).padStart(3, '0') : '')
  )
}
export function readTime(value) {
  const match = /^(?:(\d+):)?(\d+(?:\.\d{1,3})?)$/.exec(value.trim())
  if (!match || (match[1] && +match[2] >= 60)) throw Error('Enter seconds or mm:ss.sss.')
  return round(+(match[1] || 0) * 60 + +match[2])
}
export function snapTime(t, p) {
  const period = 60 / p.bpm
  return clamp(p.offset + Math.round((t - p.offset) / period) * period, 0, p.source.duration)
}
export function marker(side, t, p, snap = p.snap) {
  const value = snap ? snapTime(t, p) : round(t)
  return side === 'a' ? clamp(value, 0, p.b - minimum) : clamp(value, p.a + minimum, p.source.duration)
}
export function tempo(taps, speed = 100) {
  const spans = taps
    .slice(1)
    .map((t, i) => t - taps[i])
    .sort((a, b) => a - b)
  if (!spans.length) return null
  const mid = Math.floor(spans.length / 2)
  const period = (spans[mid] + spans[spans.length - 1 - mid]) / 2
  return clamp(Math.round(((60000 / period) * 100) / speed), 30, 300)
}
export function speeds(p) {
  if (!p.ladder) return [p.speed]
  const result = []
  for (let n = p.start; n < p.target; n += p.step) result.push(n)
  return [...result, p.target]
}
export function routine(p) {
  const steps = []
  p.sections.forEach((s, index) => {
    if (!s.enabled) return
    for (const speed of speeds(p)) {
      for (let rep = 1; rep <= p.reps; rep++) steps.push({ a: s.a, b: s.b, index, speed, rep })
    }
  })
  return steps
}
export function solo(p, position) {
  const a = p.loop ? p.a : 0
  const b = p.loop ? p.b : p.source.duration
  return [
    { a, b, index: -1, speed: p.speed, rep: 1, seek: position >= a && position < b ? position : a },
  ]
}
export function describeDuration(seconds) {
  const t = Math.round(seconds)
  return (
    (t >= 3600 ? Math.floor(t / 3600) + 'h ' : '') +
    (t >= 60 ? (Math.floor(t / 60) % 60) + 'm ' : '') +
    (t % 60) +
    's'
  )
}
export function move(list, from, to) {
  if (to < 0 || to >= list.length || from === to) return
  list.splice(to, 0, list.splice(from, 1)[0])
}

export function validate(input) {
  const fail = (field) => {
    throw Error('Invalid Riffstairs project (' + field + ').')
  }
  function number(value, min, max, field, integer = false) {
    if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value)))
      fail(field)
    return value
  }
  function string(value, max, field, required = true) {
    if (typeof value !== 'string' || value.length > max || (required && !value.trim())) fail(field)
    return value
  }
  function flag(value, field) {
    if (typeof value !== 'boolean') fail(field)
    return value
  }
  if (input?.format !== 'riffstairs' || input.version !== 1) fail('file type or version')
  const s = input.source
  let source
  if (s?.kind === 'demo' && s.name === demo.name && s.duration === demo.duration) source = demo
  else if (s?.kind === 'file') {
    source = {
      kind: s.kind,
      name: string(s.name, 512, 'filename'),
      size: number(s.size, 1, 100 * 1024 * 1024, 'file size', true),
      duration: number(s.duration, minimum, limit, 'duration'),
    }
    if (s.hash !== undefined) {
      if (typeof s.hash !== 'string' || !/^[0-9a-f]{64}$/.test(s.hash)) fail('audio fingerprint')
      source.hash = s.hash
    }
  } else fail('recording')
  const bounds = (obj) => {
    const a = number(obj?.a, 0, source.duration, 'loop start')
    const b = number(obj.b, 0, source.duration, 'loop end')
    if (b - a < minimum - 1e-8) fail('loop length')
    return { a, b }
  }
  if (!Array.isArray(input.sections) || input.sections.length > 64) fail('sections')
  const p = { ...initial(source), ...bounds(input) }
  p.sections = input.sections.map((section) => ({
    ...bounds(section),
    color: number(section.color, 0, colors.length - 1, 'color', true),
    name: string(section.name, 60, 'section name'),
    note: string(section.note, 500, 'notes', false),
    enabled: flag(section.enabled, 'queue selection'),
  }))
  // Older projects infer selection from bounds. An index disambiguates
  // different exercises on the same passage.
  if (input.selectedIndex !== undefined) {
    const i = number(input.selectedIndex, 0, p.sections.length - 1, 'selected section', true)
    if (p.sections[i].a !== p.a || p.sections[i].b !== p.b) fail('selected section')
    p.selectedIndex = i
  }
  for (const [key, lo, hi] of [
    ['speed', 40, 150],
    ['bpm', 30, 300],
    ['meter', 2, 7],
    ['count', 0, 8],
    ['gap', 0, 8],
    ['volume', 0, 100],
    ['clickVolume', 0, 100],
    ['start', 40, 150],
    ['step', 5, 50],
    ['target', 40, 150],
    ['reps', 1, 16],
  ])
    p[key] = number(input[key], lo, hi, key, true)
  if (p.start > p.target) fail('speed range')
  p.offset = number(input.offset, 0, source.duration, 'downbeat')
  for (const key of ['snap', 'loop', 'pitch', 'click', 'ladder']) p[key] = flag(input[key], key)
  return p
}
