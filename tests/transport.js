import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { app, browser, setup, errors, requests, file, replace, waitText } from './harness.js'
import { wavHeader } from '../src/audio.js'

const standalone = pathToFileURL('dist/riffstairs.html').href
after(async () => {
  await browser.close()
  app.close()
  assert.deepEqual(errors, [])
  assert.deepEqual(requests, [])
})
async function studio(t) {
  const page = await setup(standalone)
  t.after(() => page.context().close())
  page.setDefaultTimeout(15000)
  return page
}
function tone(seconds) {
  const rate = 44100
  const view = wavHeader(rate, 2, seconds * rate)
  for (let i = 0; i < seconds * rate; i++) {
    view.setInt16(
      44 + 4 * i,
      Math.round(19660 * Math.sin((2 * Math.PI * 82.41 * i) / rate + 0.57)),
      true,
    )
    view.setInt16(46 + 4 * i, Math.round(14745 * Math.sin((2 * Math.PI * 55 * i) / rate + 1.3)), true)
  }
  return file('joins.wav', Buffer.from(view.buffer))
}

// Capture the actual schedule from the standalone app. The harness has
// already routed the live context through zero gain to a silent sink.
async function capture(page, outputRate = 48000) {
  await page.evaluate((rate) => {
    window.AudioContext = class extends AudioContext {
      constructor() {
        super({ sampleRate: rate })
      }
    }
    const nodes = (window.captured = [])
    const sources = new WeakMap()
    const { connect, start, stop } = AudioBufferSourceNode.prototype
    const live = (node) => !(node.context instanceof OfflineAudioContext)
    AudioBufferSourceNode.prototype.connect = function (dest, ...args) {
      if (live(this)) sources.set(this, { gain: dest.gain.value })
      return connect.call(this, dest, ...args)
    }
    AudioBufferSourceNode.prototype.start = function (at, offset = 0, ...args) {
      if (live(this)) {
        const node = sources.get(this)
        Object.assign(node, { buffer: this.buffer, at, offset })
        nodes.push(node)
      }
      return start.call(this, at, offset, ...args)
    }
    AudioBufferSourceNode.prototype.stop = function (when = 0) {
      if (live(this)) sources.get(this).stop = when
      return stop.call(this, when)
    }
  }, outputRate)
}

// Recreate the live graph in a real OfflineAudioContext. Compare both
// channels after source-rate conversion and mixing to the same PCM in
// contiguous music/click buffers. A raw AudioBuffer comparison misses this.
function replay({ rate, parts }) {
  const music = window.captured.filter((x) => x.buffer.numberOfChannels === 2).slice(0, parts)
  const tickNodes = window.captured.filter((x) => x.buffer.numberOfChannels === 1)
  const groups = music.map((m) => tickNodes.filter((x) => Math.abs(x.at - x.offset - m.at) < 1e-8))
  const ticks = groups.map((g) => g.at(-1))
  const origin = music[0].at
  const sourceRate = music[0].buffer.sampleRate
  const end = music.at(-1).stop
  async function render(method) {
    const context = new OfflineAudioContext(2, Math.ceil((end + 0.02) * rate), rate)
    for (const lane of [music, ticks]) {
      const gain = context.createGain()
      gain.gain.value = lane[0].gain
      gain.connect(context.destination)
      if (method === 'reference') {
        const length = Math.round((end - origin) * sourceRate)
        const src = context.createBufferSource()
        src.buffer = context.createBuffer(lane[0].buffer.numberOfChannels, length, sourceRate)
        let pos = 0
        for (const [index, { buffer }] of lane.entries()) {
          const frames = Math.round((music[index].stop - music[index].at) * sourceRate)
          for (let c = 0; c < buffer.numberOfChannels; c++)
            src.buffer.copyToChannel(buffer.getChannelData(c).subarray(0, frames), c, pos)
          pos += frames
        }
        src.connect(gain)
        // Only inspect joins after any live tempo replacement. The reference
        // starts with the same offset into its contiguous click track.
        src.start(lane[0].at, lane[0].offset)
        src.stop(end)
      } else {
        for (const node of lane === ticks ? groups.flat() : lane) {
          const src = context.createBufferSource()
          src.buffer = node.buffer
          src.connect(gain)
          src.start(node.at, node.offset)
          if (node.stop !== undefined) src.stop(node.stop)
        }
      }
    }
    return context.startRendering()
  }
  return Promise.all([render('live'), render('reference')]).then(([live, reference]) => {
    const joins = music.slice(1).map(({ at }) => {
      const k = Math.round(at * rate)
      let diff = 0
      for (let c = 0; c < 2; c++)
        for (let j = k - 4; j <= k + 4; j++) {
          const expected = reference.getChannelData(c)[j]
          diff = Math.max(diff, Math.abs(live.getChannelData(c)[j] - expected))
        }
      const triple = (buf) => Array.from(buf.getChannelData(1).subarray(k - 1, k + 2))
      return { diff, live: triple(live), reference: triple(reference) }
    })
    return {
      rate,
      sourceRate,
      joins,
      gains: [music[0].gain, ticks[0].gain],
      signal: reference.getChannelData(0).some((v) => Math.abs(v) > 0.05),
      tickAtJoin: ticks[1].buffer.getChannelData(0)[0],
      switches: groups.map((g) =>
        g.map(({ at, offset, stop, buffer }) => ({ at, offset, stop, duration: buffer.duration })),
      ),
    }
  })
}
test('48 kHz and native 44.1 kHz output keep all four two-second joins continuous', async (t) => {
  const page = await studio(t)
  await replace(page, '#file', tone(8), false)
  await capture(page)
  await page.click('#play')
  await page.waitForFunction(() => window.captured.length >= 10)
  await page.click('#play')
  await waitText(page, '#feedback', 'Paused')
  for (const rate of [48000, 44100]) {
    const result = await page.evaluate(replay, { rate, parts: 5 })
    assert.equal(result.joins.length, 4)
    assert.equal(result.sourceRate, 44100)
    assert.ok(result.signal)
    assert.ok(
      result.joins.every((j) => j.diff < 0.00001),
      JSON.stringify(result),
    )
  }
})

test('native-speed music and a sounding metronome mix keep their gains through pause and tempo changes', async (t) => {
  const page = await studio(t)
  await replace(page, '#file', tone(6), false)
  await page.click('#resetSpeed')
  await page.click('#timing')
  await page.fill('#tempo', '60')
  await page.fill('#offset', '0.995')
  await page.click('#timingForm .primary')
  await page.click('#click')
  await page.click('#mixer')
  await page.evaluate(() => {
    for (const [key, value] of [
      ['volume', 53],
      ['clickVolume', 37],
    ]) {
      const field = document.getElementById(key)
      field.value = String(value)
      field.dispatchEvent(new Event('input'))
      field.dispatchEvent(new Event('change'))
    }
  })
  await page.click('#close')
  await capture(page)
  await page.click('#play')
  await waitText(page, '#feedback', 'Pass 1')
  await page.waitForFunction(() => window.captured.length >= 4)
  await page.click('#play')
  await waitText(page, '#feedback', 'Paused')
  const mixed = await page.evaluate(replay, { rate: 48000, parts: 2 })
  assert.ok(mixed.signal)
  assert.ok(Math.abs(mixed.tickAtJoin) > 0.03)
  assert.deepEqual(
    mixed.gains.map((g) => Math.round(g * 100)),
    [53, 37],
  )
  assert.ok(mixed.joins[0].diff < 0.00001, JSON.stringify(mixed))
  await page.click('#play')
  await waitText(page, '#feedback', 'Pass 1')
  await page.click('#tap')
  await page.waitForTimeout(475)
  await page.click('#tap')
  const replaced = await page.evaluate(replay, { rate: 48000, parts: 2 })
  const [original, replacement] = replaced.switches[0]
  assert.ok(replacement.offset > 0)
  const skip = replacement.offset * mixed.sourceRate
  assert.ok(Math.abs(skip - Math.round(skip)) < 1e-7)
  assert.equal(original.stop, replacement.at)
  assert.ok(Math.abs(replacement.stop - (original.at + 2)) < 1e-8)
  assert.ok(replaced.joins[0].diff < 0.00001, JSON.stringify(replaced))
  await page.click('#stop')
})
test('a matching device rate schedules the original 44.1 kHz buffers without padding', async (t) => {
  const page = await studio(t)
  await replace(page, '#file', tone(5), false)
  await capture(page, 44100)
  await page.click('#play')
  await page.waitForFunction(() => window.captured.length >= 4)
  const sample = await page.evaluate(() => window.scheduled[0])
  assert.equal(sample.rate, sample.outputRate)
  assert.equal(sample.length, 2)
  const result = await page.evaluate(replay, { rate: 44100, parts: 2 })
  assert.ok(result.signal)
  assert.ok(result.joins[0].diff < 0.00001, JSON.stringify(result))
})

test('the 32 kHz demo mixes cleanly in a 48 kHz output context', async (t) => {
  const page = await studio(t)
  await capture(page)
  await page.click('#play')
  await page.waitForFunction(() => window.captured.length >= 4)
  const result = await page.evaluate(replay, { rate: 48000, parts: 2 })
  assert.equal(result.sourceRate, 32000)
  assert.ok(result.signal)
  assert.ok(result.joins[0].diff < 0.00001, JSON.stringify(result))
})

// Count actual, unacknowledged block renders. Holding the delivery of one
// real reply makes stop/load/seek races reproducible even on fast machines.
async function monitor(page) {
  await page.evaluate(() => {
    const work = (window.work = {
      loads: 0,
      starts: [],
      outstanding: 0,
      max: 0,
      held: [],
      hold: false,
      exports: 0,
    })
    const known = new WeakSet()
    const send = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (data, ...args) {
      if (!known.has(this)) {
        known.add(this)
        const receive = this.onmessage
        this.onmessage = (event) => {
          const deliver = () => {
            if (event.data.progress === undefined) work.outstanding--
            receive.call(this, event)
          }
          if (work.hold) work.held.push(deliver)
          else deliver()
        }
      }
      if (data.type === 'load') work.loads++
      else {
        work.max = Math.max(work.max, ++work.outstanding)
        if (data.type === 'start') work.starts.push(data.steps[0].seek)
        if (data.type === 'export') work.exports++
      }
      return send.call(this, data, ...args)
    }
    work.flush = () => {
      work.hold = false
      for (const release of work.held.splice(0)) release()
    }
    work.arrows = async (n, interval) => {
      for (let i = 0; i < n; i++) {
        if (i) await new Promise((resolve) => setTimeout(resolve, interval))
        document.body.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'ArrowRight',
            shiftKey: true,
            repeat: i !== 0,
            bubbles: true,
          }),
        )
      }
      return Number(document.getElementById('peaks').getAttribute('aria-valuenow'))
    }
  })
}
async function holdSeeks(page) {
  await monitor(page)
  await page.evaluate(() => (window.work.hold = true))
  await page.click('#play')
  await page.waitForFunction(() => window.work.held.length > 0)
  return page.evaluate(() => window.work.arrows(8, 5))
}
test('rapid keyboard seeks keep only the newest position without retransferring four minutes of audio', async (t) => {
  const page = await studio(t)
  await monitor(page)
  // Assemble the stereo fixture locally in Chromium to avoid transmitting
  // a 42 MB test file over the automation connection.
  const header = Array.from(tone(1).buffer.subarray(0, 44))
  await page.evaluate((bytes) => {
    const head = new Uint8Array(bytes)
    const view = new DataView(head.buffer)
    const size = 44100 * 240 * 4
    view.setUint32(4, size + 36, true)
    view.setUint32(40, size, true)
    const data = Int16Array.from({ length: 88200 }, (_, i) =>
      Math.round(13000 * Math.sin((2 * Math.PI * (i % 2 ? 55 : 82) * Math.floor(i / 2)) / 44100)),
    )
    const transfer = new DataTransfer()
    transfer.items.add(new File([head, ...Array(240).fill(data)], 'long.wav', { type: 'audio/wav' }))
    const field = document.getElementById('file')
    field.files = transfer.files
    field.dispatchEvent(new Event('change'))
  }, header)
  await waitText(page, '#duration', '04:00')
  await page.waitForSelector('dialog:not([open])', { state: 'attached' })
  await page.click('#play')
  await waitText(page, '#feedback', 'Pass 1')
  const target = await page.evaluate(() => window.work.arrows(60, 1000 / 30))
  await waitText(page, '#feedback', 'Pass 1')
  const state = await page.evaluate(() => ({
    max: work.max,
    loads: work.loads,
    last: work.starts.at(-1),
  }))
  assert.equal(state.max, 1)
  assert.equal(state.loads, 1)
  assert.ok(Math.abs(state.last - target) < 0.001)
  assert.ok(target >= 5.99)
  await page.click('#stop')
})
test('pausing a pending seek waits for resume and stopping drops the pending start', async (t) => {
  const page = await studio(t)
  const target = await holdSeeks(page)
  await page.click('#play')
  await waitText(page, '#feedback', 'Paused')
  await page.evaluate(() => window.work.flush())
  assert.equal(await page.evaluate(() => work.starts.length), 1)
  assert.equal(await page.evaluate(() => scheduled.length), 0)
  await page.click('#play')
  await waitText(page, '#feedback', 'Pass 1')
  assert.ok(Math.abs((await page.evaluate(() => work.starts.at(-1))) - target) < 0.001)
  await page.click('#stop')
  await page.waitForFunction(() => window.work.outstanding === 0)
  await page.evaluate(() => (window.work.hold = true))
  await page.click('#play')
  await page.waitForFunction(() => window.work.held.length)
  const before = await page.evaluate(() => work.starts.length)
  await page.evaluate(() => work.arrows(5, 5))
  await page.click('#stop')
  await page.evaluate(() => work.flush())
  assert.equal(await page.evaluate(() => work.starts.length), before)
  assert.equal(await page.textContent('#position'), '00:10.000')
})
test('a recording replacement ignores held replies from the previous worker', async (t) => {
  const page = await studio(t)
  await holdSeeks(page)
  await replace(page, '#file', tone(3), false)
  await page.evaluate(() => work.flush())
  await page.click('#play')
  await waitText(page, '#feedback', 'Pass 1')
  assert.equal(await page.evaluate(() => work.starts.length), 2)
  assert.equal(await page.evaluate(() => work.starts.at(-1)), 0)
  assert.equal(await page.evaluate(() => work.loads), 1)
  await page.click('#stop')
})
test('a WAV export supersedes queued seeks without starting any obsolete playback', async (t) => {
  const page = await studio(t)
  await holdSeeks(page)
  await page.click('#project')
  await page.click('#wav')
  const result = page.waitForEvent('download')
  await page.click('#loopWav')
  await page.evaluate(() => work.flush())
  assert.equal((await result).suggestedFilename(), 'riffstairs-loop.wav')
  const state = await page.evaluate(() => [work.starts.length, work.exports, work.max, scheduled.length])
  assert.deepEqual(state, [1, 1, 1, 0])
  await page.click('#play')
  await waitText(page, '#feedback', 'Pass 1')
  await page.click('#stop')
})
test('cancelling export during a pending seek leaves the transport reusable', async (t) => {
  const page = await studio(t)
  await holdSeeks(page)
  await page.click('#project')
  await page.click('#wav')
  await page.click('#routineWav')
  await page.click('#cancel')
  await page.evaluate(() => work.flush())
  await page.click('#play')
  await waitText(page, '#feedback', 'Pass 1')
  assert.equal(await page.evaluate(() => work.starts.length), 2)
  await page.click('#stop')
})

test('a matching worker reply during pause is held until resume', async (t) => {
  const page = await studio(t)
  await monitor(page)
  await page.evaluate(() => (work.hold = true))
  await page.click('#play')
  await page.waitForFunction(() => work.held.length > 0)
  await page.click('#play')
  await waitText(page, '#feedback', 'Paused')
  await page.evaluate(() => work.flush())
  assert.equal(await page.evaluate(() => scheduled.length), 0)
  await page.click('#play')
  await waitText(page, '#feedback', 'Pass 1')
  assert.equal(await page.evaluate(() => work.starts.length), 1)
  await page.click('#stop')
})

test('cancelling an active WAV render resets the worker once and resumes the same recording', async (t) => {
  const page = await studio(t)
  await monitor(page)
  await page.click('#project')
  await page.click('#wav')
  await page.click('#routineWav')
  await page.waitForFunction(() => work.exports === 1)
  await page.click('#cancel')
  await page.click('#play')
  await waitText(page, '#feedback', 'Pass 1')
  assert.equal(await page.evaluate(() => work.loads), 1)
  assert.ok(await page.evaluate(() => scheduled[0].signal))
  await page.click('#stop')
})
