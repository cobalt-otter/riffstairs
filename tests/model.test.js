import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  initial,
  validate,
  marker,
  snapTime,
  time,
  readTime,
  speeds,
  routine,
  solo,
  move,
  tempo,
} from '../src/model.js'

test('precise time entry, carry, and invalid inputs', () => {
  assert.equal(time(59.9999, true), '01:00.000')
  assert.equal(readTime('12:00.000'), 720)
  assert.equal(readTime('15.02'), 15.02)
  for (const bad of ['', '1:60', '-4', '1:1.0004', '2e4', 'hi', 'Infinity'])
    assert.throws(() => readTime(bad))
})
test('beat grid runs in both directions from the chosen downbeat', () => {
  const p = { ...initial(), offset: 3.125 }
  assert.equal(snapTime(0.14, p), 0)
  assert.equal(snapTime(5.26, p), 5)
  assert.equal(marker('a', 14.86, p), 15)
  assert.equal(marker('a', 19.99, p), 19.88)
  assert.equal(marker('b', 1, p), 10.12)
  assert.equal(marker('b', 51, p), 50)
  assert.equal(marker('b', 20.1569, p, false), 20.157)
})
test('tap tempo uses a median interval and bounds extreme values', () => {
  assert.equal(tempo([0]), null)
  assert.equal(tempo([100, 600, 1100, 1860, 2360]), 120)
  assert.equal(tempo([50, 52]), 300)
})
test('ladder clamps the final step and repeats each speed before advancing', () => {
  const p = { ...initial(), start: 63, step: 15, target: 105 }
  assert.deepEqual(speeds(p), [63, 78, 93, 105])
  move(p.sections, 2, 0)
  p.sections[1].enabled = false
  const steps = routine(p)
  assert.equal(steps.length, 16)
  assert.deepEqual(steps[0], { a: 30, b: 45, index: 0, speed: 63, rep: 1 })
  assert.equal(steps[1].rep, 2)
  assert.equal(steps[2].speed, 78)
  assert.equal(steps[8].index, 2)
  p.ladder = false
  assert.deepEqual(speeds(p), [80])
  assert.equal(routine(p).length, 4)
  assert.equal(solo(p, 31)[0].seek, 10)
  p.loop = false
  assert.equal(solo(p, 31)[0].seek, 31)
})
test('portable project roundtrip sanitizes extra keys and rejects malformed ranges', () => {
  const p = initial()
  assert.deepEqual(validate({ ...p, arbitrary: 'value' }), p)
  for (const bad of [
    { version: 2 },
    { a: 21 },
    { b: 10.118 },
    { click: 1 },
    { step: 0 },
    { bpm: Infinity },
    { sections: [null] },
    { sections: [{ ...p.sections[0], color: 42 }] },
    { source: { ...p.source, duration: 25 } },
    { sections: Array(65).fill(p.sections[0]) },
    { sections: [{ ...p.sections[0], note: 'x'.repeat(501) }] },
  ]) {
    assert.throws(() => validate({ ...p, ...bad }))
  }
  const linked = initial({
    kind: 'file',
    name: 'a.wav',
    size: 4000,
    duration: 5.25,
    hash: '1'.repeat(64),
  })
  assert.deepEqual(validate(JSON.parse(JSON.stringify(linked))), linked)
})

test('tap tempo recovers source BPM before applying the allowed range', () => {
  assert.equal(tempo([0, 781.25, 1562.5], 80), 96)
  assert.equal(tempo([0, 4000], 40), 38)
  assert.equal(tempo([0, 150], 150), 267)
})
