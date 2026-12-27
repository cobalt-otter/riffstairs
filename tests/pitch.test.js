import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blocks, renderWav } from '../src/audio.js'
import { initial } from '../src/model.js'
import { peakHz, note } from './spectrum.js'

function check(rate, hz, seconds, speed, decay, limitCents, phase = 0) {
  const input = note(rate, seconds, hz, decay, phase)
  const step = { a: 0, b: seconds, speed }
  const count = Math.round((rate * seconds * 100) / speed)
  const output = new Float32Array(count)
  let offset = 0
  for (const { music } of blocks([input], rate, initial(), [step], false, 2017)) {
    output.set(music[0], offset)
    offset += music[0].length
  }
  assert.equal(offset, count)
  const measured = peakHz(output, rate)
  const cents = 1200 * Math.log2(measured / hz)
  assert.ok(
    Math.abs(cents) < limitCents,
    JSON.stringify({ rate, hz, seconds, speed, decay, measured, cents }),
  )
  return output
}
test('the independent spectrum scan resolves a detuned fundamental, including a decaying harmonic series', () => {
  for (const hz of [27.5, 41.2, 55, 60.65, 69.1, 110.23, 880.4, 1760]) {
    for (const decay of [false, true]) {
      const measured = peakHz(note(44100, 1.5, hz, decay), 44100)
      assert.ok(Math.abs(hz - measured) < 0.005, JSON.stringify({ hz, decay, measured }))
    }
  }
})
for (const [hz, seconds, speed] of [
  [55, 2.2, 110],
  [55, 2.5, 125],
  [41.2, 3, 150],
]) {
  test(
    'locked ' + hz + ' Hz at ' + speed + '% retains the bass line in scheduled blocks and PCM',
    () => {
      for (const decay of [false, true]) {
        const live = check(44100, hz, seconds, speed, decay, 5)
        const pcm = new Int16Array(
          renderWav([note(44100, seconds, hz, decay)], 44100, initial(), [{ a: 0, b: seconds, speed }]),
          44,
        )
        assert.equal(pcm.length, 88200)
        assert.ok(Math.abs(peakHz(pcm, 44100) - hz) < 0.15)
        for (let i = 0; i < pcm.length; i++)
          assert.ok(pcm[i] === Math.round(((live[i] * 80) / 100) * 32767))
      }
    },
  )
}
test('slow and fast playback retain fundamentals from piano A0 to A6', () => {
  const notes = [
    27.5, 30.87, 32.703, 36.71, 41.203, 49, 55, 61.74, 73.416, 82.41, 110, 220, 440, 880, 1760,
  ]
  for (const [j, speed] of [40, 65, 89, 102, 110, 125, 139, 150].entries()) {
    for (const [i, hz] of notes.entries()) {
      const rate = [32000, 44100, 48000][(i + j) % 3]
      check(rate, hz, 1.5, speed, (i + j) % 2 !== 0, 8, ((i * 13 + j * 7) % 19) * 0.32)
    }
  }
})
test('short locked selections retain their fundamental and frame count', () => {
  for (const seconds of [0.12, 0.18, 0.25, 0.4]) {
    for (const speed of [40, 80, 110, 125, 150]) {
      for (const hz of [27.5, 32.7, 41.2, 55, 110, 440]) {
        check(44100, hz, seconds, speed, false, 35)
        check(48000, hz, seconds, speed, true, 35, 1.2)
      }
    }
  }
})

test('periodic notes do not disappear between correlation samples', () => {
  // A regular 800 Hz comparison grid only sees one or two phases of these
  // tones. Include both sides of the alignment search and check energy too.
  for (const rate of [32000, 44100, 48000]) {
    for (const hz of [400, 400.90909, 800, 1200, 1600]) {
      for (const speed of [40, 80, 110, 150]) {
        const output = check(rate, hz, 1.6, speed, false, 8)
        const rms = Math.sqrt(output.reduce((sum, sample) => sum + sample ** 2, 0) / output.length)
        assert.ok(rms > 0.32, JSON.stringify({ rate, hz, speed, rms }))
      }
    }
  }
})
