import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blocks, renderWav } from '../src/audio.js'
import { initial } from '../src/model.js'
import { peakHz, note } from './spectrum.js'

const settings = initial()
function attack(rate, width, hz, taper, phase = 0) {
  return Float32Array.from({ length: Math.round(width * rate) }, (_, i) => {
    const t = i / rate
    return (
      0.6 * Math.sin(2 * Math.PI * hz * t + phase) * (taper ? Math.sin((Math.PI * t) / width) ** 2 : 1)
    )
  })
}
function measure(data) {
  let peak = 0,
    energy = 0,
    center = 0
  for (let i = 0; i < data.length; i++) {
    const x = data[i]
    peak = Math.max(peak, Math.abs(x))
    energy += x * x
    center += i * x * x
  }
  return { peak, energy, center: center / energy }
}
function render(channels, rate, step, chunk = 997) {
  const n = Math.round(((step.b - (step.seek ?? step.a)) * rate) / (step.speed / 100))
  const out = channels.map(() => new Float32Array(n))
  let offset = 0
  for (const { music } of blocks(channels, rate, settings, [step], false, chunk)) {
    music.forEach((c, i) => out[i].set(c, offset))
    offset += music[0].length
  }
  assert.equal(offset, n)
  return out
}

for (const speed of [90, 105, 108, 110]) {
  test('a tapered 12 ms ending attack survives at ' + speed + '% with its original energy', () => {
    const rate = 44100
    const input = new Float32Array(66150)
    input.set(attack(rate, 0.012, 440, true), 65268)
    const step = { a: 0, b: 1.5, speed }
    const [output] = render([input], rate, step)
    const before = measure(input),
      after = measure(output)
    assert.ok(Math.abs(after.peak / before.peak - 1) < 0.01, JSON.stringify(after))
    assert.ok(Math.abs(after.energy / before.energy - 1) < 0.01, JSON.stringify(after))
    assert.ok(Math.abs(after.center - (before.center * 100) / speed) < 0.003 * rate)
    const pcm = new Int16Array(renderWav([input], rate, settings, [step]), 44)
    assert.equal(output.length, pcm.length)
    for (let i = 0; i < pcm.length; i++)
      assert.ok(pcm[i] === Math.round(((output[i] * 80) / 100) * 32767))
  })
}

test('sparse mono and stereo hits keep their shape across loop edges and multiple speeds', () => {
  for (const rate of [32000, 44100, 48000]) {
    for (const [width, hz] of [
      [0.002, 1300],
      [0.012, 440],
      [0.025, 177],
    ]) {
      for (const taper of [true, false]) {
        const hit = attack(rate, width, hz, taper, 0.42)
        const frameCount = Math.round(0.31 * rate),
          a = 0.037
        const base = Math.round(a * rate)
        for (const [i, at] of [
          0,
          0.004,
          0.02,
          0.084,
          0.149,
          0.211,
          0.31 - width - 0.032,
          0.31 - width - 0.007,
          0.31 - width,
        ].entries()) {
          const input = new Float32Array(base + frameCount + 32)
          const pos = Math.round(at * rate)
          input.set(hit, base + pos)
          // Loud adjacent audio must never be borrowed from outside the loop.
          input.fill(0.95, 0, base)
          input.fill(-0.95, base + frameCount)
          const channels =
            i % 3 === 0 ? [input] : [input.map((x) => (i % 3 === 1 ? -x * 0.4 : 0)), input]
          for (const speed of [40, 73, 90, 105, 108, 110, 125, 150]) {
            const step = { a, b: a + 0.31, speed }
            const output = render(channels, rate, step, 733)
            const before = measure(hit),
              after = measure(output.at(-1))
            const edge = Math.min(at, 0.31 - at - width) < 0.003
            const label = JSON.stringify({ rate, width, hz, taper, at, speed, before, after })
            // Every pass intentionally has a 3 ms click-prevention fade.
            assert.ok(after.peak / before.peak > (edge ? 0.23 : 0.83), label)
            assert.ok(after.energy / before.energy > (edge ? 0.06 : 0.75), label)
            assert.ok(after.energy / before.energy < 1.05, label)
            assert.ok(
              Math.abs(after.center - ((pos + before.center) * 100) / speed) < rate * (width + 0.002),
              label,
            )
            if (channels.length === 2)
              for (let j = 0; j < output[0].length; j++)
                assert.ok(Math.abs(output[0][j] + output[1][j] * (i % 3 === 1 ? 0.4 : 0)) < 1e-6)
          }
        }
      }
    }
  }
})

test('a quiet background, adjacent bass and a block boundary cannot cancel or duplicate a hit', () => {
  const rate = 44100
  const source = new Float32Array(rate * 6)
  source.set(note(rate, 1.2, 41.2, true))
  source.set(note(rate, 1.5, 55), rate * 3)
  // A noise floor under two isolated hits, one straddling the render boundary.
  for (let i = 0; i < source.length; i++) source[i] += 0.00005 * Math.sin(i * 1.3)
  const hit = attack(rate, 0.012, 440, true)
  for (const at of [2.154, 5.98]) source.set(hit, Math.round(rate * at))
  const step = { a: 0, b: 6, speed: 108 }
  const [out] = render([source], rate, step, 88200)
  assert.deepEqual(out, render([source], rate, step, 1123)[0])
  for (const at of [2.154, 5.98]) {
    const start = Math.round((rate * at) / 1.08)
    const isolated = out.subarray(start - rate * 0.1, start + rate * 0.1)
    assert.ok(Math.abs(measure(isolated).energy / measure(hit).energy - 1) < 0.02)
  }
  assert.ok(Math.abs(peakHz(out.subarray(0, rate), rate) - 41.2) < 0.2)
  assert.ok(Math.abs(peakHz(out.subarray(rate * 3, rate * 4), rate) - 55) < 0.2)
})

test('quiet room tone and longer isolated hits retain energy near the boundary', () => {
  for (const [rate, width, hz, noise] of [
    [44100, 0.012, 440, 0.003],
    [48000, 0.05, 440, 0.0001],
    [32000, 0.06, 211, 0],
  ]) {
    for (const taper of [true, false]) {
      const source = Float32Array.from({ length: rate / 2 }, (_, i) => noise * Math.sin(i * 0.39))
      const hit = attack(rate, width, hz, taper)
      source.set(hit, source.length - hit.length - Math.round(0.007 * rate))
      for (const speed of [40, 90, 108, 110, 150]) {
        const [out] = render([source], rate, { a: 0, b: 0.5, speed })
        const ratio = measure(out).energy / measure(hit).energy
        assert.ok(
          ratio > 0.96 && ratio < 1.04,
          JSON.stringify({ rate, speed, width, hz, noise, taper, ratio }),
        )
      }
    }
  }
})
test('unevenly spaced isolated hits stay on the projected timeline, including partial first passes', () => {
  const rate = 44100
  const source = new Float32Array(rate * 4)
  const hit = attack(rate, 0.012, 440, true)
  const times = [0.825, 1.08, 2.75, 2.99]
  for (const at of times) source.set(hit, Math.round(rate * at) - 264)
  for (const speed of [40, 80, 110, 150]) {
    const [out] = render([source], rate, { a: 0.1, seek: 0.35, b: 3.5, speed })
    const margin = Math.round(rate * 0.07)
    for (const at of times) {
      const target = Math.round(((at - 0.35) * rate * 100) / speed)
      const m = measure(out.subarray(target - margin, target + margin))
      assert.ok(
        Math.abs(m.center - margin) < 0.002 * rate,
        JSON.stringify({ speed, at, ms: ((m.center - margin) * 1000) / rate }),
      )
      assert.ok(Math.abs(m.energy / measure(hit).energy - 1) < 0.01)
    }
  }
})

test('a twelve-minute sparse project streams bounded blocks without dropping or repeating hits', () => {
  const rate = 32000
  const source = new Float32Array(720 * rate)
  const hit = attack(rate, 0.012, 440, true)
  for (let second = 0; second < 720; second++) source.set(hit, second * rate + 1234)
  let frames = 0,
    energy = 0
  for (const { music } of blocks([source], rate, settings, [{ a: 0, b: 720, speed: 40 }])) {
    assert.ok(music[0].length <= rate * 2)
    frames += music[0].length
    energy += measure(music[0]).energy
  }
  assert.equal(frames, 1800 * rate)
  assert.ok(Math.abs(energy / measure(hit).energy - 720) < 0.001)
})
