import { clickBlock } from './audio.js'
// AudioBufferSourceNodes share the context clock. The worker stays several
// seconds ahead. The paint loop only observes playback, never times a click.
export class Player {
  constructor(hooks) {
    this.hooks = hooks
    this.id = 0
    this.url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }))
    this.live = null
  }
  load(recording) {
    this.stop()
    this.track = recording
    this.resetWorker()
  }
  resetWorker() {
    this.worker?.terminate()
    this.worker = null
    this.inFlight = null
    this.exporting = false
    this.exportJob = null
    if (!this.track) return
    const worker = (this.worker = new Worker(this.url))
    worker.onmessage = ({ data }) => {
      if (worker !== this.worker || data.id !== this.inFlight) return
      if (data.progress !== undefined) {
        if (data.id === this.id) this.hooks.progress(data.progress)
        return
      }
      // A superseded block still owns the worker until its reply arrives.
      // Free the slot, but never play it or report its error to a new session.
      this.inFlight = null
      if (data.id !== this.id) return this.pump()
      if (data.error) return this.failure(data.error)
      if (this.exporting) {
        this.exporting = false
        this.hooks.download(data.buffer)
        return
      }
      const state = this.live
      if (!state) return
      if (data.done) state.done = true
      else state.block = data.value
      this.pump()
    }
    worker.onerror = () => {
      if (worker !== this.worker) return
      this.inFlight = null
      this.failure('Audio processing failed. Try reloading the recording.')
    }
    worker.postMessage({ type: 'load', ...this.track })
  }
  failure(message) {
    this.exporting = false
    this.exportJob = null
    this.stop()
    this.hooks.error(message)
  }
  wav(p, steps) {
    if (!this.track || this.exporting) return
    this.stop()
    this.exporting = true
    this.exportJob = { type: 'export', id: ++this.id, p, steps }
    this.pump()
  }
  cancel() {
    if (!this.exporting) return
    const started = this.inFlight === this.id
    ++this.id
    this.exporting = false
    this.exportJob = null
    // A queued export is cheap to discard. Only an active, synchronous
    // WAV render requires terminating the worker and reloading the track.
    if (started) this.resetWorker()
  }
  async start(p, steps, repeat) {
    this.stop()
    if (!this.track || !steps.length || this.exporting) return
    const id = ++this.id
    try {
      this.ctx ??= new AudioContext()
      const state = (this.live = {
        settings: { ...p },
        steps,
        repeat,
        ready: false,
        next: null,
        block: null,
        items: [],
        nodes: new Set(),
        played: 0,
        loops: 0,
        paused: false,
        done: false,
        routine: steps[0].index >= 0,
        late: 0,
      })
      this.mix = this.ctx.createGain()
      this.click = this.ctx.createGain()
      this.mix.connect(this.ctx.destination)
      this.click.connect(this.ctx.destination)
      this.levels(p, true)
      this.hooks.state()
      await this.ctx.resume()
      if (id !== this.id) return
      state.ready = true
      this.pump()
      state.timer = setInterval(() => this.pump(), 60)
      const draw = () => {
        if (!this.live || this.id !== id) return
        if (!state.paused) this.update()
        state.animation = requestAnimationFrame(draw)
      }
      draw()
    } catch {
      if (id === this.id) this.failure('Audio could not start. Allow sound in this tab and press Play.')
    }
  }
  levels(p, instant = false) {
    if (!this.live) return
    for (const [node, val] of [
      [this.mix, p.volume],
      [this.click, p.clickVolume],
    ]) {
      if (instant) node.gain.value = val / 100
      else node.gain.setTargetAtTime(val / 100, this.ctx.currentTime, 0.01)
    }
  }
  async pause() {
    const state = this.live
    if (!state) return
    state.paused = !state.paused
    this.hooks.state()
    try {
      if (state.paused) await this.ctx.suspend()
      else {
        await this.ctx.resume()
        if (this.live === state) this.pump()
      }
    } catch {
      if (state === this.live) this.failure('Audio context interrupted. Press Play to restart.')
    }
  }
  send(request) {
    this.inFlight = request.id
    this.worker.postMessage(request)
  }
  pump() {
    // Keep at most one render in the worker. While it runs, repeated seeks
    // replace this.live, so the next start always uses the newest position.
    if (this.inFlight !== null) return
    if (this.exportJob) {
      const job = this.exportJob
      this.exportJob = null
      return this.send(job)
    }
    const state = this.live
    if (!state?.ready || state.paused) return
    if (state.block) {
      this.schedule(state.block)
      state.block = null
    }
    if (state.next === null) {
      return this.send({
        type: 'start',
        id: this.id,
        p: state.settings,
        steps: state.steps,
        repeat: state.repeat,
        upsample: this.ctx.sampleRate > this.track.rate,
      })
    }
    const now = this.ctx.currentTime
    if (state.done && now >= state.next) {
      this.update()
      this.stop(true)
    } else if (!state.done && state.next - now < 3.5) {
      this.send({ type: 'next', id: this.id, bpm: state.settings.bpm })
    }
  }
  connect(channels, dest, start, end, offset = 0) {
    const state = this.live
    const buf = this.ctx.createBuffer(channels.length, channels[0].length, this.track.rate)
    channels.forEach((channel, i) => buf.copyToChannel(channel, i))
    const src = this.ctx.createBufferSource()
    src.buffer = buf
    src.connect(dest)
    src.start(start, offset)
    // Cut off the resampler at the scheduled join. Its implicit tail may
    // otherwise overlap the next source by one destination frame.
    src.stop(end)
    state.nodes.add(src)
    src.onended = () => state.nodes.delete(src)
    return src
  }
  tempo(bpm) {
    const state = this.live
    if (!state) return
    state.settings.bpm = bpm
    if (!state.settings.click) return
    // Replace clicks in the look-ahead queue only. Keep all source buffers,
    // playhead, pause state and elapsed session accounting intact.
    const switchAt = this.ctx.currentTime + 0.025
    for (const item of state.items) {
      // A fractional buffer offset can be rounded separately from the
      // context start time. Switch on a source frame to keep clicks aligned.
      const rate = this.track.rate
      const skip = Math.max(0, Math.ceil((switchAt - item.start) * rate))
      if (skip >= item.info.length) continue
      const offset = skip / rate
      const at = item.start + offset
      const tick = clickBlock(item.info, state.settings, rate)
      item.click.stop(at)
      item.click = this.connect([tick], this.click, at, item.end, offset)
    }
  }
  schedule({ music, tick, info }) {
    const state = this.live,
      rate = this.track.rate
    const now = this.ctx.currentTime
    if (state.next === null || state.next < now + 0.006) {
      // Start on an output frame even when the lead time is fractional
      // (65 ms is 2866.5 frames at 44.1 kHz). Never round individual blocks.
      const first = state.next === null
      const outputRate = this.ctx.sampleRate
      state.next = Math.ceil((now + (first ? 0.065 : 0.035)) * outputRate) / outputRate
      if (!first && !state.late++) this.hooks.late()
    }
    const start = state.next
    const end = start + info.length / rate
    this.connect(music, this.mix, start, end)
    // A tap may have arrived while this block was in flight.
    if (info.bpm !== state.settings.bpm) tick = clickBlock(info, state.settings, rate)
    const click = this.connect([tick], this.click, start, end)
    state.next = end
    state.items.push({ start, end: state.next, info, click })
  }
  update() {
    const s = this.live,
      now = this.ctx.currentTime,
      rate = this.track.rate
    while (s.items.length && now >= s.items[0].end) {
      const { info: i } = s.items.shift()
      s.played += Math.max(0, i.pos + i.length - Math.max(i.pos, i.gap + i.count)) / rate
      if (i.pos + i.length === i.total) s.loops++
    }
    const item = s.items[0]
    s.seconds = s.played
    if (!item || now < item.start) return
    const i = item.info,
      head = i.gap + i.count
    const frame = i.pos + (now - item.start) * rate
    s.seconds += Math.max(0, frame - Math.max(i.pos, head)) / rate
    const phase = frame < i.gap ? 'Rest' : frame < head ? 'Count in' : 'Playing'
    const remaining = Math.ceil(((frame < i.gap ? i.gap : head) - frame) / i.beat)
    const pos = i.seek + (Math.max(0, frame - head) * i.ratio) / rate
    this.hooks.frame({ ...i, phase, remaining, cursor: Math.min(i.step.b, pos) })
  }
  stop(completed = false) {
    const s = this.live
    if (!s) return
    this.update()
    ++this.id
    this.live = null
    clearInterval(s.timer)
    cancelAnimationFrame(s.animation)
    for (const node of s.nodes) node.stop()
    this.mix.disconnect()
    this.click.disconnect()
    this.hooks.finish(s, completed)
  }
}
