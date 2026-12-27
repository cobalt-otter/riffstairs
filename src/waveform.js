import { clamp, colors, marker, minimum, time } from './model.js'
const $ = (id) => document.getElementById(id)

// A peak pyramid makes zoom near-constant time for a 12-minute recording.
// Keep RMS energy alongside the peaks so quiet details survive at overview scale.
function analyze({ channels, rate }) {
  const levels = []
  const n = channels[0].length
  for (let size = 64; size <= n; size *= 8) {
    const peak = new Float32Array(Math.ceil(n / size))
    const energy = new Float32Array(peak.length)
    const prior = levels.at(-1)
    const length = prior ? prior.peak.length : n
    for (let i = 0; i < length; i++) {
      const k = Math.floor(i / (prior ? 8 : 64))
      const amp = prior
        ? prior.peak[i]
        : Math.max(Math.abs(channels[0][i]), Math.abs(channels[1]?.[i] || 0))
      peak[k] = Math.max(peak[k], amp)
      energy[k] += prior ? prior.energy[i] : amp * amp
    }
    levels.push({ size, peak, energy })
  }
  return (from, to) => {
    const n = (to - from) * rate
    const level = levels.findLast((l) => n >= l.size * 4)
    let max = 0,
      sum = 0
    const stride = level?.size || 1
    const start = Math.floor((from * rate) / stride),
      stop = Math.ceil((to * rate) / stride)
    for (let i = start; i < stop; i++) {
      const amp = level
        ? level.peak[i] || 0
        : Math.max(Math.abs(channels[0][i] || 0), Math.abs(channels[1]?.[i] || 0))
      max = Math.max(max, amp)
      sum += level ? level.energy[i] || 0 : amp * amp
    }
    return 0.44 * max + 0.84 * Math.sqrt(sum / ((stop - start) * stride || 1))
  }
}

export class Waveform {
  constructor(actions) {
    this.actions = actions
    this.canvas = $('peaks')
    this.outer = $('timeline')
    this.ctx = this.canvas.getContext('2d')
    this.left = 0
    this.zoom = 0
    this.cursor = 0
    this.width = 0
    const resize = new ResizeObserver(() => this.draw())
    resize.observe(this.outer)
    for (const [el, side] of [
      [this.canvas, 'seek'],
      [$('handleA'), 'a'],
      [$('handleB'), 'b'],
    ]) {
      el.addEventListener('pointerdown', (event) => this.down(event, side))
      el.addEventListener('pointermove', (event) => this.pointer(event))
      el.addEventListener('lostpointercapture', () => this.up())
      el.addEventListener('keydown', (event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
        event.preventDefault()
        event.stopPropagation()
        const p = this.p,
          base = side === 'seek' ? this.cursor : p[side]
        const snap = p.snap && !event.shiftKey && side !== 'seek'
        const delta =
          (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 0.01 : snap ? 60 / p.bpm : 0.1)
        const t = event.key === 'Home' ? 0 : event.key === 'End' ? p.source.duration : base + delta
        if (side === 'seek') actions.seek(t)
        else actions.set(side, marker(side, t, p, snap))
      })
    }
    this.outer.addEventListener('pointerleave', () => ($('cursorLabel').hidden = true))
    $('zoom').oninput = (e) => this.scale(+e.target.value)
    $('zoomIn').onclick = () => this.scale(this.zoom + 15)
    $('zoomOut').onclick = () => this.scale(this.zoom - 15)
    $('fit').onclick = () => this.scale(0)
    $('pan').oninput = (e) => {
      this.left = (+e.target.value / 1000) * (this.p.source.duration - this.span)
      this.draw()
    }
    this.outer.addEventListener(
      'wheel',
      (e) => {
        if (!this.zoom || (!e.shiftKey && Math.abs(e.deltaX) <= Math.abs(e.deltaY))) return
        e.preventDefault()
        this.left += ((e.deltaX || e.deltaY) * this.span) / this.width
        this.draw()
      },
      { passive: false },
    )
  }
  load(track) {
    this.zoom = this.left = 0
    this.read = track ? analyze(track) : null
  }
  scale(value) {
    if (!this.p) return
    const pos = this.cursor
    const prev = clamp((pos - this.left) / this.span, 0.15, 0.85)
    this.zoom = clamp(value, 0, 100)
    this.left = pos - this.span * prev
    this.draw()
  }
  get span() {
    const duration = this.p.source.duration
    return duration / Math.max(1, (duration / 0.45) ** (this.zoom / 100))
  }
  x(t) {
    return ((t - this.left) / this.span) * this.width
  }
  show(t, follow = false) {
    this.cursor = t
    if (!this.p) return
    const x = this.x(t)
    if (follow && (x < 0 || x > this.width)) {
      this.left = t - this.span * 0.15
      this.draw()
      return
    }
    $('playhead').hidden = x < 0 || x > this.width
    $('playhead').style.left = clamp(x, 1, this.width - 1) + 'px'
    this.canvas.setAttribute('aria-valuenow', t.toFixed(3))
    this.canvas.setAttribute('aria-valuetext', time(t, true))
  }
  down(e, side) {
    if (e.button !== 0 || !this.p || this.drag) return
    this.drag = { side, range: this.p, resume: this.actions.begin(), id: e.pointerId }
    e.currentTarget.setPointerCapture(e.pointerId)
    if (side === 'seek') this.pointer(e)
    else $('cursorLabel').hidden = true
  }
  pointer(e) {
    const x = clamp(e.clientX - this.canvas.getBoundingClientRect().left, 0, this.width)
    const t = this.left + (x / this.width) * this.span
    if (!this.drag) {
      if (e.target !== this.canvas || e.pointerType === 'touch') return
      const label = $('cursorLabel')
      label.hidden = false
      label.style.left = clamp(x, 44, this.width - 44) + 'px'
      label.textContent = time(t, true)
      return
    }
    if (this.drag.id !== e.pointerId) return
    const side = this.drag.side
    if (side === 'seek') this.actions.scrub(t)
    else {
      const { range } = this.drag
      this.drag.value = marker(side, t, range, range.snap && !e.altKey)
      this.actions.preview(range, side, this.drag.value)
    }
  }
  up() {
    const drag = this.drag
    this.drag = null
    if (!drag) return
    this.actions.end(drag)
  }
  draw(p = this.p) {
    if (!p) return
    this.p = p
    const duration = p.source.duration
    this.left = clamp(this.left, 0, duration - this.span)
    const canvas = this.canvas,
      ctx = this.ctx
    const w = (this.width = canvas.clientWidth),
      h = canvas.clientHeight
    if (!w || !h) return
    const dpr = window.devicePixelRatio || 1
    canvas.width = w * dpr
    canvas.height = h * dpr
    ctx.scale(dpr, dpr)
    const xa = this.x(p.a),
      xb = this.x(p.b),
      mid = (h + 30) / 2
    ctx.fillStyle = p.loop ? '#baff6912' : '#aab3bd0a'
    ctx.fillRect(xa, 0, xb - xa, h)
    const period = 60 / p.bpm
    const gridStep = this.span / period > w / 9 ? p.meter : 1
    const first = Math.ceil((this.left - p.offset) / period / gridStep) * gridStep
    for (let i = first; i * period + p.offset <= this.left + this.span; i += gridStep) {
      const x = this.x(i * period + p.offset)
      ctx.fillStyle = i % p.meter === 0 ? '#ffffff18' : '#ffffff0a'
      ctx.fillRect(Math.round(x), 25, 1, h - 25)
    }
    const interval =
      [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 180, 300].find(
        (n) => (n / this.span) * w >= (w < 550 ? 57 : 84),
      ) || 300
    ctx.font = '500 11px "DM", sans-serif'
    ctx.fillStyle = '#989ca8'
    ctx.textBaseline = 'middle'
    for (
      let t = Math.ceil(this.left / interval) * interval;
      t < this.left + this.span + 0.0001;
      t += interval
    ) {
      const x = this.x(t),
        label = interval < 1 ? time(t, true).slice(3, -1) : time(t)
      if (x < w - 29 && (x < xa - 33 || x > xa + 23) && (x < xb - 54 || x > xb + 2))
        ctx.fillText(label, x + 1, 13)
      ctx.fillRect(Math.round(x), 23, 1, 4)
    }
    const gradient = (inner) => {
      const g = ctx.createLinearGradient(0, mid - h * 0.4, 0, mid + h * 0.4)
      const stops = inner ? ['#d4ff95', '#baff66', '#95d84b'] : ['#b5bdd3', '#8d97b2', '#727f9c']
      stops.forEach((s, i) => g.addColorStop(i / 2, s))
      return g
    }
    const active = gradient(true),
      normal = gradient(false)
    const spacing = w < 580 ? 2.45 : 3.15
    const maxHeight = (h - 37) / 2
    if (this.read) {
      for (let x = 0; x < w; x += spacing) {
        const start = this.left + (x / w) * this.span
        const amplitude = this.read(start, start + (spacing / w) * this.span)
        const y = Math.max(1, Math.min(1, amplitude * 1.22) ** 0.85 * maxHeight)
        ctx.fillStyle = p.loop && x >= xa && x < xb ? active : normal
        ctx.beginPath()
        ctx.roundRect(x, mid - y, spacing - 0.86, 2 * y, 1)
        ctx.fill()
      }
    }
    this.canvas.setAttribute('aria-valuemax', duration)
    for (const [side, x] of [
      ['a', xa],
      ['b', xb],
    ]) {
      const handle = $(side === 'a' ? 'handleA' : 'handleB')
      handle.hidden = x < -0.01 || x > w + 0.01
      handle.classList.toggle('flip', side === 'a' ? x > w - 18 : x < 18)
      handle.style.left = clamp(x, 0, w) + 'px'
      handle.style.setProperty('--lift', xb - xa < 50 && side === 'b' ? '28px' : '0px')
      handle.setAttribute('aria-valuemin', side === 'a' ? 0 : p.a + minimum)
      handle.setAttribute('aria-valuemax', side === 'a' ? p.b - minimum : duration)
      handle.setAttribute('aria-valuenow', p[side])
      handle.setAttribute('aria-valuetext', time(p[side], true))
    }
    $('zoom').value = this.zoom
    $('zoomOut').disabled = this.zoom === 0
    $('zoomIn').disabled = this.zoom >= 100 || duration <= 0.45
    $('pan').hidden = this.span >= duration
    $('pan').value = (1000 * this.left) / (duration - this.span || 1)
    this.sections()
    this.show(this.cursor)
  }
  sections() {
    const band = $('sections')
    band.replaceChildren()
    this.p.sections.forEach((section, i) => {
      const left = clamp(this.x(section.a), 0, this.width)
      const width = clamp(this.x(section.b), 0, this.width) - left
      if (width < 1) return
      const button = document.createElement('button')
      button.style.cssText =
        (width < 48 ? 'padding:0;' : '') +
        'left:' +
        left +
        'px;width:' +
        Math.max(1, width - 2) +
        'px;--color:' +
        colors[section.color]
      button.title = section.name
      button.setAttribute('aria-label', 'Select ' + section.name)
      button.textContent = width > 48 ? section.name : ''
      button.onclick = () => this.actions.choose(i)
      band.append(button)
    })
  }
}
