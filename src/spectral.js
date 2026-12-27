// Find a matching stretch of signal one or more periods inside the
// selection. A quiet or non-periodic edge falls back to reflection.
// The caller guarantees minLag plus two search spans are available.
export function continuation(read, edge, dir, rate, minLag) {
  const span = Math.ceil(rate * 0.04)
  const segment = Float32Array.from({ length: minLag + 2 * span }, (_, i) => read(edge + dir * i))
  let sum = 0,
    squares = 0,
    count = 0
  for (let i = 0; i < span; i += 7) {
    sum += segment[i]
    squares += segment[i] * segment[i]
    count++
  }
  // Reject an extension whose error exceeds 4% of the local AC energy.
  let best = 0,
    error = 0.04 * (squares - (sum * sum) / count)
  if (error <= 0) return 0
  for (let lag = minLag; lag <= minLag + span; lag++) {
    let diff = 0
    for (let j = 0; j < span && diff < error; j += 7) {
      const d = segment[j] - segment[j + lag]
      diff += d * d
    }
    if (diff < error) {
      error = diff
      best = lag
    }
  }
  return best
}

// Identity phase locking for sustained passages. Use one audio clock and
// advance each spectral peak at its measured frequency. A single time shift
// cannot in general keep all the notes of a chord in phase.
const tau = 2 * Math.PI
function makeVocoder(size) {
  const half = size / 2,
    hop = size / 8,
    mask = size - 1
  const cos = Float64Array.from({ length: size }, (_, k) => Math.cos((tau * k) / size))
  const hann = Float64Array.from(cos, (x) => 0.5 - 0.5 * x)
  const reverse = new Uint16Array(size)
  for (let i = 1; i < size; i++) reverse[i] = (reverse[i >> 1] >> 1) | ((i & 1) * half)

  // In-place radix-2 FFT. The inverse scaling is applied during overlap-add.
  function transform(x, y, inverse) {
    for (let i = 0; i < size; i++) {
      const j = reverse[i]
      if (i < j) {
        const a = x[j],
          b = y[j]
        x[j] = x[i]
        y[j] = y[i]
        x[i] = a
        y[i] = b
      }
    }
    for (let span = 1; span < size; span *= 2) {
      const step = half / span
      for (let left = 0; left < size; left += span * 2) {
        for (let j = left, w = 0; j < left + span; j++, w += step) {
          const k = j + span,
            c = cos[w],
            s = inverse ? -cos[w + size / 4] : cos[w + size / 4]
          const a = x[k] * c - y[k] * s,
            b = x[k] * s + y[k] * c
          x[k] = x[j] - a
          y[k] = y[j] - b
          x[j] += a
          y[j] += b
        }
      }
    }
  }

  function spectrum(read, start, end, rate) {
    return {
      read,
      left: continuation(read, start, 1, rate, half),
      right: continuation(read, end - 1, -1, rate, half),
      x: new Float64Array(size),
      y: new Float64Array(size),
      power: new Float64Array(half + 1),
      peaks: new Uint16Array(half + 1),
      isPeak: new Uint8Array(half + 1),
      count: 0,
      oldX: new Float64Array(half + 1),
      oldY: new Float64Array(half + 1),
      rotation: new Float64Array(half + 1),
      next: new Float64Array(half + 1),
      ring: new Float64Array(size),
    }
  }

  function analyze(s, origin, start, end) {
    const { x, y, power, peaks, isPeak } = s
    // No samples outside A and B enter the spectrum.
    y.fill(0)
    for (let k = 0; k < size; k++) {
      let i = origin - half + k
      if (i < start) i = s.left ? i + s.left : 2 * start - i - 1
      if (i >= end) i = s.right ? i - s.right : 2 * end - i - 1
      x[k] = hann[k] * s.read(i)
    }
    transform(x, y, false)
    let largest = 0
    for (let k = 0; k <= half; k++) {
      power[k] = x[k] * x[k] + y[k] * y[k]
      largest = Math.max(largest, power[k])
    }
    s.count = 0
    isPeak.fill(0)
    for (let k = 0; k <= half; k++) {
      if (
        power[k] >= largest * 1e-9 &&
        (k === 0 || power[k] > power[k - 1]) &&
        (k === half || power[k] >= power[k + 1])
      ) {
        peaks[s.count++] = k
        isPeak[k] = 1
      }
    }
  }

  function advancePeaks(s, other, advance) {
    for (let j = 0; j < s.count; j++) {
      const k = s.peaks[j]
      if (!advance || k === 0 || k === half) {
        s.next[k] = 0
        continue
      }
      // The phase of X(t) * conjugate(X(t-1)) is the change since the
      // previous frame, modulo one cycle. Sum the cross-spectra at shared
      // peaks to keep the stereo phase difference. Other peaks move freely.
      let real = s.x[k] * s.oldX[k] + s.y[k] * s.oldY[k]
      let imag = s.y[k] * s.oldX[k] - s.x[k] * s.oldY[k]
      let prior = s.rotation[k]
      if (other?.isPeak[k]) {
        const r = other.x[k] * other.oldX[k] + other.y[k] * other.oldY[k]
        const i = other.y[k] * other.oldX[k] - other.x[k] * other.oldY[k]
        // Two close notes may share a bin. Link only if their phase advances
        // agree to within one hundredth of the bin width. The cross/dot
        // ratio is the tangent of the angular difference.
        const dot = real * r + imag * i
        if (dot > 0 && Math.abs(real * i - imag * r) < (dot * tau * advance) / (100 * size)) {
          real += r
          imag += i
          if (other.power[k] > s.power[k]) prior = other.rotation[k]
        }
      }
      const delta = Math.atan2(imag, real)
      const omega = (delta + tau * Math.round((k * advance) / size - delta / tau)) / advance
      s.next[k] = (prior + omega * (hop - advance)) % tau
    }
  }

  function synthesize(s, center, frames) {
    const { x, y, oldX, oldY, rotation, peaks } = s
    // Apply each peak's rotation to its neighbors, retaining their phase
    // relationships. Recover the negative frequencies by conjugate symmetry.
    for (let j = 0, lo = 0; j < s.count; j++) {
      const k = peaks[j],
        hi = j + 1 < s.count ? (k + peaks[j + 1]) >> 1 : half
      const phase = s.next[k],
        re = Math.cos(phase),
        im = Math.sin(phase)
      for (; lo <= hi; lo++) {
        const a = x[lo],
          b = y[lo]
        oldX[lo] = a
        oldY[lo] = b
        rotation[lo] = phase
        x[lo] = a * re - b * im
        y[lo] = a * im + b * re
      }
    }
    for (let k = 1; k < half; k++) {
      x[size - k] = x[k]
      y[size - k] = -y[k]
    }
    y[0] = y[half] = 0
    transform(x, y, true)
    const begin = Math.max(0, center - half)
    const stop = Math.min(frames, center + half)
    for (let i = begin; i < stop; i++) {
      const k = i - center + half
      s.ring[i & mask] += (x[k] * hann[k]) / size
    }
  }

  return function spectral(readers, start, end, frames, rate) {
    const channels = readers.map((read) => spectrum(read, start, end, rate))
    const weights = new Float64Array(size)
    let center = 0,
      previous = start
    function window() {
      const origin = start + Math.round((center * (end - start)) / frames)
      for (const s of channels) analyze(s, origin, start, end)
      for (let c = 0; c < channels.length; c++)
        advancePeaks(channels[c], channels[1 - c], origin - previous)
      for (const s of channels) synthesize(s, center, frames)
      const stop = Math.min(frames, center + half)
      for (let i = Math.max(0, center - half); i < stop; i++) {
        const w = hann[i - center + half]
        weights[i & mask] += w * w
      }
      previous = origin
      center += hop
    }
    // Retain only one FFT window per channel, even for multi-minute files.
    return (output, offset, first, n) => {
      for (let i = 0; i < n; i++) {
        const frame = first + i
        while (center <= frame + half && center <= frames) window()
        const slot = frame & mask
        for (let c = 0; c < channels.length; c++) {
          output[c][offset + i] = channels[c].ring[slot] / weights[slot]
          channels[c].ring[slot] = 0
        }
        weights[slot] = 0
      }
    }
  }
}

// Select once per passage to avoid changes in timbre between worker blocks.
// Long, steady tones benefit from twice the frequency resolution. Rapid
// changes need a shorter window to limit pre-echo. Very short selections
// do not provide the context needed to estimate phase at the boundaries.
const engines = new Map()
export function vocoder(samples, frames, rate, steady) {
  const size = steady && Math.min(samples, frames) >= rate * 0.5 ? 16384 : 8192
  if (samples < Math.max(size / 2 + 2 * Math.ceil(rate * 0.04), rate * 0.23) || frames < rate * 0.15)
    return null
  if (!engines.has(size)) engines.set(size, makeVocoder(size))
  return engines.get(size)
}
