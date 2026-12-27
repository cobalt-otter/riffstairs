import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blocks, renderWav } from '../src/audio.js'
import { initial } from '../src/model.js'
import { peakHz } from './spectrum.js'

const p = initial()
function tone(rate, duration, hz, level, phase = 0) {
  return Float32Array.from(
    { length: Math.round(rate * duration) },
    (_, i) => level * Math.sin((2 * Math.PI * i * hz) / rate + phase),
  )
}
function render(channels, rate, speed, chunk = 1709) {
  const length = channels[0].length
  const steps = [{ a: 0, b: length / rate, speed }]
  const output = channels.map(() => new Float32Array(Math.round((length * 100) / speed)))
  let pos = 0
  for (const { music } of blocks(channels, rate, p, steps, false, chunk)) {
    music.forEach((data, i) => output[i].set(data, pos))
    pos += music[0].length
  }
  assert.ok(Math.abs(pos - (length * 100) / speed) <= 0.500001)
  return output
}
function energy(samples) {
  return samples.reduce((sum, x) => sum + x * x, 0)
}
function cents(measured, expected) {
  return 1200 * Math.log2(measured / expected)
}
function assertNote(samples, rate, hz, level, speed) {
  const measured = peakHz(samples, rate)
  const rms = Math.sqrt(energy(samples) / samples.length)
  const label = JSON.stringify({ rate, hz, level, speed, measured, rms })
  assert.ok(Math.abs(cents(measured, hz)) < 8, label)
  assert.ok(rms > level * 0.55 && rms < level * 0.83, label)
}

for (const speed of [80, 90]) {
  test('a quieter 82.41 Hz note keeps its pitch beside a 55 Hz bass at ' + speed + '%', () => {
    const left = tone(44100, 1.5, 55, 0.6)
    const right = tone(44100, 1.5, 82.41, 0.45)
    const out = render([left, right], 44100, speed)
    assertNote(out[0], 44100, 55, 0.6, speed)
    assertNote(out[1], 44100, 82.41, 0.45, speed)
    const swapped = render([right, left], 44100, speed, 512)
    assert.deepEqual(swapped[0], out[1])
    assert.deepEqual(swapped[1], out[0])
  })
}

test('two different notes at unequal levels survive across the stereo field', () => {
  const hz = [40, 55, 82.41, 130.81, 220, 330]
  for (const [i, l] of hz.entries())
    for (const [j, r] of hz.entries()) {
      if (i === j) continue
      const rate = [32000, 44100, 48000][(i + j) % 3]
      const a = [0.6, 0.025, 0.21][i % 3],
        b = [0.05, 0.45, 0.21][j % 3]
      const pair = [tone(rate, 1.2, l, a, 0.3), tone(rate, 1.2, r, b, 1.4)]
      for (const speed of [40, 70, 80, 90, 110, 125, 150]) {
        const out = render(pair, rate, speed)
        assertNote(out[0], rate, l, a, speed)
        assertNote(out[1], rate, r, b, speed)
      }
    }
})
test('mirrored and polarity-reversed chords retain the stereo image', () => {
  const rate = 44100
  const chord = Float32Array.from({ length: rate * 1.5 }, (_, i) => {
    const t = i / rate
    return (
      0.18 * Math.sin(t * 2 * Math.PI * 55) +
      0.17 * Math.sin(t * 2 * Math.PI * 130.81) +
      0.12 * Math.sin(t * 2 * Math.PI * 220)
    )
  })
  for (const gain of [1, -1, 0.5, -0.31])
    for (const speed of [65, 110, 150]) {
      const [a, b] = render([chord, chord.map((v) => gain * v)], rate, speed)
      let residual = 0
      for (let i = 0; i < a.length; i++) residual += (b[i] - gain * a[i]) ** 2
      assert.ok(
        residual / energy(a) < 1e-8,
        JSON.stringify({ speed, gain, relative: residual / energy(a) }),
      )
    }
})
test('a dense stereo chord retains the constituent notes and relative levels', () => {
  const rate = 44100
  const notes = [55, 82.41, 130.81, 164.81, 196, 220, 261.63, 329.63, 440]
  const levels = [
    [0.19, 0.06, 0.16, 0.14, 0.07, 0.1, 0.05, 0.05, 0.04],
    [0.06, 0.22, 0.04, 0.08, 0.13, 0.06, 0.1, 0.16, 0.05],
  ]
  const pair = levels.map((side) =>
    Float32Array.from({ length: rate * 2 }, (_, i) =>
      notes.reduce(
        (sum, hz, j) => sum + side[j] * Math.sin((2 * Math.PI * hz * i) / rate + 0.37 * j),
        0,
      ),
    ),
  )
  for (const speed of [65, 80, 90, 110, 125, 150]) {
    const out = render(pair, rate, speed)
    out.forEach((channel, c) =>
      notes.forEach((hz, j) => {
        const low = (hz + (notes[j - 1] ?? 0)) / 2,
          high = (hz + (notes[j + 1] ?? 660)) / 2
        const measured = peakHz(channel, rate, low, high)
        const label = JSON.stringify({ hz, measured, c, speed })
        assert.ok(Math.abs(cents(measured, hz)) < 12, label)
        // Hann-windowed projection at the detected peak.
        let x = 0,
          y = 0
        for (let i = 0; i < channel.length; i++) {
          const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / channel.length)
          const a = (2 * Math.PI * measured * i) / rate
          x += w * channel[i] * Math.cos(a)
          y += w * channel[i] * Math.sin(a)
        }
        const level = (4 * Math.hypot(x, y)) / channel.length
        assert.ok(
          level > levels[c][j] * 0.65 && level < levels[c][j] * 1.35,
          label + ' amplitude ' + level,
        )
      }),
    )
  }
})

function attack(rate, at, dc, bed = 0) {
  const x = tone(rate, 1.5, 880, bed).map((v) => v + dc)
  for (let j = 0; j < Math.round(0.012 * rate); j++) {
    const t = j / rate
    x[at + j] += 0.6 * Math.sin(2 * Math.PI * 440 * t) * Math.sin((Math.PI * t) / 0.012) ** 2
  }
  return x
}
function assertHit(x, rate, at, speed, dc) {
  const center = Math.round(((at + 0.006 * rate) * 100) / speed)
  let peak = 0,
    power = 0
  for (
    let i = Math.max(0, center - Math.round(0.025 * rate));
    i < Math.min(x.length, center + Math.round(0.025 * rate));
    i++
  ) {
    peak = Math.max(peak, Math.abs(x[i] - dc))
    power += (x[i] - dc) ** 2
  }
  const expected = 0.6 ** 2 * 0.5 * 0.375 * 0.012 * rate
  assert.ok(
    peak > 0.54 && peak < 0.66 && power > expected * 0.88 && power < expected * 1.12,
    JSON.stringify({ rate, at, speed, dc, peak, power, expected }),
  )
}
test('positive and negative DC offsets do not cancel or multiply a tapered attack', () => {
  for (const dc of [0.005, -0.005, 0.02, -0.012])
    for (const at of [353, 32000, 65268])
      for (const speed of [80, 90, 105, 108, 110, 150]) {
        const [x] = render([attack(44100, at, dc)], 44100, speed)
        assertHit(x, 44100, at, speed, dc)
      }
})
test('a hard-panned hit and quiet pitched ambience keep independent levels and timing', () => {
  const rate = 44100
  for (const at of [353, 32500, 65268])
    for (const level of [0.002, 0.012, 0.04])
      for (const speed of [40, 80, 108, 110, 150]) {
        const [left, right] = render([attack(rate, at, 0.005), tone(rate, 1.5, 880, level)], rate, speed)
        assertHit(left, rate, at, speed, 0.005)
        assertNote(right, rate, 880, level, speed)
        // No gaps in the quieter channel around the attack.
        const center = Math.round(((at + 0.006 * rate) * 100) / speed)
        const section = right.subarray(
          Math.max(140, center - 1200),
          Math.min(right.length - 140, center + 1200),
        )
        assert.ok(Math.sqrt(energy(section) / section.length) > 0.54 * level)
      }
})
test('a quiet sustained note under a louder hit is not resampled with the gaps', () => {
  const rate = 44100
  for (const level of [0.001, 0.006, 0.015])
    for (const speed of [70, 90, 108, 125]) {
      const [out] = render([attack(rate, Math.round(rate * 0.7), 0.005, level)], rate, speed)
      assertHit(out, rate, Math.round(rate * 0.7), speed, 0.005)
      for (const segment of [out.subarray(0, rate * 0.44), out.subarray(-rate * 0.44)]) {
        const estimate = peakHz(
          segment.map((x) => x - 0.005),
          rate,
        )
        assert.ok(Math.abs(cents(estimate, 880)) < 8, 'bed shifted to ' + estimate + ' Hz')
      }
    }
})

test('nearby independent pitches in the same FFT bin stay distinct', () => {
  for (const speed of [40, 80, 125, 150]) {
    const [left, right] = render([tone(48000, 1.5, 40, 0.6), tone(48000, 1.5, 41.2, 0.2)], 48000, speed)
    assertNote(left, 48000, 40, 0.6, speed)
    assertNote(right, 48000, 41.2, 0.2, speed)
  }
})

test('a brief attack does not chop up a quiet continuous tone in its own channel', () => {
  const rate = 44100
  for (const hz of [55, 880])
    for (const speed of [40, 90, 110, 150]) {
      const at = Math.round(rate * 0.7)
      const x = attack(rate, at, 0.005)
      const bed = tone(rate, 1.5, hz, 0.01)
      for (let i = 0; i < x.length; i++) x[i] += bed[i]
      const [out] = render([x], rate, speed)
      assertHit(out, rate, at, speed, 0.005)
      const center = Math.round(((at + 0.006 * rate) * 100) / speed)
      for (const shift of [-0.09, -0.05, 0.03, 0.07]) {
        const start = center + Math.round(shift * rate)
        const segment = out.subarray(start, start + 882)
        const rms = Math.sqrt(energy(segment.map((v) => v - 0.005)) / segment.length)
        assert.ok(rms > 0.0055 && rms < 0.009, JSON.stringify({ speed, hz, shift, rms }))
      }
    }
})
test('pitch-locked music leaves headroom for the mixer even when chord peaks coincide', () => {
  const rate = 44100
  const x = Float32Array.from({ length: rate * 2 }, (_, i) => {
    const t = i / rate
    // Change chord under a regularly struck low drum.
    const local = t % 0.3125
    return Math.tanh(
      (0.5 * Math.sin(2 * Math.PI * (t < 1 ? 82 : 110) * t) +
        0.42 * Math.sin(2 * Math.PI * 329 * t) +
        0.68 * Math.exp(-15 * local) * Math.sin(2 * Math.PI * 61 * local)) *
        2.6,
    )
  })
  for (const speed of [40, 80, 125, 150]) {
    const [a, b] = render([x, x.map((v) => -v / 2)], rate, speed)
    assert.ok(a.every((v) => Math.abs(v) <= 1))
    assert.ok(b.every((v, i) => Math.abs(v + a[i] * 0.5) < 0.0001))
  }
})

test('a unipolar pulse aligned exactly to detector bins is still an attack', () => {
  const input = new Float32Array(48000).fill(0.005)
  input.fill(0.505, 480 * 48, 489 * 48)
  const [output] = render([input], 48000, 108)
  const event = output.subarray(19000, 24000)
  const strength = energy(event.map((x) => x - 0.005))
  assert.ok(Math.abs(strength - 108) < 0.1, 'pulse energy ' + strength)
})
test('the detector accounts for a steady low-level background in the same channel', () => {
  for (const speed of [80, 108, 110, 150])
    for (const at of [353, 32000, 65268]) {
      const [signal] = render([attack(44100, at, 0.005, 0.04)], 44100, speed)
      const center = Math.round(((at + 264) * 100) / speed)
      const part = signal.subarray(Math.max(0, center - 700), center + 700)
      assert.ok(
        part.some((v) => Math.abs(v) > 0.51),
        JSON.stringify({ speed, at }),
      )
      const clean = at < 60000 ? signal.subarray(-22050) : signal.subarray(0, 22050)
      assert.ok(Math.abs(peakHz(clean, 44100) - 880) < 0.4)
    }
})

test('sustained close bass harmonies on one side remain distinct', () => {
  const r = 44100
  const x = tone(r, 1.5, 55, 0.55).map((v, i) => v + 0.32 * Math.sin((2 * Math.PI * 65 * i) / r))
  for (const speed of [65, 80, 110, 125, 150]) {
    const [out] = render([x], r, speed)
    const low = peakHz(out, r, 40, 60),
      high = peakHz(out, r, 60, 90)
    assert.ok(
      Math.abs(low - 55) < 0.15 && Math.abs(high - 65) < 0.15,
      JSON.stringify({ speed, low, high }),
    )
  }
})
test('slowed plucks keep their energy near the intended onset', () => {
  const rate = 44100
  const input = new Float32Array(rate * 2)
  for (let i = 0; i < rate / 4; i++)
    input[i + rate] = 0.65 * Math.sin((2 * Math.PI * 330 * i) / rate) * Math.exp((-10 * i) / rate)
  for (const speed of [40, 80, 110, 150]) {
    const [out] = render([input], rate, speed)
    const pre = out.subarray(0, Math.floor(rate * (100 / speed - 0.04)))
    assert.ok(energy(pre) < 0.01 * energy(out), 'pre-echo at ' + speed + '%')
  }
})
