import { continuation, vocoder } from './spectral.js'

// One sample clock drives the music, click and UI timeline, including export.
export const wavLimit = 96 * 1024 * 1024
export function timing(step, p, rate, first) {
  const ratio = step.speed / 100
  const beat = (rate * 60) / (p.bpm * ratio)
  const seek = step.seek ?? step.a
  const gap = Math.round((first ? 0 : p.gap) * beat)
  const count = Math.round(p.count * beat)
  const music = Math.max(1, Math.round(((step.b - seek) * rate) / ratio))
  return { ratio, beat, seek, gap, count, music, total: gap + count + music }
}
export function frames(steps, p, rate) {
  return steps.reduce((n, step, i) => n + timing(step, p, rate, i === 0).total, 0)
}

// Compare the same source interval for every candidate lag, even when a
// window straddles a loop boundary. Never borrow samples outside the loop.
function match({ channels, start, end, half, radius, probes }, reference, predicted, low, high) {
  const nearest = Math.max(low, Math.min(high, predicted))
  const left = Math.max(-half, start - low, start - reference)
  const right = Math.min(half, end - high, end - reference)
  if (right - left < 16 || low === high) return nearest

  // A regular stride can repeatedly sample the same point of a wave.
  // Take one probe per equal subinterval, using the same jittered offsets
  // for every candidate and both channels. Seed by position for repeatable
  // playback and rendering, regardless of block boundaries.
  const count = Math.min(right - left, probes.length)
  let seed = reference
  for (let i = 0; i < count; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const j = left + Math.floor(((i + seed / 4294967296) * (right - left)) / count)
    probes[i] = j
  }
  const refs = channels
    .map((channel) => {
      let sum = 0,
        power = 0
      for (let i = 0; i < count; i++) {
        const x = channel[reference + probes[i]]
        sum += x
        power += x * x
      }
      return { channel, mean: sum / count, variance: Math.max(0, power - (sum * sum) / count) }
    })
    .filter(({ variance }) => variance > 0)
  if (!refs.length) return nearest
  let best = nearest,
    score = -Infinity
  const coarse = Math.max(2, Math.round(radius / 240))
  function search(a, b, step) {
    for (let pos = a; pos <= b; pos += step) {
      let correlation = 0
      for (const { channel, mean, variance } of refs) {
        let xy = 0,
          yy = 0,
          sum = 0
        for (let i = 0; i < count; i++) {
          const j = probes[i]
          const y = channel[pos + j]
          const x = channel[reference + j] - mean
          xy += x * y
          yy += y * y
          sum += y
        }
        const power = yy - (sum * sum) / count
        if (power > 0) correlation += xy / Math.sqrt(variance * power)
      }
      const similarity = correlation * (1 - 0.002 * ((pos - predicted) / radius) ** 2)
      if (similarity > score) {
        score = similarity
        best = pos
      }
    }
  }
  search(nearest, nearest, 1)
  search(low, high, coarse)
  search(Math.max(low, best - coarse), Math.min(high, best + coarse), 1)
  return best
}

// Waveform-similarity overlap-add with centered windows. A phase match for
// bass can require the synthesis hop plus one complete pitch period.
// Limit the change in lag independently of the synthesis hop.
// 40 ms covers a 25 Hz cycle. Even the largest 14 + 40 ms advance leaves
// substantial overlap between 150 ms windows.
const halfWindow = (rate) => Math.round(rate * 0.075)
export function* grains(channels, rate, start, end, frames) {
  const half = halfWindow(rate)
  const maxHop = Math.round(rate * 0.014)
  const n = end - start
  const limit = Math.min(Math.floor(Math.min(n, frames) / 2), Math.round(rate * 0.04))
  const radius = Math.min(Math.round(rate * 0.023), Math.floor(limit * 0.6))
  const intervals = Math.max(Math.ceil(frames / maxHop), Math.ceil(Math.abs(n - frames) / (limit * 0.4)))
  const search = { channels, start, end, half, radius, probes: new Int32Array(128) }
  let lag = 0
  for (let k = 0; k <= intervals; k++) {
    // Predict on the full input/output timelines. The centers can extend
    // past a boundary, but their support is clipped to both timelines.
    const center = Math.round((frames * k) / intervals)
    const expected = Math.round((n * k) / intervals) - center
    const origin = start + center
    let support = half
    if (k === intervals) {
      // The exact end need not be phase-aligned. Restrict its influence to
      // the tail, leaving at least half of this final window overlapping.
      support = Math.min(half, 2 * Math.max(maxHop, Math.abs(expected - lag)))
      lag = expected
    } else if (k > 0) {
      const remaining = (intervals - k) * limit
      const low = Math.max(expected - radius, lag - limit, n - frames - remaining)
      const high = Math.min(expected + radius, lag + limit, n - frames + remaining)
      lag = match(search, origin + lag, origin + expected, origin + low, origin + high) - origin
    }
    const source = origin + lag
    const left = Math.min(support, source - start, center)
    const right = Math.min(support, end - source, frames - center)
    yield { input: source - left, output: center - left, size: left + right, center, support }
  }
}

function overlapAdd(channels, rate, start, end, frames) {
  const fade = Math.round(rate * 0.003)
  const plan = grains(channels, rate, start, end, frames)
  let next = plan.next().value
  const half = halfWindow(rate)
  const window = Float32Array.from(
    { length: half * 2 },
    (_, i) => Math.sin((Math.PI * (i + 0.5)) / (2 * half)) ** 2,
  )
  const active = []
  const edge = Math.round(rate * 0.01)
  return (output, offset, first, n) => {
    // Clipped windows can begin out of order. Gather all centers whose
    // left half could reach this block, retaining overlaps across blocks.
    while (next && next.center < first + n + half) {
      active.push(next)
      next = plan.next().value
    }
    const weights = new Float32Array(n)
    for (let k = active.length - 1; k >= 0; k--) {
      const grain = active[k]
      const from = Math.max(first, grain.output),
        to = Math.min(first + n, grain.output + grain.size)
      const anchor = grain.center === 0 || grain.center === frames
      for (let frame = from; frame < to; frame++) {
        const pos = grain.input + frame - grain.output
        const index = half + Math.round(((frame - grain.center) * half) / grain.support)
        let w = window[index]
        if (!anchor) {
          // Fade cuts in the source and hand the outermost samples to the
          // two anchors so a short attack at either end stays audible.
          const mix = Math.min(1, frame / edge, (frames - 1 - frame) / edge)
          w *= Math.min(1, (pos - start) / fade, (end - 1 - pos) / fade) * mix * mix * mix * mix
        }
        const i = offset + frame - first
        weights[frame - first] += w
        output[0][i] += channels[0][pos] * w
        if (channels[1]) output[1][i] += channels[1][pos] * w
      }
      if (grain.output + grain.size <= first + n) active.splice(k, 1)
    }
    for (let i = 0; i < n; i++) {
      const gain = 1 / weights[i]
      output[0][offset + i] *= gain
      if (output[1]) output[1][offset + i] *= gain
    }
  }
}

// An offset or a sustained note on the opposite side must not hide an
// attack. Measure local AC energy separately in each channel. Subtract the
// first sample before computing variance to keep very quiet inputs stable.
function analyzeActivity(input, rate, start, end) {
  const candidates = []
  const bin = Math.round(rate * 0.001)
  const count = Math.ceil((end - start) / bin)
  const energy = new Float32Array(count)
  const context = Math.round(halfWindow(rate) / bin)
  const peak = new Float32Array(Math.ceil(count / context) + 2)
  const floor = new Float32Array(peak.length).fill(Infinity)
  const gap = Math.ceil((rate * 0.02) / bin)
  let tilePeak = 0,
    previous = null,
    steady = true
  for (let i = 0; i < count; i++) {
    // Include the preceding sample to catch a step exactly on a bin edge.
    const pos = start + i * bin
    const from = Math.max(start, pos - 1),
      to = Math.min(end, pos + bin)
    let sum = 0,
      squares = 0
    for (let j = from; j < to; j++) {
      const x = input[j] - input[from]
      sum += x
      squares += x * x
    }
    const power = Math.max(0, squares - (sum * sum) / (to - from))
    energy[i] = power
    const group = 1 + Math.floor(i / context)
    peak[group] = Math.max(peak[group], power)
    const k = i % context
    if (k % gap === 0) tilePeak = 0
    tilePeak = Math.max(tilePeak, power)
    if ((k + 1) % gap === 0) {
      floor[group] = Math.min(floor[group], tilePeak)
      // A change of more than 12 dB between tiles calls for the shorter
      // analysis window, even when the attack is embedded in a full mix.
      if (previous !== null && Math.max(previous, tilePeak) > 16 * Math.min(previous, tilePeak))
        steady = false
      previous = tilePeak
    }
  }
  let first = -1,
    last = -1,
    prior = 0
  for (let i = 0; i <= count; i++) {
    const group = 1 + Math.floor(i / context)
    if (i < count) {
      // Estimate the local floor from the quietest complete 20 ms tile.
      // Keep the gate 14–24 dB below the local maximum so low-level
      // sustained music alone never qualifies as a series of attacks.
      const top = Math.max(peak[group - 1], peak[group], peak[group + 1])
      const ambient = Math.min(floor[group - 1], floor[group], floor[group + 1])
      if (energy[i] <= Math.max(0.004 * top, Math.min(0.04 * top, 2 * ambient))) continue
    }
    if (first >= 0 && (i === count || i - last >= gap)) {
      if (last - first <= context) {
        const from = prior === 0 ? start : start + Math.floor(((prior + first) * bin) / 2)
        const to = i === count ? end : start + Math.floor(((last + i) * bin) / 2)
        // Cover the parts of an attack that fell below the local gate.
        const margin = Math.min(Math.floor(gap / 2), 1 + Math.ceil((last - first) / 10)) * bin
        const a = Math.max(start, start + first * bin - margin)
        const b = Math.min(end, start + last * bin + margin)
        candidates.push({
          from,
          to,
          a,
          b,
          firstActive: start + first * bin,
          lastActive: Math.min(end, start + last * bin),
        })
      }
      prior = last
      first = -1
    }
    if (first < 0) first = i
    last = i + 1
  }
  return { candidates, steady }
}

function attacks(input, rate, start, end, frames) {
  const project = (pos) => Math.round(((pos - start) * frames) / (end - start))
  const hits = []
  const { candidates, steady } = analyzeActivity(input, rate, start, end)
  for (const { from, to, a, b, firstActive, lastActive } of candidates) {
    const begin = project(from),
      finish = project(to)
    const duration = b - a
    if (to - from <= duration || finish - begin < duration) continue
    const edge = Math.round(rate * 0.02)
    const anchor =
      firstActive - start < edge
        ? firstActive
        : end - lastActive < edge
          ? lastActive
          : Math.round((firstActive + lastActive) / 2)
    const onset = Math.max(begin, Math.min(finish - duration, project(anchor) - (anchor - a)))
    const before = input[a > start ? a - 1 : b]
    const after = input[b < end ? b : a - 1]
    hits.push({ a, b, onset, duration, before, after })
  }
  return { hits, steady: steady && !hits.length }
}

function background(input, hits, start, end, rate) {
  const constant = input[hits[0]?.a === start ? hits[0].b : start]
  let i = start
  for (const h of hits) {
    while (i < h.a && input[i] === constant) i++
    if (i < h.a) break
    i = h.b
  }
  while (i < end && input[i] === constant) i++
  if (i === end) return { constant }
  if (!hits.length) return { read: (index) => input[index] }
  // Bridge a masked hit with a matching period of the underlying note
  // when available. Stay within this selection and outside adjacent hits.
  for (let j = 0; j < hits.length; j++) {
    const h = hits[j]
    const left = h.a - (hits[j - 1]?.b ?? start)
    const right = (hits[j + 1]?.a ?? end) - h.b
    if (Math.max(left, right) < h.duration + 2 * Math.ceil(rate * 0.04)) continue
    const dir = left > right ? -1 : 1
    const edge = dir < 0 ? h.a - 1 : h.b
    h.shift = dir * continuation((i) => input[i], edge, dir, rate, h.duration)
  }
  // A moving cursor also handles reflected frame edges, without allocating
  // a second copy of the recording or hard-cutting the entire background.
  let cursor = 0
  return {
    read(index) {
      while (cursor > 0 && index < hits[cursor - 1].b) cursor--
      while (cursor < hits.length && index >= hits[cursor].b) cursor++
      const h = hits[cursor]
      if (!h || index < h.a) return input[index]
      if (h.shift) return input[index + h.shift]
      return h.before + ((h.after - h.before) * (index - h.a + 1)) / (h.duration + 1)
    },
  }
}

function stretchMusic(channels, rate, start, end, frames, fade) {
  const activity = channels.map((input) => attacks(input, rate, start, end, frames))
  const hits = activity.map((a) => a.hits)
  const beds = channels.map((input, i) => background(input, hits[i], start, end, rate))
  const active = beds.flatMap((bed, i) => (bed.read ? [i] : []))
  const readers = active.map((i) => beds[i].read)
  const spectral =
    readers.length &&
    vocoder(
      end - start,
      frames,
      rate,
      activity.every((a) => a.steady),
    )
  let render
  if (spectral) render = spectral(readers, start, end, frames, rate)
  else if (readers.length) {
    const short = readers.map((read) => {
      const data = Float32Array.from({ length: end - start }, (_, i) => read(start + i))
      return overlapAdd([data], rate, 0, data.length, frames)
    })
    render = (output, offset, first, n) => short.forEach((r, i) => r([output[i]], offset, first, n))
  }
  const cursors = channels.map(() => 0)
  const ramp = Math.round(rate * 0.001)
  return (output, offset, first, n) => {
    if (render)
      render(
        active.map((i) => output[i]),
        offset,
        first,
        n,
      )
    for (let c = 0; c < channels.length; c++) {
      const dst = output[c]
      if (!beds[c].read) dst.fill(beds[c].constant, offset, offset + n)
      const list = hits[c]
      while (cursors[c] < list.length && list[cursors[c]].onset + list[cursors[c]].duration <= first)
        cursors[c]++
      for (let j = cursors[c]; j < list.length && list[j].onset < first + n; j++) {
        const { a, b, onset, duration, shift } = list[j]
        const limit = Math.min(first + n, onset + duration)
        for (let i = Math.max(first, onset); i < limit; i++) {
          const index = offset + i - first
          const src = a + i - onset
          const w = Math.min(1, a === start ? 1 : (src - a) / ramp, b === end ? 1 : (b - 1 - src) / ramp)
          const base = shift ? channels[c][src + shift] : dst[index]
          dst[index] += w * (channels[c][src] - base)
        }
      }
    }
    // Phase rotation can make previously separated peaks coincide. Apply a
    // stereo-linked soft knee only above 95% of full scale, before the mixer.
    for (let i = 0; i < n; i++) {
      const frame = first + i,
        index = offset + i
      let gain = Math.min(1, frame / fade, (frames - 1 - frame) / fade)
      const peak = Math.max(Math.abs(output[0][index]), Math.abs(output[1]?.[index] ?? 0))
      if (peak > 0.95) gain *= (0.95 + 0.05 * Math.tanh((peak - 0.95) / 0.05)) / peak
      for (const dst of output) dst[index] = gain === 0 ? 0 : dst[index] * gain
    }
  }
}

// Varispeed playback and native-speed passthrough.
function resample(channels, start, end, ratio, fade, frames) {
  return (output, offset, first, n) => {
    for (let i = 0; i < n; i++) {
      const frame = first + i
      const gain = Math.min(1, frame / fade, (frames - 1 - frame) / fade)
      const x = start + frame * ratio
      const k = Math.min(Math.floor(x), end - 1)
      for (let c = 0; c < channels.length; c++) {
        const src = channels[c]
        const a = src[k] ?? 0
        const sample = a + ((src[Math.min(k + 1, end - 1)] ?? 0) - a) * (x - Math.floor(x))
        output[c][offset + i] = sample * gain
      }
    }
  }
}

function musician(channels, rate, step, t, pitch) {
  const start = Math.min(channels[0].length - 1, Math.round(t.seek * rate))
  const end = Math.min(channels[0].length, Math.round(step.b * rate))
  const fade = Math.max(1, Math.round(rate * 0.003))
  if (pitch && t.ratio !== 1 && end - start >= Math.round(rate * 0.04)) {
    return stretchMusic(channels, rate, start, end, t.music, fade)
  }
  return resample(channels, start, end, t.ratio, fade, t.music)
}
function clicks(out, base, start, stop, origin, beat, rate, meter, firstIndex) {
  const tail = Math.ceil(0.04 * rate)
  const from = Math.max(base, start)
  const to = Math.min(base + out.length, stop)
  if (to <= from) return
  const first = Math.max(firstIndex, Math.floor((from - origin - tail) / beat))
  for (let i = first; ; i++) {
    const tick = Math.round(origin + i * beat)
    if (tick >= to) break
    if (tick < start) continue
    const accent = i % meter === 0
    const freq = accent ? 1480 : 980
    for (let j = Math.max(tick, from); j < Math.min(to, tick + tail); j++) {
      const t = (j - tick) / rate
      out[j - base] += (accent ? 0.78 : 0.51) * Math.sin(t * freq * 2 * Math.PI) * Math.exp(-125 * t)
    }
  }
}

// A pass already on the audio clock owns its lead-in. Tempo taps can
// replace the music click grid without moving any pre-scheduled music.
export function clickBlock(info, p, rate) {
  const { gap, count, pos, length, total, beat, ratio, seek } = info
  const head = gap + count
  const tick = new Float32Array(length + (info.guard ?? 0))
  if (p.count) clicks(tick, pos, gap, head, gap, beat, rate, p.count, 0)
  if (p.click) {
    const origin = head + ((p.offset - seek) * rate) / ratio
    clicks(tick, pos, head, total, origin, (rate * 60) / (p.bpm * ratio), rate, p.meter, -Infinity)
  }
  return tick
}

// Yield bounded chunks so long queues use the same working memory as a loop.
// pos counts rendered samples, including the lead-in, within this pass.
export function* blocks(
  channels,
  rate,
  p,
  steps,
  repeat = false,
  chunkSize = Math.round(2 * rate),
  upsample = false,
) {
  let pass = 0
  do {
    const step = { ...steps[pass % steps.length] }
    if (repeat && pass) delete step.seek
    const t = timing(step, p, rate, pass === 0)
    const head = t.gap + t.count
    const render = musician(channels, rate, step, t, p.pitch)
    let carry
    for (let pos = 0; pos < t.total; pos += chunkSize) {
      const length = Math.min(chunkSize, t.total - pos)
      // Live upsampling needs the first frame of the next block as a
      // right-hand interpolation point. It never extends the play interval.
      const guard = upsample && pos + length < t.total ? 1 : 0
      const music = channels.map(() => new Float32Array(length + guard))
      if (carry) music.forEach((samples, c) => (samples[0] = carry[c]))
      const start = Math.max(pos + (carry ? 1 : 0), head)
      const stop = pos + length + guard
      if (start < stop) render(music, start - pos, start - head, stop - start)
      carry = guard ? music.map((channel) => channel[length]) : null
      const info = { step, pass, pos, length, guard, bpm: p.bpm, ...t }
      yield { music, tick: clickBlock(info, p, rate), info }
    }
    pass++
  } while (repeat || pass < steps.length)
}

export function wavHeader(rate, channelCount, frameCount) {
  const length = frameCount * channelCount * 2
  if (length > wavLimit)
    throw Error('WAV exceeds 96 MiB. Shorten the loop or reduce the queue or repeats.')
  const view = new DataView(new ArrayBuffer(44 + length))
  function ascii(offset, s) {
    Array.from(s).forEach((ch, i) => view.setUint8(offset + i, ch.charCodeAt(0)))
  }
  ascii(0, 'RIFF')
  view.setUint32(4, length + 36, true)
  ascii(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channelCount, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * channelCount * 2, true)
  view.setUint16(32, channelCount * 2, true)
  view.setUint16(34, 16, true)
  ascii(36, 'data')
  view.setUint32(40, length, true)
  return view
}
export function renderWav(channels, rate, p, steps, progress = () => {}) {
  if (!steps.length) throw Error('Select a section first.')
  const total = frames(steps, p, rate)
  const view = wavHeader(rate, channels.length, total)
  let byte = 44
  for (const { music, tick } of blocks(channels, rate, p, steps)) {
    for (let i = 0; i < tick.length; i++) {
      for (const channel of music) {
        const x = (channel[i] * p.volume + tick[i] * p.clickVolume) / 100
        view.setInt16(byte, Math.round(Math.max(-1, Math.min(1, x)) * 32767), true)
        byte += 2
      }
    }
    progress((byte - 44) / (view.byteLength - 44))
  }
  return view.buffer
}
