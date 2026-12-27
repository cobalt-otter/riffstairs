import {
  colors,
  initial,
  validate,
  clamp,
  time,
  readTime,
  round,
  minimum,
  tempo,
  marker,
  move,
  routine,
  solo,
  speeds,
  describeDuration,
} from './model.js'
import { frames, wavLimit } from './audio.js'
import { Player } from './player.js'
import { Waveform } from './waveform.js'
import { synthesize } from './demo.js'
import { checkRecording, decode, readProject, saveFile } from './io.js'
import {
  loadProject,
  recovery,
  warning,
  persistProject,
  sessions,
  appendSession,
  clearSessions,
  watchStorage,
} from './persistence.js'
import {
  $,
  icon,
  button,
  entry,
  escape as esc,
  hydrate,
  toast,
  dialog,
  dismiss,
  report,
  num,
  keys,
} from './ui.js'

const offline = '<!doctype html>' + document.documentElement.outerHTML
hydrate()
let p = initial(),
  recording = null,
  cursor = 0,
  undo = [],
  redo = []
let step = null,
  lastPass = -1,
  job = null,
  fileMode = 'open'
const snapshot = () => structuredClone(p)
function same(x, y) {
  if (x === y) return true
  if (!x || !y || typeof x !== 'object' || typeof y !== 'object') return false
  const keys = Object.keys(x)
  return keys.length === Object.keys(y).length && keys.every((k) => same(x[k], y[k]))
}
// A routine previews a step without touching the manual loop. Capture this view
// before stopping playback because finish() restores the manual controls.
function view() {
  if (!step) return p
  return { ...p, a: step.a, b: step.b, loop: true, speed: step.speed, selectedIndex: step.index }
}
function takeLoop({ a, b, loop, speed, selectedIndex }) {
  Object.assign(p, { a, b, loop, speed, selectedIndex })
}
function active(project = view()) {
  const matches = (s) => s && s.a === project.a && s.b === project.b
  return matches(project.sections[project.selectedIndex])
    ? project.selectedIndex
    : project.sections.findIndex(matches)
}
function keepSelected(section) {
  const index = p.sections.indexOf(section)
  if (index < 0) delete p.selectedIndex
  else p.selectedIndex = index
}
const selected = () => p.sections.filter((s) => s.enabled)
const pressed = (id, value) => $(id).setAttribute('aria-pressed', value)
const bind = (id, fn) => ($(id).onclick = fn)
const duration = (steps) => frames(steps, p, recording?.rate || 44100) / (recording?.rate || 44100)
const sourceTitle = () => p.source.name.replace(/\.[a-z0-9]{1,6}$/i, '') || p.source.name

function storageNotice() {
  $('storageNotice').textContent = warning()
  $('storageNotice').hidden = !warning()
}
function persist() {
  $('print').replaceChildren()
  return persistProject(p).then(storageNotice)
}
function change(previous) {
  if (p.selectedIndex === undefined || active(p) !== p.selectedIndex) delete p.selectedIndex
  if (same(previous, p)) return
  // A failed edit must never replace the last good project or enter undo history.
  try {
    validate(p)
  } catch (error) {
    p = previous
    cursor = p.a
    report(error)
    return
  }
  undo.push(previous)
  if (undo.length > 80) undo.shift()
  redo = []
  persist()
}
function edit(update, { restart = false, keep = false, rewind = false } = {}) {
  const previous = snapshot()
  const resume = restart && player.live && !player.live.paused && !player.live.routine
  if (!keep) player.stop()
  update()
  if (rewind || (!keep && p.loop && (cursor < p.a || cursor >= p.b))) cursor = p.a
  change(previous)
  render()
  if (resume && !keep) play()
}
function restore(from, to) {
  if (!from.length) return
  player.stop()
  to.push(snapshot())
  p = from.pop()
  cursor = p.a
  persist()
  render()
}
function install(project, audio) {
  const next = validate(project)
  player.stop()
  $('print').replaceChildren()
  $('json').value = ''
  $('file').value = ''
  undo = []
  redo = []
  recording = audio
  taps = []
  p = next
  cursor = p.a
  player.load(recording)
  wave.load(recording)
  storageNotice()
  render()
}
function position(t, follow = false) {
  cursor = clamp(t, 0, p.source.duration)
  $('position').textContent = time(cursor, true)
  wave.show(cursor, follow)
  if (!player.live) $('stop').disabled = cursor === (p.loop ? p.a : 0)
}
function seek(t, resume = player.live && !player.live.paused, range = view()) {
  player.stop()
  const value = clamp(t, 0, p.source.duration)
  const outside = range.loop && (value < range.a || value >= range.b)
  if (range !== p || outside)
    edit(() => {
      takeLoop(range)
      if (outside) p.loop = false
    })
  if (outside) toast('Outside selection · loop off')
  position(value, true)
  if (resume) play()
}
function restartLoop() {
  const range = view()
  seek(range.loop ? range.a : 0)
}
function setMarker(side, value, range = view()) {
  edit(
    () => {
      takeLoop(range)
      p[side] = value
      p.loop = true
    },
    { rewind: true, restart: true },
  )
}
function fromCursor(side) {
  const range = view()
  if (side === 'a' ? cursor > range.b - minimum : cursor < range.a + minimum) {
    return toast('Loop A must be at least 120 ms before B.')
  }
  setMarker(side, marker(side, cursor, range))
}
function choose(index, resume = player.live && !player.live.paused) {
  const section = p.sections[index]
  if (!section) return
  player.stop()
  edit(
    () => {
      p.selectedIndex = index
      p.a = section.a
      p.b = section.b
      p.loop = true
    },
    { rewind: true },
  )
  if (resume) play()
}
const wave = new Waveform({
  begin() {
    const resume = player.live && !player.live.paused
    player.stop()
    return resume
  },
  seek,
  choose,
  set: setMarker,
  scrub: (t) => position(t),
  preview(range, side, value) {
    const next = { ...range, [side]: value, loop: true }
    wave.draw(next)
    bounds(next)
    position(value)
  },
  end({ side, range, resume, value }) {
    if (side === 'seek') return seek(cursor, resume, range)
    if (value !== undefined) setMarker(side, value, range)
    else if (range !== p) edit(() => takeLoop(range))
    if (resume) play()
  },
})

function feedback(text) {
  if ($('feedback').textContent !== text) $('feedback').textContent = text
}
function paintTransport() {
  const state = player.live
  const playing = state && !state.paused
  const running = state?.routine
  $('play').innerHTML = icon(playing ? 'Pause' : 'Play')
  $('play').setAttribute('aria-label', playing ? 'Pause' : state ? 'Resume' : 'Play')
  $('play').disabled = !recording
  $('stop').disabled = !state && cursor === (p.loop ? p.a : 0)
  $('run').disabled = !recording || !selected().length
  $('run').innerHTML = running ? icon('Square') + 'End routine' : icon('Play') + 'Start routine'
  $('run').classList.toggle('running', !!running)
  $('next').disabled = !p.sections.length
  $('speed').disabled = !!running
  for (const key of ['slower', 'faster', 'resetSpeed']) $(key).disabled = !!running
  if (state?.paused) feedback('Paused · ' + state.loops + ' passes complete')
  else if (!state) feedback('Loop length  ' + (p.b - p.a).toFixed(2) + 's')
}
function highlight(index, speed) {
  Array.from($('rows').children).forEach((row, i) => row.classList.toggle('active', i === index))
  $('stairs')
    .querySelectorAll('span')
    .forEach((bar) => bar.classList.toggle('current', +bar.dataset.speed === speed))
}
function showStep(next) {
  step = next
  wave.draw(view())
  highlight(step.index, step.speed)
  const list = $('rows'),
    row = list.children[step.index]
  if (row) {
    const box = row.getBoundingClientRect(),
      area = list.getBoundingClientRect()
    if (box.top < area.top || box.bottom > area.bottom) list.scrollTop += box.top - area.top
  }
  pressed('loop', true)
  bounds(step)
  speedValue(step.speed)
}
const player = new Player({
  state: paintTransport,
  frame(i) {
    position(i.cursor, true)
    const { step } = i
    const run = step.index !== -1
    if (i.pass !== lastPass) {
      lastPass = i.pass
      if (run) showStep(step)
    }
    const label = run
      ? p.sections[step.index].name + ' · ' + step.speed + '% · Rep ' + step.rep + '/' + p.reps
      : 'Pass ' + (i.pass + 1)
    feedback(
      i.phase === 'Playing'
        ? label + '  ·  ' + round((p.bpm * step.speed) / 100) + ' BPM'
        : i.phase + '  ·  ' + i.remaining + '  /  ' + (i.phase === 'Rest' ? p.gap : p.count),
    )
  },
  finish(s, complete) {
    step = null
    lastPass = -1
    if (s.seconds >= 0.5 || s.loops) {
      appendSession({
        date: Date.now(),
        seconds: s.seconds,
        loops: s.loops,
        routine: s.routine,
        complete,
      }).then((ok) => {
        if (!ok) toast('This session is in memory only.')
        refreshLog()
      })
    }
    if (complete) cursor = p.loop ? p.a : 0
    if (s.routine) {
      pressed('loop', p.loop)
      wave.draw(p)
      bounds()
      speedValue(p.speed)
      highlight(active(), speeds(p)[0])
    }
    position(cursor, true)
    paintTransport()
    if (complete) {
      const label =
        (s.routine ? 'Routine' : 'Playback') +
        ' complete · ' +
        s.loops +
        ' passes · ' +
        describeDuration(s.seconds)
      feedback(label)
      toast(label)
    }
  },
  late: () => toast('Playback was interrupted. Keep this tab visible to avoid gaps.'),
  error: (msg) => {
    dismiss()
    toast(msg)
  },
  progress: (value) => {
    $('progress').value = value
    $('percent').textContent = value + '%'
  },
  download: (buffer) => {
    saveFile(buffer, 'riffstairs-' + job + '.wav', 'audio/wav')
    dismiss()
    toast('Rehearsal WAV rendered')
  },
})
function play() {
  if (!recording) return pick('relink')
  if (player.live) return player.pause()
  player.start(p, solo(p, cursor), p.loop)
}
function stop() {
  player.stop()
  position(p.loop ? p.a : 0, true)
  paintTransport()
}
function run() {
  if (player.live?.routine) return stop()
  if (!recording) return pick('relink')
  const steps = routine(p)
  if (!steps.length) return toast('Include at least one section in the queue.')
  player.start(p, steps, false)
  if (player.live?.routine) showStep(steps[0])
}

function speedValue(speed) {
  $('speed').value = speed
  $('resetSpeed').textContent = speed + '%'
  $('resetSpeed').setAttribute('aria-label', speed + '% · Reset to full speed')
  $('speed').style.setProperty('--fill', ((speed - 40) / 110) * 100 + '%')
  $('speed').setAttribute('aria-valuetext', speed + ' percent')
}
function bounds(range = p) {
  $('a').value = time(range.a, true)
  $('b').value = time(range.b, true)
  if (!player.live) feedback('Loop length  ' + (range.b - range.a).toFixed(2) + 's')
}
function render() {
  const demo = p.source.kind === 'demo'
  $('trackName').textContent = sourceTitle()
  $('trackName').title = p.source.name
  $('demoTag').hidden = !demo
  $('art').hidden = !demo
  $('details').textContent =
    (demo ? 'Riffstairs Trio  ·  ' : '') +
    time(p.source.duration) +
    '  ·  ' +
    (recording ? (recording.channels.length === 1 ? 'Mono' : 'Stereo') : 'Audio missing') +
    '  ·  ' +
    p.meter +
    '/4'
  $('missing').hidden = !!recording
  $('missing').querySelector('span').textContent = 'Relink “' + p.source.name + '” to hear this project.'
  $('undo').disabled = !undo.length
  $('redo').disabled = !redo.length
  for (const key of ['bpm', 'start', 'step', 'target', 'reps']) $(key).value = p[key]
  for (const key of ['start', 'step', 'target']) $(key).disabled = !p.ladder
  for (const key of ['loop', 'pitch', 'snap', 'click']) pressed(key, p[key])
  $('pitch').innerHTML = icon(p.pitch ? 'Lock' : 'LockOpen')
  $('pitch').title = p.pitch
    ? 'Pitch preserved · click for varispeed'
    : 'Varispeed · click to preserve pitch'
  $('mixer').innerHTML = icon(p.volume ? 'Volume2' : 'VolumeX')
  $('countIn').querySelector('span').textContent =
    'Count-in ' +
    (p.count ? p.count + ' beat' + (p.count === 1 ? '' : 's') : 'off') +
    (p.gap ? ' · ' + p.gap + ' rest' : '')
  $('ladder').setAttribute('aria-checked', p.ladder)
  $('duration').textContent = time(p.source.duration)
  bounds()
  speedValue(p.speed)
  paintTransport()
  wave.draw(p)
  position(cursor, true)
  renderRows()
  renderSteps()
  if (step) showStep(step)
}
function renderRows() {
  $('quantity').textContent = selected().length
  $('add').disabled = p.sections.length >= 64
  $('rows').innerHTML =
    p.sections
      .map(
        (section, i) =>
          '<div class="section-row' +
          (i === active() ? ' active' : '') +
          (section.enabled ? '' : ' muted') +
          '" style="--color:' +
          colors[section.color] +
          '" data-i="' +
          i +
          '">' +
          '<span class="grip" tabindex="0" role="button" aria-label="Reorder ' +
          esc(section.name) +
          ' with up or down arrows" title="Drag or use ↑ / ↓">' +
          icon('GripVertical') +
          '</span>' +
          '<button data-action="enable" class="check" aria-pressed="' +
          section.enabled +
          '" aria-label="Include ' +
          esc(section.name) +
          '">' +
          icon('Check') +
          '</button>' +
          '<button data-action="select" class="section-label"><strong>' +
          esc(section.name) +
          '</strong><small>' +
          esc(section.note || 'No notes') +
          '</small></button>' +
          '<button class="times" data-action="select" aria-label="Select section ' +
          (i + 1) +
          ' · ' +
          time(section.a) +
          ' – ' +
          time(section.b) +
          '">' +
          time(section.a) +
          ' <span>–</span> ' +
          time(section.b) +
          '</button>' +
          button('edit', 'Pencil', 'Edit ' + esc(section.name)) +
          button('delete', 'Trash2', 'Delete ' + esc(section.name)) +
          '</div>',
      )
      .join('') ||
    '<div class="empty">' +
      icon('ListMusic') +
      '<div><strong>Save a passage to get started</strong><br>Set A and B, then choose Add loop.</div></div>'
}
function renderSteps() {
  const levels = speeds(p),
    steps = routine(p)
  $('stairs').classList.toggle('dense', levels.length > 7)
  $('stairs').innerHTML = levels
    .map(
      (n, i) =>
        '<span data-speed="' +
        n +
        '" class="' +
        (i === 0 ? 'current' : '') +
        '" style="--h:' +
        (levels.length > 1 ? 30 + (i / (levels.length - 1)) * 28 : 40) +
        'px" title="' +
        n +
        '%"><b>' +
        n +
        '%</b></span>',
    )
    .join('')
  $('estimate').innerHTML =
    icon('Clock3') +
    '<span>' +
    describeDuration(duration(steps)) +
    '</span> · ' +
    steps.length +
    ' passes'
}

function setSpeed(n) {
  if (player.live?.routine) return
  edit(() => (p.speed = clamp(n, 40, 150)), { restart: true })
}
function toggle(key) {
  const range = view()
  edit(
    () => {
      if (key === 'loop') takeLoop(range)
      p[key] = !p[key]
    },
    { restart: true },
  )
}
let taps = [],
  tapSpeed
function tap() {
  const now = performance.now()
  const speed = player.live && !player.live.paused ? view().speed : 100
  if (speed !== tapSpeed || now - taps.at(-1) > (2150 * 100) / speed) taps = []
  tapSpeed = speed
  taps = [...taps.slice(-7), now]
  const n = tempo(taps, speed)
  if (!n) return toast('Keep tapping to set the tempo')
  if (n !== p.bpm) {
    edit(() => (p.bpm = n), { keep: true })
    player.tempo(n)
  }
  toast(n + ' BPM · ' + taps.length + ' taps')
}
bind('tap', tap)
bind('play', play)
bind('stop', stop)
bind('run', run)
bind('restart', restartLoop)
bind('next', () => choose((active() + 1) % p.sections.length))
bind('slower', () => setSpeed(p.speed - 5))
bind('faster', () => setSpeed(p.speed + 5))
bind('resetSpeed', () => setSpeed(100))
bind('setA', () => fromCursor('a'))
bind('setB', () => fromCursor('b'))
bind('undo', () => restore(undo, redo))
bind('redo', () => restore(redo, undo))
for (const key of ['pitch', 'snap', 'click', 'loop', 'ladder']) bind(key, () => toggle(key))
$('speed').oninput = (e) => speedValue(+e.target.value)
$('speed').onchange = (e) => setSpeed(+e.target.value)
for (const key of ['a', 'b', 'bpm', 'start', 'step', 'target', 'reps']) {
  const input = $(key)
  input.onkeydown = (e) => {
    if (e.key === 'Enter') input.blur()
  }
  input.onchange = () => {
    try {
      if (key === 'a' || key === 'b') {
        const value = readTime(input.value)
        const next = marker(key, value, view(), false)
        if (Math.abs(next - value) > 0.00051)
          throw Error('Keep A and B inside the track and at least 120 ms apart.')
        setMarker(key, next)
      } else {
        const n = num(key, +input.min, +input.max)
        edit(
          () => {
            p[key] = n
            if (key === 'start' && p.target < n) p.target = n
            if (key === 'target' && p.start > n) p.start = n
          },
          { restart: key === 'bpm' },
        )
      }
    } catch (error) {
      report(error)
      render()
    }
  }
}

function reorder(from, to) {
  if (to < 0 || to >= p.sections.length || to === from) return
  edit(() => {
    const current = p.sections[active(p)]
    move(p.sections, from, to)
    keepSelected(current)
  })
  $('rows').children[to].querySelector('.grip').focus()
}
$('rows').onclick = (e) => {
  const row = e.target.closest('.section-row'),
    action = e.target.closest('[data-action]')?.dataset.action
  if (!row || !action) return
  const index = +row.dataset.i
  if (action === 'enable') edit(() => (p.sections[index].enabled = !p.sections[index].enabled))
  if (action === 'select') choose(index)
  if (action === 'select' || action === 'enable') {
    $('rows')
      .children[index]?.querySelector('[data-action=' + action + ']')
      ?.focus({ preventScroll: true })
  }
  if (action === 'edit') sectionDialog(index)
  if (action === 'delete') {
    edit(() => {
      const current = p.sections[active(p)]
      p.sections.splice(index, 1)
      keepSelected(current)
    })
    const next = $('rows').children[Math.min(index, p.sections.length - 1)]
    ;(next?.querySelector('[data-action=delete]') || $('add')).focus({ preventScroll: true })
    toast('Section removed · undo to restore')
  }
}
$('rows').onkeydown = (e) => {
  if (!e.target.closest('.grip')) return
  const i = +e.target.closest('.section-row').dataset.i
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault()
    reorder(i, i + (e.key === 'ArrowUp' ? -1 : 1))
  } else if (e.key === 'Enter') sectionDialog(i)
}
$('rows').onpointerdown = (e) => {
  const grip = e.target.closest('.grip')
  if (!grip || e.button !== 0) return
  const row = grip.closest('.section-row'),
    from = +row.dataset.i
  let to = from
  grip.setPointerCapture(e.pointerId)
  row.classList.add('dragging')
  grip.onpointermove = (event) => {
    const container = $('rows'),
      box = container.getBoundingClientRect()
    if (event.clientY < box.top + 20) container.scrollTop -= 14
    if (event.clientY > box.bottom - 20) container.scrollTop += 14
    let distance = Infinity
    Array.from(container.children).forEach((other, j) => {
      const r = other.getBoundingClientRect()
      const d = Math.abs(event.clientY - r.top - r.height / 2)
      if (d < distance) {
        distance = d
        to = j
      }
      other.classList.remove('drop-target')
    })
    if (to !== from) container.children[to].classList.add('drop-target')
  }
  grip.onlostpointercapture = () => {
    grip.onpointermove = null
    row.classList.remove('dragging')
    $('rows').querySelector('.drop-target')?.classList.remove('drop-target')
    reorder(from, to)
  }
}

bind('add', () => sectionDialog(-1))
function sectionDialog(i) {
  const creating = i < 0
  const range = view()
  let destination = creating ? p.sections.length : i
  const section = creating
    ? {
        a: range.a,
        b: range.b,
        name: 'Section ' + (p.sections.length + 1),
        color: p.sections.length % colors.length,
        note: '',
        enabled: true,
      }
    : p.sections[i]
  // Keep the exact source times separately from the millisecond display.
  // A running routine can advance while this editor stays open.
  let draft = { a: section.a, b: section.b, speed: range.speed }
  dialog(
    creating ? 'Add loop' : 'Edit section',
    '<form id="sectionForm"><label>Section name<input id="sectionName" type="text" required maxlength="60" value="' +
      esc(section.name) +
      '"></label>' +
      '<fieldset><legend>Color</legend><div class="swatches">' +
      colors
        .map(
          (c, k) =>
            '<label style="--color:' +
            c +
            '"><input aria-label="' +
            ['Lime', 'Lilac', 'Orange', 'Blue', 'Pink', 'Yellow'][k] +
            '" type="radio" name="color" value="' +
            k +
            '" ' +
            (section.color === k ? 'checked' : '') +
            '>' +
            icon('Check') +
            '</label>',
        )
        .join('') +
      '</div></fieldset>' +
      '<div class="pair"><label>Start A<input id="sectionA" value="' +
      time(section.a, true) +
      '"></label><label>End B<input id="sectionB" value="' +
      time(section.b, true) +
      '"></label></div>' +
      (creating
        ? ''
        : '<button type="button" class="text-link" id="useLoop">' +
          icon('Crosshair') +
          'Use current loop boundaries</button>') +
      '<label>Practice notes<textarea id="note" maxlength="500" rows="3" placeholder="What do you want to work on?">' +
      esc(section.note) +
      '</textarea></label>' +
      '<div class="dialog-actions">' +
      (creating
        ? ''
        : button('up', 'ArrowUp', 'Move up', i === 0) +
          button('down', 'ArrowDown', 'Move down', i === p.sections.length - 1) +
          '<output id="order" aria-label="Queue position"></output>') +
      '<button type="submit" class="primary">' +
      (creating ? 'Add to queue' : 'Save changes') +
      '</button></div></form>',
  )
  $('sectionName').select()
  if (!creating) {
    bind('useLoop', () => {
      const { a, b, speed } = view()
      draft = { a, b, speed }
      $('sectionA').value = time(a, true)
      $('sectionB').value = time(b, true)
    })
    const up = $('sectionForm').querySelector('[data-action=up]')
    const down = $('sectionForm').querySelector('[data-action=down]')
    const moveDraft = (delta) => {
      destination += delta
      up.disabled = destination === 0
      down.disabled = destination === p.sections.length - 1
      $('order').textContent = destination + 1 + ' / ' + p.sections.length
    }
    up.onclick = () => moveDraft(-1)
    down.onclick = () => moveDraft(1)
    moveDraft(0)
  }
  $('sectionForm').onsubmit = (e) => {
    e.preventDefault()
    try {
      const name = $('sectionName').value.trim()
      if (!name) throw Error('Name the section before saving.')
      const sectionTime = (key, field) =>
        $(field).value === time(draft[key], true) ? draft[key] : readTime($(field).value)
      const a = sectionTime('a', 'sectionA'),
        b = sectionTime('b', 'sectionB')
      if (b - a < minimum - 1e-8 || b > p.source.duration + 0.00051 || a < 0)
        throw Error('Use at least 120 ms within the recording.')
      const next = {
        name,
        color: +new FormData(e.target).get('color'),
        note: $('note').value.trim(),
        a,
        b: Math.min(b, p.source.duration),
        enabled: section.enabled,
      }
      if (next.b - a < minimum - 1e-8) throw Error('Use at least 120 ms within the recording.')
      edit(
        () => {
          p.sections[creating ? p.sections.length : i] = next
          if (!creating) move(p.sections, i, destination)
          p.selectedIndex = destination
          p.speed = draft.speed
          p.a = a
          p.b = next.b
          p.loop = true
        },
        { rewind: true },
      )
      dismiss()
      $('rows').children[destination].scrollIntoView({ block: 'nearest' })
    } catch (error) {
      report(error)
    }
  }
}
function countOptions(id, label, value) {
  return (
    '<label>' +
    label +
    '<select id="' +
    id +
    '">' +
    Array.from(
      { length: 9 },
      (_, i) =>
        '<option value="' +
        i +
        '" ' +
        (value === i ? 'selected' : '') +
        '>' +
        (i === 0 ? 'Off' : i + ' beat' + (i === 1 ? '' : 's')) +
        '</option>',
    ).join('') +
    '</select></label>'
  )
}
function timingDialog() {
  dialog(
    'Beat grid & count-in',
    '<form id="timingForm">' +
      '<div class="pair"><label>Tempo (BPM)<input type="number" id="tempo" aria-label="Tempo" min="30" max="300" value="' +
      p.bpm +
      '"></label>' +
      '<label>Beats per bar<select id="meter">' +
      [2, 3, 4, 5, 6, 7]
        .map(
          (n) =>
            '<option value="' + n + '" ' + (p.meter === n ? 'selected' : '') + '>' + n + ' / 4</option>',
        )
        .join('') +
      '</select></label></div>' +
      '<label>Downbeat position<input id="offset" value="' +
      time(p.offset, true) +
      '"></label>' +
      '<button type="button" id="useCursor" class="text-link">' +
      icon('Crosshair') +
      'Use playhead at ' +
      time(cursor, true) +
      '</button>' +
      '<p>Drag the loop handles with Snap on to align to this beat grid. The metronome accents the first beat of each bar.</p>' +
      '<div class="pair">' +
      countOptions('count', 'Count-in', p.count) +
      countOptions('gap', 'Rest between passes', p.gap) +
      '</div>' +
      '<p>Count-in plays before every pass, even with the metronome off. Rest comes first, at the incoming speed.</p>' +
      '<div class="dialog-actions"><button class="primary">Apply timing</button></div></form>',
  )
  const now = cursor
  bind('useCursor', () => ($('offset').value = time(now, true)))
  $('timingForm').onsubmit = (e) => {
    e.preventDefault()
    try {
      const bpm = num('tempo', 30, 300),
        offset = readTime($('offset').value)
      if (offset > p.source.duration + 0.00051) throw Error('Choose a downbeat inside the recording.')
      edit(
        () =>
          Object.assign(p, {
            bpm,
            offset: Math.min(offset, p.source.duration),
            meter: +$('meter').value,
            count: +$('count').value,
            gap: +$('gap').value,
          }),
        { restart: true },
      )
      dismiss()
    } catch (error) {
      report(error)
    }
  }
}
function mixer() {
  const slider = (key, label) =>
    '<label class="level">' +
    label +
    '<output id="' +
    key +
    'Value">' +
    p[key] +
    '%</output><input type="range" id="' +
    key +
    '" value="' +
    p[key] +
    '" min="0" max="100"></label>'
  dialog(
    'Mixer',
    slider('volume', 'Recording') +
      slider('clickVolume', 'Metronome & count-in') +
      '<p>Levels also apply to WAV renders. Leave some headroom when mixing in the click.</p>' +
      entry('setTiming', 'Metronome', 'Beat grid & count-in', p.bpm + ' BPM · ' + p.meter + '/4'),
  )
  for (const key of ['volume', 'clickVolume']) {
    let prev
    $(key).oninput = () => {
      prev ??= snapshot()
      p[key] = +$(key).value
      $(key + 'Value').textContent = p[key] + '%'
      player.levels(p)
      $('mixer').innerHTML = icon(p.volume ? 'Volume2' : 'VolumeX')
    }
    $(key).onchange = () => {
      if (!prev) return
      change(prev)
      prev = null
      $('undo').disabled = !undo.length
      $('redo').disabled = true
    }
  }
  bind('setTiming', timingDialog)
}
bind('timing', timingDialog)
bind('countIn', timingDialog)
bind('mixer', mixer)
bind('keys', keys)
bind('shortcuts', keys)
bind('close', dismiss)
$('modal').onclick = (e) => {
  if (e.target !== $('modal') || $('close').hidden) return
  const r = $('modal').getBoundingClientRect()
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dismiss()
}
function refreshLog() {
  if ($('modal').open && $('content').querySelector('.summary')) $('log').click()
}
bind('log', () => {
  const logs = sessions()
  const recent = logs.filter((item) => new Date(item.date).toDateString() === new Date().toDateString())
  const total = recent.reduce((acc, s) => acc + s.seconds, 0)
  const count = recent.reduce((acc, s) => acc + s.loops, 0)
  dialog(
    'Practice log',
    '<div class="summary"><div>Today<strong>' +
      describeDuration(total) +
      '</strong></div><div>Passes<strong>' +
      count +
      '</strong></div><div>Sessions<strong>' +
      recent.length +
      '</strong></div></div>' +
      '<p>Music time excludes pauses, rests and count-ins. A session is logged when playback ends or stops. Last 60 on this device.</p>' +
      (logs.length
        ? '<div class="logs">' +
          logs
            .map(
              (s) =>
                '<div><span>' +
                (s.routine ? 'Routine' : 'Practice') +
                (s.complete ? ' · complete' : '') +
                '<small>' +
                new Date(s.date).toLocaleString() +
                '</small></span><span>' +
                s.loops +
                ' passes</span><strong>' +
                describeDuration(s.seconds) +
                '</strong></div>',
            )
            .join('') +
          '</div><button class="text-link" id="clearLog">Clear log</button>'
        : '<div class="empty">No sessions yet. Play a loop to start.</div>'),
  )
  if (logs.length)
    bind('clearLog', () =>
      confirmAction(
        'Clear practice log?',
        'This removes all sessions stored in this browser.',
        async () => {
          if (!(await clearSessions()))
            return report('Could not clear stored sessions. Check browser storage and try again.')
          dismiss()
        },
        'Clear log',
      ),
    )
})
bind('about', () => {
  dialog(
    'Riffstairs v0.1.0',
    '<p>A practice studio for your own recordings. Drag A and B to isolate a phrase, add it to the queue, then run the ladder. Each included section finishes all its speeds before the next begins.</p>' +
      '<p>Pitch lock tracks sustained notes across both channels and uses waveform matching for short loops. Close notes can blend and percussion may soften. Unlock to change pitch with speed. A fixed beat grid will drift on recordings with variable tempo.</p>' +
      '<p>Recordings stay in memory. This browser remembers the latest project, file details and up to 60 practice sessions. Export a project before switching devices.</p>' +
      '<button id="credits" class="text-link">License & credits</button>',
  )
  bind('credits', () => dialog('License & credits', '<pre>' + esc($('licenses').textContent) + '</pre>'))
})
function confirmAction(title, message, action, label = 'Continue') {
  dialog(
    title,
    '<p>' +
      esc(message) +
      '</p><div class="dialog-actions"><button class="surface" id="back">Cancel</button><button class="primary" id="confirm">' +
      label +
      '</button></div>',
  )
  bind('confirm', action)
  bind('back', dismiss)
}
function menu() {
  dialog(
    'Project',
    (recovery() !== null
      ? entry('recover', 'Download', 'Download unreadable autosave', 'Original data for manual recovery')
      : '') +
      entry('save', 'Download', 'Save project', 'Portable JSON · no audio') +
      entry('import', 'Upload', 'Open project', 'Load a project and relink its recording') +
      entry('wav', 'FileMusic', 'Render rehearsal WAV', 'Current loop or full routine') +
      entry('chart', 'Printer', 'Print practice chart') +
      '<hr>' +
      entry('offline', 'Download', 'Download offline app', 'One HTML file · includes the demo') +
      entry('demo', 'RotateCcw', 'Reset to demo', 'Dusk Runner · Riffstairs Trio'),
  )
  if ($('recover'))
    bind('recover', () => {
      const data = recovery()
      if (data === null)
        return report('This project changed in another tab. Reload to see the latest copy.')
      saveFile(data, 'riffstairs-recovery.json', 'application/json')
      dismiss()
    })
  bind('save', () => {
    try {
      saveFile(JSON.stringify(validate(view()), null, 2), 'practice.riffstairs.json', 'application/json')
    } catch (error) {
      return report(error)
    }
    dismiss()
  })
  bind('import', () => pick('project'))
  bind('wav', exportDialog)
  bind('chart', printChart)
  bind('demo', () =>
    confirmAction(
      'Reset to the demo?',
      recovery() !== null
        ? 'This permanently replaces the unreadable autosave. Download it first for recovery.'
        : 'The current project will be replaced. Save a project file first to keep your changes.',
      async () => {
        const project = initial()
        if (!(await persistProject(project, true))) {
          storageNotice()
          return report('Could not reset the saved project. ' + warning())
        }
        install(project, synthesize())
        dismiss()
      },
      'Reset',
    ),
  )
  bind('offline', () => {
    saveFile(offline, 'riffstairs.html', 'text/html')
    dismiss()
  })
}
bind('project', menu)
function printChart() {
  dismiss()
  const sections = selected().length
    ? selected()
    : [{ name: 'Current loop', a: p.a, b: p.b, note: '', enabled: true }]
  const steps = routine({ ...p, sections })
  $('print').innerHTML =
    '<h1>' +
    esc(sourceTitle()) +
    '</h1><p>Riffstairs · ' +
    p.bpm +
    ' BPM · ' +
    p.meter +
    '/4 · downbeat ' +
    time(p.offset, true) +
    ' · ' +
    describeDuration(duration(steps)) +
    '</p>' +
    '<p>' +
    p.reps +
    ' reps per speed · ' +
    p.count +
    ' beats count-in · ' +
    p.gap +
    ' beats rest · ' +
    (p.pitch ? 'Pitch locked' : 'Varispeed') +
    '</p>' +
    sections
      .map(
        (s, i) =>
          '<article><h2>' +
          (i + 1) +
          '. ' +
          esc(s.name) +
          '</h2>' +
          time(s.a, true) +
          ' – ' +
          time(s.b, true) +
          '<p>' +
          esc(s.note) +
          '</p>' +
          speeds(p)
            .map(
              (n) =>
                '<span>' +
                n +
                '% · ' +
                round((n * p.bpm) / 100) +
                ' BPM  ' +
                '□ '.repeat(p.reps) +
                '</span>',
            )
            .join('') +
          '</article>',
      )
      .join('')
  window.print()
}
function exportDialog() {
  if (!recording) return report('Relink the recording to render audio.')
  const rate = recording.rate
  const { a, b, speed } = view()
  const choices = { loop: [{ a, b, speed, index: -1, rep: 1 }], routine: routine(p) }
  const choice = (key, title) => {
    const steps = choices[key],
      length = frames(steps, p, rate)
    const size = length * recording.channels.length * 2
    const label = length
      ? describeDuration(length / rate) + ' · ' + (size / 1048576).toFixed(1) + ' MiB'
      : 'No sections included'
    return entry(key + 'Wav', 'FileMusic', title, label + (size > wavLimit ? ' · over limit' : ''))
  }
  dialog(
    'Render rehearsal WAV',
    choice('loop', 'Current loop once · ' + speed + '%') +
      choice('routine', 'Entire routine') +
      '<p>16-bit PCM at ' +
      rate +
      ' Hz. Includes the mixer levels, count-in, metronome and rests as configured. Limit 96 MiB per file.</p>',
  )
  for (const [key, steps] of Object.entries(choices))
    bind(key + 'Wav', () => {
      if (!steps.length) return report('Include at least one section.')
      if (frames(steps, p, rate) * recording.channels.length * 2 > wavLimit)
        return report('Over 96 MiB. Try fewer passes or shorter loops.')
      job = key
      dialog(
        'Rendering WAV',
        '<progress id="progress" max="100" value="0"></progress><p id="percent">0%</p><button class="surface" id="cancel">Cancel</button>',
      )
      $('close').hidden = true
      const cancel = () => {
        player.cancel()
        dismiss()
      }
      $('modal').oncancel = cancel
      bind('cancel', cancel)
      player.wav(p, steps)
    })
}
function pick(mode) {
  fileMode = mode
  const input = $(mode === 'project' ? 'json' : 'file')
  input.value = ''
  input.click()
}
function importFile(file, mode) {
  if (!file || player.exporting) return
  const go = async () => {
    dialog('Opening ' + (mode === 'project' ? 'project' : 'recording'), '<p>Reading locally…</p>')
    $('close').hidden = true
    $('modal').oncancel = (e) => e.preventDefault()
    player.stop()
    try {
      if (mode === 'project') {
        const project = await readProject(file)
        let audio = null
        if (project.source.kind === 'demo') audio = synthesize()
        else if (project.source.hash && project.source.hash === recording?.source?.hash) {
          checkRecording(project.source, recording.source)
          audio = recording
        }
        install(project, audio)
      } else {
        const linking = mode === 'relink'
        const result = await decode(file, linking ? p.source : null)
        const project = linking ? snapshot() : initial(result.source)
        if (linking) {
          // Preserve the original timeline across small codec padding differences.
          project.source = { ...result.source, duration: p.source.duration }
        }
        install(project, result.recording)
      }
      await persist()
      dismiss()
      toast(recording ? 'Ready to practice' : 'Project opened · relink the recording')
    } catch (error) {
      dialog(
        'Could not open file',
        '<p>' + esc(error.message) + '</p><p>Your current project is unchanged.</p>',
      )
    }
  }
  if (mode !== 'relink' && (p.source.kind === 'file' || !same(p, initial()))) {
    confirmAction(
      'Replace this project?',
      'Save a project file first to keep the current sections and settings.',
      go,
      'Replace',
    )
  } else go()
}
bind('open', () => pick('open'))
bind('relink', () => pick('relink'))
$('file').onchange = (e) => importFile(e.target.files[0], fileMode)
$('json').onchange = (e) => importFile(e.target.files[0], 'project')
window.addEventListener('dragover', (e) => {
  e.preventDefault()
  if (!$('modal').open && e.dataTransfer.types.includes('Files')) $('drop').hidden = false
})
window.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) $('drop').hidden = true
})
window.addEventListener('drop', (e) => {
  e.preventDefault()
  $('drop').hidden = true
  if ($('modal').open) return
  const file = e.dataTransfer.files[0]
  if (file)
    importFile(file, /\.(json|riffstairs)$/i.test(file.name) ? 'project' : recording ? 'open' : 'relink')
})
let pointerFocus = false
window.addEventListener('pointerdown', () => (pointerFocus = true))
window.addEventListener('keydown', (e) => {
  if (e.key === 'Tab') pointerFocus = false
  if (
    $('modal').open ||
    e.defaultPrevented ||
    e.altKey ||
    e.target.matches('input,textarea,select,[contenteditable]')
  )
    return
  const key = e.key.toLowerCase()
  if (e.ctrlKey || e.metaKey) {
    if (key === 'z') {
      e.preventDefault()
      $(e.shiftKey ? 'redo' : 'undo').click()
    }
    return
  }
  if (key === ' ' && !pointerFocus && e.target.closest('button,a')) return
  const commands = {
    ' ': play,
    escape: stop,
    home: restartLoop,
    a: () => fromCursor('a'),
    b: () => fromCursor('b'),
    '[': () => setSpeed(p.speed - 5),
    ']': () => setSpeed(p.speed + 5),
    '?': keys,
    t: tap,
    arrowleft: () => seek(cursor - (e.shiftKey ? 0.1 : 1)),
    arrowright: () => seek(cursor + (e.shiftKey ? 0.1 : 1)),
  }
  const buttons = {
    q: 'add',
    r: 'run',
    s: 'snap',
    o: 'open',
    n: 'next',
    m: 'click',
    l: 'loop',
    '=': 'zoomIn',
    '+': 'zoomIn',
    '-': 'zoomOut',
    0: 'fit',
  }
  if (!commands[key] && !buttons[key]) return
  e.preventDefault()
  if (e.repeat && !['arrowleft', 'arrowright', '+', '-', '[', ']'].includes(key)) return
  if (commands[key]) commands[key]()
  else $(buttons[key]).click()
})

window.addEventListener('afterprint', () => $('print').replaceChildren())
watchStorage(() => {
  $('print').replaceChildren()
  storageNotice()
}, refreshLog)
const project = loadProject()
install(project, project.source.kind === 'demo' ? synthesize() : null)
document.fonts.ready.then(() => wave.draw())
