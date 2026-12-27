import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blocks, timing, frames, renderWav, wavHeader, grains } from '../src/audio.js'
import { initial, routine } from '../src/model.js'
import { synthesize } from '../src/demo.js'

const rate = 32000
const sine = Float32Array.from(
  { length: rate * 4 },
  (_, i) => 0.5 * Math.sin((440 * 2 * Math.PI * i) / rate),
)
const base = { a: 0.5, b: 3.5, speed: 50, index: 0, rep: 1 }
const collect = (data, key = 'music') =>
  Float32Array.from(Array.from(data, (x) => Array.from(key === 'music' ? x.music[0] : x.tick)).flat())
const frequency = (samples) => {
  let n = 0
  for (let i = 1; i < samples.length; i++) if (samples[i] > 0 && samples[i - 1] <= 0) n++
  return (n * rate) / samples.length
}

test('locked and varispeed playback keep duration while changing pitch differently', () => {
  for (const speed of [40, 50, 80, 100, 125, 150]) {
    for (const pitch of [true, false]) {
      const data = collect(blocks([sine], rate, { ...initial(), pitch }, [{ ...base, speed }]))
      assert.equal(data.length, Math.round((rate * 300) / speed))
      assert.ok(data.every(Number.isFinite))
      assert.equal(data[0], 0)
      assert.equal(Math.abs(data.at(-1)), 0)
      const hz = frequency(data.slice(rate / 5, -rate / 5))
      assert.ok(Math.abs(hz - (pitch ? 440 : (440 * speed) / 100)) < 3, 'frequency ' + hz)
    }
  }
})
test('WSOLA and clicks are sample-identical across arbitrary buffer splits', () => {
  const p = { ...initial(), bpm: 111, offset: 1.125, gap: 1, count: 2, click: true }
  const steps = [
    { ...base, speed: 78 },
    { ...base, speed: 103 },
  ]
  const build = (n) => Array.from(blocks([sine], rate, p, steps, false, n))
  const a = build(1031),
    b = build(90000)
  assert.deepEqual(collect(a), collect(b))
  assert.deepEqual(collect(a, 'tick'), collect(b, 'tick'))
})
test('count-in, downbeat, rest and tempo transitions have exact sample positions', () => {
  const p = { ...initial(), offset: 0.75, count: 2, gap: 1, click: true, bpm: 120 }
  const steps = [base, { ...base, speed: 100 }]
  assert.deepEqual(timing(base, p, rate, true), {
    ratio: 0.5,
    beat: rate,
    seek: 0.5,
    gap: 0,
    count: rate * 2,
    music: rate * 6,
    total: rate * 8,
  })
  assert.equal(frames(steps, p, rate), 12.5 * rate)
  const data = Array.from(blocks([sine], rate, p, steps))
  const music = collect(data),
    tick = collect(data, 'tick')
  assert.equal(tick.length, rate * 12.5)
  assert.equal(
    music.findIndex((x) => x !== 0),
    rate * 2 + 1,
  )
  for (const t of [
    0, 1, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5, 8.5, 9, 9.75, 10.25, 10.75, 11.25, 11.75, 12.25,
  ]) {
    assert.ok(tick[t * rate + 1] > 0)
  }
  assert.ok(!tick.slice(rate * 8, 8.5 * rate).some(Boolean))
  assert.ok(!tick.slice(2 * rate, 2.5 * rate).some(Boolean))
  assert.ok(tick[rate * 2.5 + 1] > tick[rate * 3.5 + 1])
})
test('first seek only shortens one pass of a repeating loop', () => {
  const iter = blocks([sine], rate, initial(), [{ ...base, b: 1.5, speed: 100, seek: 1 }], true)
  assert.equal(iter.next().value.info.music, rate * 0.5)
  assert.equal(iter.next().value.info.music, rate)
})
test('actual interleaved PCM output has declared sample count and obeys both gains', () => {
  const p = { ...initial(), pitch: false, click: true, count: 1, volume: 100, clickVolume: 0 }
  const wav = Buffer.from(renderWav([sine, new Float32Array(sine.length)], rate, p, [base]))
  const count = frames([base], p, rate)
  assert.equal(wav.length, 44 + count * 4)
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.toString('ascii', 8, 16), 'WAVEfmt ')
  assert.equal(wav.readUInt16LE(22), 2)
  assert.equal(wav.readUInt32LE(24), rate)
  assert.equal(wav.readUInt32LE(40), 4 * count)
  const pcm = new Int16Array(wav.buffer, wav.byteOffset + 44, count * 2)
  assert.ok(pcm.some((x) => x > 15000))
  assert.ok(!pcm.some((x, i) => i % 2 && x !== 0))
  const mute = new Int16Array(renderWav([sine], rate, { ...p, volume: 0 }, [base]), 44)
  assert.ok(!mute.some(Boolean))
  assert.throws(() => wavHeader(44100, 2, 30_000_000), /96 MiB/)
  assert.throws(() => renderWav([sine], rate, p, []))
})
test('demo has two distinct, bounded channels for the complete score', () => {
  const { channels, rate } = synthesize()
  assert.equal(channels.length, 2)
  assert.ok(channels.some((c) => c.some((x) => x > 0.7)))
  assert.ok(channels[0].some((v, i) => Math.abs(v - channels[1][i]) > 0.15))
  for (const c of channels) {
    assert.equal(c.length, 50 * rate)
    assert.ok(c.every((x) => Math.abs(x) <= 0.901))
  }
  const p = initial(),
    steps = routine(p)
  assert.equal(steps.length, 24)
  assert.ok(Math.abs(frames(steps, p, rate) / rate - 335.28) < 0.1)
})

test('locked playback carries a late burst through the final hop, including non-aligned stereo slices', () => {
  for (const [rate, offset] of [
    [44100, 0],
    [32000, 0.137],
  ]) {
    const n = Math.round(rate * (1 + offset))
    const late = Float32Array.from({ length: n + 300 }, (_, i) =>
      i >= n - 0.016 * rate && i < n - 0.004 * rate ? 0.6 * Math.sin((2 * Math.PI * 440 * i) / rate) : 0,
    )
    for (const speed of [125, 40, 78, 90, 150]) {
      const steps = [{ a: offset, b: 1 + offset, speed }]
      const live = collect(blocks([late], rate, initial(), steps, false, 1777))
      assert.equal(live.length, Math.round((rate * 100) / speed))
      assert.ok(
        live.slice(-Math.round(rate * 0.016)).some((x) => Math.abs(x) > 0.4),
        'lost ' + rate + ' Hz tail at ' + speed + '%',
      )
      const wav = new Int16Array(
        renderWav([new Float32Array(late.length), late], rate, initial(), steps),
        44,
      )
      assert.ok(!wav.some((v, i) => i % 2 === 0 && v))
      assert.ok(wav.some((v, i) => i % 2 === 1 && Math.abs(v) > 10000))
    }
  }
})

test('a burst anywhere in a silent selection reaches the output, including the last 60 ms', () => {
  const p = initial()
  let cases = 0,
    losses = 0,
    firstLoss
  // Independent fixtures keep another note from masking a missing transient.
  for (const rate of [32000, 44100, 48000]) {
    for (const stereo of [false, true]) {
      const a = 0.017,
        b = 0.264
      const samples = new Float32Array(Math.ceil((b + 0.02) * rate))
      const inputs = stereo ? [new Float32Array(samples.length), samples] : [samples]
      for (const speed of [40, 79, 125, 150]) {
        for (const width of [2, 12])
          for (let ms = 0; ms <= 247 - width; ms += ms < 175 ? 5 : 1) {
            const start = Math.round((a + ms / 1000) * rate)
            const n = Math.round((width / 1000) * rate)
            samples.fill(0)
            for (let i = 0; i < n; i++)
              samples[start + i] = 0.6 * Math.sin((2 * Math.PI * 440 * i) / rate)
            let peak = 0,
              length = 0
            for (const { music } of blocks(inputs, rate, p, [{ a, b, speed }], false, 1021)) {
              length += music[0].length
              for (const v of music.at(-1)) peak = Math.max(peak, Math.abs(v))
              if (stereo) assert.ok(!music[0].some(Boolean))
            }
            assert.equal(length, Math.round((0.247 * rate * 100) / speed))
            cases++
            if (!(peak > 0.06)) {
              losses++
              firstLoss ??= { rate, stereo, speed, width, ms, peak }
            }
          }
      }
    }
  }
  assert.equal(
    losses,
    0,
    losses + ' of ' + cases + ' missing or attenuated bursts, first ' + JSON.stringify(firstLoss),
  )
})

test('pitch lock preserves low and high notes and stereo phase through non-integer hop counts', () => {
  for (const rate of [32000, 44100, 48000]) {
    for (const hz of [82.41, 220, 880]) {
      const tone = Float32Array.from(
        { length: Math.ceil(rate * 1.618) },
        (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / rate),
      )
      const opposite = tone.map((x) => -x)
      for (const speed of [40, 67, 119, 150]) {
        const music = [
          ...blocks([tone, opposite], rate, initial(), [{ a: 0.015, b: 1.617, speed }], false, 1237),
        ]
        let crossings = 0,
          energy = 0,
          n = 0,
          previous = 0
        for (const {
          music: [a, b],
        } of music) {
          for (let i = 0; i < a.length; i++) {
            assert.ok(a[i] === -b[i])
            if (a[i] > 0 && previous <= 0) crossings++
            previous = a[i]
            energy += a[i] ** 2
            n++
          }
        }
        assert.ok(Math.abs(n - (1.602 * rate * 100) / speed) <= 0.500000001)
        const measured = (crossings * rate) / n
        assert.ok(
          Math.abs(measured - hz) < 2.5,
          rate + ' Hz at ' + speed + '% measured ' + measured + ' for ' + hz,
        )
        assert.ok(Math.sqrt(energy / n) > 0.22)
      }
    }
  }
})

test('source and output windows overlap from first sample to last at every locked speed', () => {
  for (const rate of [32000, 44100, 48000]) {
    for (const seconds of [0.0401, 0.12, 0.2437, 1.2]) {
      const start = Math.round(rate * 0.0051),
        end = start + Math.round(rate * seconds)
      // Deliberately change the best matching offset and reference channel.
      const channels = [85, 503].map((freq, c) =>
        Float32Array.from({ length: end + 16 }, (_, i) => {
          if (Math.floor(i / (rate * 0.053)) % 3 !== c) return 0
          return Math.sin((2 * Math.PI * freq * i) / rate + 0.17 * Math.sin(i * 0.02))
        }),
      )
      for (let speed = 40; speed <= 150; speed++) {
        if (speed === 100) continue
        const count = Math.round(((end - start) * 100) / speed)
        let inputThrough = start,
          outputThrough = 0
        for (const { input, output, size } of grains(channels, rate, start, end, count)) {
          assert.ok(input >= start && input + size <= end)
          assert.ok(output >= 0 && output + size <= count)
          // Merely touching at window edges would effectively mute a hit.
          // Require a substantial overlap on both timelines, including the tail.
          if (outputThrough === 0) {
            assert.equal(input, start)
            assert.equal(output, 0)
          } else {
            assert.ok(inputThrough - input >= size / 3)
            assert.ok(outputThrough - output >= size / 3)
          }
          inputThrough = input + size
          outputThrough = output + size
        }
        assert.equal(inputThrough, end)
        assert.equal(outputThrough, count)
      }
    }
  }
})

test('upsampling guards supply only the next frame, preserving the pass clock and stereo WAV', () => {
  const source = [sine, sine.map((v) => -v * 0.37)]
  const p = { ...initial(), click: true, bpm: 120, count: 1, gap: 1, offset: 0.495 }
  // Place joins in the click, in the count-in, at the start of music,
  // and immediately before a one-frame final block.
  const steps = [
    { ...base, speed: 100, b: 2.50003125 },
    { ...base, speed: 80 },
  ]
  const reference = new Int16Array(renderWav(source, rate, p, steps), 44)
  for (const chunk of [1031, 16000, 32000]) {
    let prev,
      frame = 0
    for (const block of blocks(source, rate, p, steps, false, chunk, true)) {
      const { info, music, tick } = block
      const last = info.pos + info.length === info.total
      const lanes = [...music, tick]
      for (const [c, lane] of lanes.entries()) {
        assert.equal(lane.length, info.length + (last ? 0 : 1))
        if (prev) assert.equal(lane[0], prev[c])
      }
      prev = last ? null : lanes.map((lane) => lane.at(-1))
      for (let i = 0; i < info.length; i++, frame++) {
        for (let c = 0; c < 2; c++) {
          const sample = (music[c][i] * p.volume + tick[i] * p.clickVolume) / 100
          assert.ok(reference[frame * 2 + c] === Math.round(sample * 32767))
        }
      }
    }
    assert.equal(frame * 2, reference.length)
    assert.equal(prev, null)
  }
})
