// Dusk Runner • 20 bars at 96 BPM. Original score and instruments for Riffstairs.
// All noise, voicing, panning and short room reflections are deterministic.
export function synthesize() {
  const rate = 32000,
    beat = 0.625,
    size = 50 * rate
  const left = new Float32Array(size),
    right = new Float32Array(size)
  const tau = Math.PI * 2
  let seed = 16807
  function noise() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 2147483648 - 1
  }
  function put(at, seconds, pan, amp, voice) {
    const first = Math.round(at * beat * rate)
    const n = Math.min(size - first, Math.round(seconds * rate))
    const l = amp * Math.sqrt(1 - pan),
      r = amp * Math.sqrt(1 + pan)
    for (let i = 0; i < n; i++) {
      const sample = voice(i / rate) * Math.min(1, (n - 1 - i) / 250)
      left[first + i] += l * sample
      right[first + i] += r * sample
    }
  }
  function note(at, pitch, duration, amp, kind, pan = 0) {
    const omega = tau * 440 * 2 ** ((pitch - 69) / 12)
    const length = duration * beat
    const decay = [3, 2.5, 1.8][kind]
    put(at, length + 0.075, pan, amp, (t) => {
      const x = t * omega
      const env = (1 - Math.exp(-t * 220)) * Math.exp(-decay * t - Math.max(0, t - length) * 55)
      if (kind === 0)
        return env * (Math.sin(x + 0.9 * Math.exp(-5 * t) * Math.sin(x * 2)) + 0.13 * Math.sin(x * 3.01))
      if (kind === 1)
        return env * (Math.sin(x) + 0.38 * Math.sin(x * 2) + 0.15 * Math.sin(x * 3) * Math.exp(-10 * t))
      const bend = 0.33 * Math.sin(t * 32) * Math.min(1, t * 2)
      return (
        env *
        (Math.sin(x + bend + 0.5 * Math.sin(x * 2) * Math.exp(-9 * t)) +
          0.21 * Math.sin(x * 2.003 + bend))
      )
    })
  }
  function kit(at, type, amp) {
    let prev = 0
    if (type === 'kick')
      put(
        at,
        0.4,
        0,
        amp,
        (t) =>
          Math.exp(-10 * t) * Math.sin(tau * (49 * t + 2.9 * (1 - Math.exp(-42 * t)))) +
          0.3 * noise() * Math.exp(-350 * t),
      )
    if (type === 'snare')
      put(
        at,
        0.29,
        0.07,
        amp,
        (t) => 0.66 * noise() * Math.exp(-18 * t) + Math.sin(tau * 187 * t) * Math.exp(-29 * t),
      )
    if (type === 'hat')
      put(at, 0.12, -0.28, amp, (t) => {
        const n = noise(),
          value = n - prev
        prev = n
        return value * Math.exp(-46 * t)
      })
  }
  const chords = [
    [38, 53, 57, 60, 64],
    [34, 53, 57, 60, 62],
    [41, 52, 55, 57, 60],
    [36, 52, 55, 58, 62],
    [31, 50, 53, 58, 62],
    [33, 52, 55, 58, 61],
  ]
  const chart = [0, 1, 2, 3, 0, 1, 2, 3, 4, 0, 1, 5, 0, 1, 2, 3, 4, 5, 0, 0]
  const melody = [
    [69, 72, 74, 77, 76, 72, 69],
    [65, 69, 72, 74, 72, 69, 65],
    [64, 67, 69, 72, 76, 74, 72],
    [67, 70, 72, 76, 74, 70, 67],
    [67, 70, 74, 77, 79, 77, 74],
    [69, 73, 76, 79, 82, 79, 73],
  ]
  chart.forEach((id, bar) => {
    const at = bar * 4,
      [root, ...voicing] = chords[id]
    const intro = bar < 4,
      bridge = bar >= 8 && bar < 12,
      solo = bar >= 12 && bar < 18,
      end = bar === 19
    const stabs = end ? [0] : intro ? [0, 2.5] : bridge ? [0, 1.75, 3] : [0, 1.5, 2.5, 3.5]
    stabs.forEach((offset, j) =>
      voicing.forEach((pitch, k) =>
        note(
          at + offset + 0.012 * k,
          pitch,
          end ? 3.5 : j === 0 ? 1.4 : 0.42,
          j === 0 ? 0.104 : 0.073,
          0,
          (k - 1.5) * 0.27,
        ),
      ),
    )
    if (bar > 1 && !end) {
      const bass = bridge ? [0, 2, 3.5] : [0, 0.75, 1.5, 2.5, 3.25]
      bass.forEach((offset, j) =>
        note(at + offset, root + (j === 2 ? 12 : j === 3 ? 7 : 0), j === 0 ? 0.7 : 0.48, 0.32, 1),
      )
    }
    if (bar >= 2) kit(at, 'kick', 0.62)
    if (end) {
      note(at, root, 3.2, 0.34, 1)
      note(at, 74, 3, 0.18, 2)
      return
    }
    if (bar >= 3) {
      if (!bridge) kit(at + 1.5, 'kick', 0.42)
      kit(at + (bridge ? 2 : 2.5), 'kick', 0.53)
      if (solo) kit(at + 3.75, 'kick', 0.32)
      kit(at + 1, 'snare', 0.37)
      kit(at + 3, 'snare', 0.43)
      if (bar % 4 === 3) [3.5, 3.75].forEach((offset, j) => kit(at + offset, 'snare', 0.18 + j * 0.1))
    }
    if (bar > 0) for (let i = 0; i < 8; i++) kit(at + i * 0.5, 'hat', i % 2 ? 0.1 : 0.044)
    const rhythm = intro
      ? [0, 1.5, 2.5]
      : bridge
        ? [0.5, 1, 1.5, 2.75, 3]
        : solo
          ? [0, 0.5, 0.75, 1.5, 1.75, 2, 2.5, 3, 3.25, 3.5]
          : [0.5, 0.75, 1.5, 2.5, 3, 3.5]
    rhythm.forEach((offset, j) => {
      const line = melody[id]
      const pos = solo ? [0, 1, 2, 3, 2, 4, 5, 6, 2, 1][j] : intro ? j * 2 : j
      const pitch = line[pos] + (solo && bar % 2 ? 12 : 0)
      const duration = (rhythm[j + 1] ?? 4) - offset
      note(at + offset, pitch, duration * 0.81, intro ? 0.105 : 0.185, 2, 0.13)
      note(at + offset + 0.75, pitch, duration * 0.68, 0.036, 2, -0.56)
    })
  })
  let peak = 0.001
  for (let i = 0; i < size; i++) {
    const gain = Math.min(1, (size - 1 - i) / 24000)
    left[i] = Math.tanh((left[i] + (right[i - 2944] || 0) * 0.105) * 1.35) * gain
    right[i] = Math.tanh((right[i] + (left[i - 3871] || 0) * 0.12) * 1.35) * gain
    peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]))
  }
  for (let i = 0; i < size; i++) {
    left[i] *= 0.9 / peak
    right[i] *= 0.9 / peak
  }
  return { channels: [left, right], rate }
}
