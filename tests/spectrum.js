// Independent measurement of the dominant spectral line. These synthetic
// fixtures have a fundamental below 2 kHz. Average to about 5 kHz, apply a
// Hann window and zero-pad for <0.05 Hz spacing across the entire spectrum.
// Default to the entire spectrum. For chords, search between neighboring notes.
export function peakHz(samples, rate, low = 0, high = Infinity) {
  const stride = Math.floor(rate / 5000)
  const n = Math.floor(samples.length / stride)
  const size = 2 ** Math.ceil(Math.log2(Math.max(n, rate / stride / 0.05)))
  const real = new Float64Array(size)
  const imag = new Float64Array(size)
  // Write the samples in bit-reversed order for the radix-2 FFT.
  for (let i = 0, j = 0; i < n; i++) {
    let sum = 0
    for (let k = 0; k < stride; k++) sum += samples[i * stride + k]
    real[j] = sum * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)))
    let bit = size >> 1
    while (j & bit) {
      j ^= bit
      bit >>= 1
    }
    j |= bit
  }
  for (let len = 2; len <= size; len *= 2) {
    const half = len / 2,
      angle = (-2 * Math.PI) / len
    const re = Math.cos(angle),
      im = Math.sin(angle)
    for (let i = 0; i < size; i += len) {
      let r = 1,
        s = 0
      for (let j = i; j < i + half; j++) {
        const k = j + half
        const a = real[k] * r - imag[k] * s,
          b = real[k] * s + imag[k] * r
        real[k] = real[j] - a
        imag[k] = imag[j] - b
        real[j] += a
        imag[j] += b
        const next = r * re - s * im
        s = r * im + s * re
        r = next
      }
    }
  }
  const power = (i) => real[i] ** 2 + imag[i] ** 2
  const spacing = rate / stride / size
  let best = Math.max(1, Math.ceil(low / spacing))
  const last = Math.min(size / 2, Math.floor(high / spacing))
  for (let i = best + 1; i < last; i++) if (power(i) > power(best)) best = i
  const [l, m, r] = [best - 1, best, best + 1].map(power)
  const delta = (0.5 * (l - r)) / (l - 2 * m + r)
  return ((best + delta) * rate) / stride / size
}

export function note(rate, seconds, hz, decay = false, phase = 0) {
  return Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => {
    const t = i / rate
    const a = t * hz * 2 * Math.PI + phase
    return decay
      ? 0.5 *
          Math.exp(-1.5 * t) *
          (Math.sin(a) + 0.42 * Math.sin(2 * a + 0.3) + 0.23 * Math.sin(3 * a + 0.9))
      : 0.6 * Math.sin(a)
  })
}
