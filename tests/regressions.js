import { test, after } from 'node:test'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { initial, validate } from '../src/model.js'
import { wavHeader } from '../src/audio.js'
import { note as tone, peakHz } from './spectrum.js'
import {
  app,
  base,
  browser,
  setup,
  newTab,
  errors,
  requests,
  file,
  json,
  waitText,
  close,
  download,
  field,
  replace,
} from './harness.js'

after(async () => {
  await browser.close()
  app.close()
  assert.deepEqual(errors, [])
  assert.ok(requests.every((url) => url === base))
})
async function studio(t) {
  const page = await setup(base)
  t.after(() => page.context().close())
  return page
}
async function exportProject(page) {
  await page.click('#project')
  return JSON.parse((await download(page, '#save')).toString())
}
async function pausedRiff(page) {
  await page.locator('.section-label').nth(2).click()
  await page.click('#run')
  await waitText(page, '#feedback', 'Main riff')
  await page.click('#play')
  assert.equal(await page.inputValue('#a'), '00:10.000')
  assert.equal(await page.inputValue('#speed'), '70')
}
async function note(page, text) {
  await page.click('#add')
  await page.fill('#note', text)
  await page.click('#sectionForm .primary')
}
async function reset(page) {
  await page.click('#project')
  await page.click('#demo')
  await page.click('#confirm')
  await page.waitForFunction(
    () => !document.querySelector('#modal').open || !document.querySelector('#problem').hidden,
  )
}
async function clearLog(page) {
  await page.click('#log')
  await page.click('#clearLog')
  await page.click('#confirm')
  await page.waitForFunction(
    () => !document.querySelector('#modal').open || !document.querySelector('#problem').hidden,
  )
}
const raw = (page) => page.evaluate(() => localStorage.getItem('riffstairs.1.project'))
const history = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('riffstairs.1.log')))
const session = { date: 100000, seconds: 20, loops: 7, routine: true, complete: false }
async function seedLog(page) {
  await page.evaluate((s) => localStorage.setItem('riffstairs.1.log', JSON.stringify([s])), session)
  await page.reload()
}
test('routine marker edit uses the displayed pair and survives export, undo and reload', async (t) => {
  const page = await studio(t)
  await note(page, 'Preserve this phrase')
  await pausedRiff(page)
  await page.press('#handleB', 'ArrowRight')
  const project = await exportProject(page)
  assert.deepEqual([project.a, project.b, project.speed], [10, 20.625, 70])
  validate(project)
  assert.deepEqual(JSON.parse(await raw(page)), project)
  await page.click('#undo')
  assert.equal(await page.inputValue('#a'), '00:30.000')
  await page.click('#redo')
  await page.reload()
  assert.equal(await page.inputValue('#b'), '00:20.625')
  assert.equal(await page.locator('.section-label small').last().textContent(), 'Preserve this phrase')
})
test('routine text and pointer edits take both boundaries from the current pass', async (t) => {
  const page = await studio(t)
  await pausedRiff(page)
  await field(page, '#b', 18)
  assert.deepEqual(
    [await page.inputValue('#a'), await page.inputValue('#b')],
    ['00:10.000', '00:18.000'],
  )
  await pausedRiff(page)
  const rect = await page.locator('#peaks').boundingBox()
  const handle = await page.locator('#handleA span').boundingBox()
  await page.mouse.move(handle.x + 5, handle.y + 5)
  await page.mouse.down()
  await page.mouse.move(rect.x + rect.width * 0.25, rect.y + 50, { steps: 4 })
  await page.mouse.up()
  const { a, b } = await exportProject(page)
  assert.deepEqual([a, b], [12.5, 20])
})
test('adding a loop or updating a section takes the visible routine selection', async (t) => {
  const page = await studio(t)
  await pausedRiff(page)
  await page.click('#add')
  assert.deepEqual(
    [await page.inputValue('#sectionA'), await page.inputValue('#sectionB')],
    ['00:10.000', '00:20.000'],
  )
  await close(page)
  await page.locator('[data-action=edit]').nth(1).click()
  await page.click('#useLoop')
  await page.click('#sectionForm .primary')
  const project = await exportProject(page)
  assert.deepEqual([project.sections[1].a, project.sections[1].b], [10, 20])
})
test('current-loop WAV follows the paused section at its ladder speed', async (t) => {
  const page = await studio(t)
  await pausedRiff(page)
  await page.click('#project')
  await page.click('#wav')
  const wav = await download(page, '#loopWav')
  assert.equal((wav.length - 44) / 4, 457143)
  const fresh = await studio(t)
  await fresh.evaluate(() => {
    const slider = document.getElementById('speed')
    slider.value = '70'
    slider.dispatchEvent(new Event('change'))
  })
  await fresh.click('#project')
  await fresh.click('#wav')
  const reference = await download(fresh, '#loopWav')
  assert.ok(wav.equals(reference), 'wrong recording slice')
})
test('unreadable autosaves survive startup and edits until explicit recovery or reset', async (t) => {
  const page = await studio(t)
  for (const content of [JSON.stringify({ ...initial(), a: 30, b: 20 }), '{bad json']) {
    await page.evaluate((value) => localStorage.setItem('riffstairs.1.project', value), content)
    await page.reload()
    await page.click('#faster')
    assert.equal(await raw(page), content)
    await page.click('#project')
    assert.equal((await download(page, '#recover')).toString(), content)
    await reset(page)
    assert.deepEqual(JSON.parse(await raw(page)), initial())
  }
})
test('tap tempo follows slowed playback without pausing or restarting the buffer stream', async (t) => {
  const page = await studio(t)
  await page.click('#play')
  await waitText(page, '#feedback', 'Pass 1')
  const observed = await page.evaluate(() => {
    const first = performance.now()
    const tap = document.querySelector('#tap')
    tap.click()
    return new Promise((resolve) =>
      setTimeout(() => {
        tap.click()
        resolve({
          elapsed: performance.now() - first,
          state: document.querySelector('#play').getAttribute('aria-label'),
          bpm: Number(document.querySelector('#bpm').value),
        })
      }, 800),
    )
  })
  assert.equal(observed.state, 'Pause')
  assert.ok(Math.abs(observed.bpm - 75000 / observed.elapsed) < 2, JSON.stringify(observed))
  await page.click('#stop')
})
for (const [speed, length, from, to] of [
  [125, 1, 0.984, 0.996],
  [150, 1.2, 1.147, 1.159],
]) {
  test(
    'a 12 ms burst reaches both scheduled music and the exported WAV at ' + speed + '%',
    async (t) => {
      const page = await studio(t)
      const view = wavHeader(44100, 1, Math.round(length * 44100))
      for (let i = Math.round(from * 44100); i < Math.round(to * 44100); i++) {
        view.setInt16(44 + 2 * i, Math.round(19656 * Math.sin((440 * 2 * Math.PI * i) / 44100)), true)
      }
      await replace(page, '#file', file('short-attack.wav', Buffer.from(view.buffer)), false)
      await page.evaluate((speed) => {
        const input = document.querySelector('#speed')
        input.value = String(speed)
        input.dispatchEvent(new Event('change'))
        const start = AudioBufferSourceNode.prototype.start
        AudioBufferSourceNode.prototype.start = function (...args) {
          window.music ??= this.buffer.getChannelData(0).slice()
          return start.call(this, ...args)
        }
      }, speed)
      assert.equal(await page.getAttribute('#pitch', 'aria-pressed'), 'true')
      await page.click('#play')
      await waitText(page, '#feedback', 'Pass 1')
      await page.click('#stop')
      const scheduled = await page.evaluate(() => window.scheduled[0])
      await page.click('#project')
      await page.click('#wav')
      const wav = await download(page, '#loopWav')
      // Both fixtures run for 0.8 seconds. The default recording gain is 80%.
      assert.equal(wav.length, 44 + 35280 * 2)
      const music = await page.evaluate(() => Array.from(window.music))
      assert.equal(music.length, 35280)
      let peak = 0
      for (let i = 0; i < music.length; i++) {
        const sample = wav.readInt16LE(44 + 2 * i)
        peak = Math.max(peak, Math.abs(sample))
        assert.ok(sample === Math.round(((music[i] * 80) / 100) * 32767))
      }
      assert.deepEqual(
        [scheduled.length, scheduled.signal, peak > 1500],
        [0.8, true, true],
        'WAV peak ' + peak,
      )
    },
  )
}
test('an already-loaded recording cannot bypass duration or size checks', async (t) => {
  const page = await studio(t)
  await replace(page, '#file', file('two.wav', Buffer.from(wavHeader(44100, 1, 88200).buffer)), false)
  const current = await exportProject(page)
  const padded = { ...current, source: { ...current.source, duration: 2.045 } }
  await replace(page, '#json', json(padded))
  assert.equal(await page.isDisabled('#play'), false)
  // Reusing a file must compare against its two decoded seconds, not the
  // previous project's tolerated 45 ms difference.
  for (const change of [{ duration: 5 }, { size: 100 }, { duration: 2.08 }]) {
    const invalid = { ...current, source: { ...current.source, ...change }, b: change.duration ?? 2 }
    await page.setInputFiles('#json', json(invalid))
    await page.click('#confirm')
    await page.waitForFunction(
      () => !document.querySelector('#modal').open || !document.querySelector('#close').hidden,
    )
    assert.ok(await page.isVisible('#modal'), 'mismatched recording accepted')
    assert.deepEqual(JSON.parse(await raw(page)), padded)
    await close(page)
  }
})
test('reset clears the cached print chart, including notes', async (t) => {
  const page = await studio(t)
  await note(page, 'Test note saved to chart')
  await page.evaluate(() => (window.print = () => {}))
  await page.click('#project')
  await page.click('#chart')
  assert.match(await page.textContent('#print'), /Test note/)
  await reset(page)
  assert.doesNotMatch(await page.textContent('#print'), /Test note/)
})
test('an earlier tab cannot restore a reset project or cleared sessions', async (t) => {
  const page = await studio(t)
  await note(page, 'Do not restore this')
  await seedLog(page)
  const second = await newTab(page.context())
  await reset(page)
  await clearLog(page)
  await second.click('#faster')
  const stored = await raw(page)
  await second.click('#play')
  await waitText(second, '#feedback', 'Pass 1')
  await second.waitForFunction(
    () => Number(document.querySelector('#peaks').getAttribute('aria-valuenow')) > 10.55,
  )
  await second.click('#stop')
  await second.waitForFunction(() => JSON.parse(localStorage.getItem('riffstairs.1.log'))?.length)
  const entries = await history(page)
  assert.deepEqual(
    [stored.includes('Do not restore this'), entries.some((entry) => entry.date === 100000)],
    [false, false],
  )
  assert.equal(entries.length, 1)
})
test('failed writes cannot falsely report a cleared history or reset project', async (t) => {
  const page = await studio(t)
  await note(page, 'Old saved note')
  await seedLog(page)
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException('test', 'QuotaExceededError')
    }
  })
  await clearLog(page)
  assert.ok(await page.isVisible('#problem'))
  assert.deepEqual(await history(page), [session])
  await close(page)
  await page.click('#log')
  assert.match(await page.textContent('#content'), /7 passes/)
  await close(page)
  await reset(page)
  assert.ok(await page.isVisible('#problem'))
  assert.match(await raw(page), /Old saved note/)
})
test('moving in the edit dialog preserves all unsaved fields', async (t) => {
  const page = await studio(t)
  await page.locator('[data-action=edit]').first().click()
  await page.fill('#sectionName', 'Renamed')
  await page.fill('#note', 'Draft')
  await page.fill('#sectionB', '19')
  await page.click('[data-action=down]')
  if (await page.isVisible('#sectionForm')) await page.click('#sectionForm .primary')
  const { sections } = await exportProject(page)
  assert.deepEqual([sections[1].name, sections[1].note, sections[1].b], ['Renamed', 'Draft', 19])
})
test('Next advances through separate sections with matching boundaries', async (t) => {
  const page = await studio(t)
  const p = initial()
  p.sections.splice(1, 0, { ...p.sections[0], name: 'Alternate fingering' })
  await replace(page, '#json', json(p), false)
  await page.click('#next')
  assert.equal(await page.textContent('.section-row.active strong'), 'Alternate fingering')
  await page.reload()
  await page.click('#next')
  assert.equal(await page.textContent('.section-row.active strong'), 'Bridge')
})

test('tapping with the click on keeps music running and never replays the count-in', async (t) => {
  const page = await studio(t)
  await replace(page, '#json', json({ ...initial(), bpm: 300, count: 1, click: true }), false)
  await page.click('#play')
  await waitText(page, '#feedback', 'Pass 1')
  await page.evaluate(() => {
    window.clicks = []
    const start = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.buffer.numberOfChannels === 1) {
        const samples = this.buffer.getChannelData(0)
        const ticks = []
        for (let i = 0; i < samples.length; i++)
          if (Math.abs(samples[i]) > 0.1) {
            const offset = args[1] || 0
            if (i / this.buffer.sampleRate >= offset)
              ticks.push(args[0] + i / this.buffer.sampleRate - offset)
            i += Math.floor(this.buffer.sampleRate * 0.05)
          }
        window.clicks.push(ticks)
      }
      return start.call(this, ...args)
    }
  })
  await page.click('#tap')
  await page.waitForTimeout(680)
  await page.evaluate(() => {
    window.clicks = []
    document.querySelector('#tap').click()
  })
  await page.waitForFunction(() => window.clicks.length >= 2)
  const state = await page.evaluate(() => ({
    bpm: +document.querySelector('#bpm').value,
    status: document.querySelector('#feedback').textContent,
    clicks: window.clicks,
    prior: localStorage.getItem('riffstairs.1.log'),
  }))
  assert.equal(state.prior, null, 'tap must not end a session')
  assert.match(state.status, /Pass 1/)
  const grid = state.clicks.flat()
  assert.ok(grid.length >= 3)
  for (let i = 1; i < grid.length; i++)
    assert.ok(Math.abs(grid[i] - grid[i - 1] - 75 / state.bpm) < 0.001, JSON.stringify(state))
  await page.click('#stop')
})

test('Use current loop boundaries copies the pass at click time, preserving sub-millisecond values', async (t) => {
  const page = await studio(t)
  const p = { ...initial(), ladder: false, reps: 1, speed: 100 }
  p.sections[0].b = 10.9
  // A previously saved time that rounds identically must not override the copied boundary.
  p.sections[2].a = 20.0002
  await replace(page, '#json', json(p), false)
  await page.click('#run')
  await waitText(page, '#feedback', 'Main riff')
  await page.locator('[data-action=edit]').nth(2).click()
  assert.equal(await page.inputValue('#b'), '00:10.900')
  await waitText(page, '#feedback', 'Bridge')
  await page.click('#useLoop')
  assert.deepEqual(
    [await page.inputValue('#sectionA'), await page.inputValue('#sectionB')],
    ['00:20.000', '00:30.000'],
  )
  await page.click('#sectionForm .primary')
  const project = await exportProject(page)
  assert.deepEqual([project.sections[2].a, project.sections[2].b], [20, 30])
})

test('a copied loop stays in the draft when the routine advances again before save', async (t) => {
  const page = await studio(t)
  const p = { ...initial(), reps: 1, start: 75, step: 25, target: 100 }
  p.sections[0].b = 10.9003
  await replace(page, '#json', json(p), false)
  await page.click('#run')
  await waitText(page, '#feedback', 'Main riff')
  await page.locator('[data-action=edit]').nth(2).click()
  await page.waitForFunction(() => document.querySelector('#speed').value === '100')
  await page.click('#useLoop')
  await page.fill('#note', 'keep captured step')
  await waitText(page, '#feedback', 'Bridge')
  await page.click('#sectionForm .primary')
  const project = await exportProject(page)
  const s = project.sections[2]
  assert.deepEqual([s.a, s.b, project.speed, s.note], [10, 10.9003, 100, 'keep captured step'])
})

// Each source/speed pair gives one exact two-second Web Audio music buffer.
for (const [hz, length, speed, decay] of [
  [55, 2.2, 110, false],
  [55, 2.5, 125, false],
  [41.2, 3, 150, false],
  [55, 2.5, 125, true],
]) {
  test(
    'bass pitch survives scheduled playback and export at ' +
      speed +
      '% (' +
      hz +
      ' Hz, ' +
      (decay ? 'decaying' : 'sine') +
      ')',
    async (t) => {
      const page = await studio(t)
      const samples = tone(44100, length, hz, decay)
      const wave = wavHeader(44100, 1, samples.length)
      samples.forEach((v, i) => wave.setInt16(44 + 2 * i, Math.round(v * 32767), true))
      await replace(page, '#file', file('bass.wav', Buffer.from(wave.buffer)), false)
      await page.evaluate((speed) => {
        const slider = document.getElementById('speed')
        slider.value = String(speed)
        slider.dispatchEvent(new Event('change'))
        const start = AudioBufferSourceNode.prototype.start
        AudioBufferSourceNode.prototype.start = function (...args) {
          window.music ??= this.buffer.getChannelData(0).slice()
          return start.call(this, ...args)
        }
      }, speed)
      await page.click('#play')
      await waitText(page, '#feedback', 'Pass 1')
      await page.click('#stop')
      const scheduled = await page.evaluate(() => Array.from(window.music))
      await page.click('#project')
      await page.click('#wav')
      const wav = await download(page, '#loopWav')
      assert.equal(scheduled.length, 88200)
      assert.equal(wav.length, 44 + 2 * 88200)
      const pcm = Int16Array.from(scheduled, (_, i) => wav.readInt16LE(44 + 2 * i))
      for (let i = 0; i < scheduled.length; i++)
        assert.ok(pcm[i] === Math.round(((scheduled[i] * 80) / 100) * 32767))
      for (const channel of [scheduled, pcm]) {
        const peak = peakHz(channel, 44100)
        assert.ok(Math.abs(peak - hz) < 0.12, 'expected ' + hz + ' Hz, measured ' + peak + ' Hz')
      }
    },
  )
}

test('the offline app schedules and exports tapered attacks without cancellation', async (t) => {
  const page = await setup(pathToFileURL('dist/riffstairs.html').href)
  t.after(() => page.context().close())
  const wave = wavHeader(44100, 1, 66150)
  let expectedEnergy = 0
  for (let i = 0; i < 529; i++) {
    const time = i / 44100
    const value = 0.6 * Math.sin(2 * Math.PI * 440 * time) * Math.sin((Math.PI * time) / 0.012) ** 2
    wave.setInt16(44 + 2 * (65268 + i), Math.round(32767 * value), true)
    expectedEnergy += value * value
  }
  await replace(page, '#file', file('tapered.wav', Buffer.from(wave.buffer)), false)
  await page.evaluate(() => {
    const start = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (...args) {
      window.music ??= this.buffer.getChannelData(0).slice()
      return start.call(this, ...args)
    }
  })
  for (const speed of [108, 90, 105, 110]) {
    await page.evaluate((speed) => {
      window.music = null
      const slider = document.querySelector('#speed')
      slider.value = String(speed)
      slider.dispatchEvent(new Event('change'))
    }, speed)
    await page.click('#play')
    await waitText(page, '#feedback', 'Pass 1')
    await page.click('#stop')
    const scheduled = await page.evaluate(() => Array.from(window.music))
    await page.click('#project')
    await page.click('#wav')
    const wav = await download(page, '#loopWav')
    assert.equal(scheduled.length, Math.round((66150 * 100) / speed))
    assert.equal(wav.length, 44 + 2 * scheduled.length)
    let peak = 0,
      energy = 0
    for (let i = 0; i < scheduled.length; i++) {
      const v = wav.readInt16LE(44 + 2 * i)
      assert.ok(v === Math.round(((scheduled[i] * 80) / 100) * 32767))
      energy += (v / (0.8 * 32767)) ** 2
      peak = Math.max(peak, Math.abs(v))
    }
    assert.ok(peak > 15000 && peak < 16000, JSON.stringify({ speed, peak, energy }))
    assert.ok(Math.abs(energy / expectedEnergy - 1) < 0.02)
  }
  await reset(page)
  await page.reload()
  await page.locator('#rows .section-row').first().waitFor()
  assert.equal(await page.textContent('#trackName'), 'Dusk Runner')
  assert.equal(await page.inputValue('#speed'), '80')
  await page.click('#play')
  await waitText(page, '#feedback', 'Pass 1')
  assert.ok(await page.evaluate(() => window.scheduled[0].signal))
  await page.click('#stop')
})

for (const mode of ['two notes', 'offset attack and quiet ambience']) {
  test('offline stereo playback and WAV agree for ' + mode, async (t) => {
    const page = await setup(pathToFileURL('dist/riffstairs.html').href)
    t.after(() => page.context().close())
    const n = 66150,
      rate = 44100
    const pair = mode === 'two notes'
    const wav = wavHeader(rate, 2, n)
    for (let i = 0; i < n; i++) {
      const time = i / rate
      const dt = (i - 65268) / rate
      const attack =
        dt >= 0 && dt < 0.012
          ? 0.6 * Math.sin(2 * Math.PI * 440 * dt) * Math.sin((Math.PI * dt) / 0.012) ** 2
          : 0
      const left = pair ? 0.6 * Math.sin(2 * Math.PI * 55 * time) : 0.005 + attack
      const right = pair
        ? 0.45 * Math.sin(2 * Math.PI * 82.41 * time)
        : 0.01 * Math.sin(2 * Math.PI * 880 * time)
      wav.setInt16(44 + 4 * i, Math.round(32767 * left), true)
      wav.setInt16(46 + 4 * i, Math.round(32767 * right), true)
    }
    await replace(page, '#file', file('two-channel.wav', Buffer.from(wav.buffer)), false)
    await page.evaluate(() => {
      const start = AudioBufferSourceNode.prototype.start
      AudioBufferSourceNode.prototype.start = function (...args) {
        if (this.buffer.numberOfChannels === 2 && !window.stereo)
          window.stereo = [0, 1].map((c) => this.buffer.getChannelData(c).slice())
        return start.call(this, ...args)
      }
    })
    for (const speed of pair ? [80, 90, 125] : [108, 110]) {
      await page.evaluate((speed) => {
        window.stereo = null
        const slider = document.querySelector('#speed')
        slider.value = String(speed)
        slider.dispatchEvent(new Event('change'))
      }, speed)
      await page.click('#play')
      await waitText(page, '#feedback', 'Pass 1')
      await page.click('#stop')
      const scheduled = await page.evaluate(() => window.stereo.map((x) => Array.from(x)))
      await page.click('#project')
      await page.click('#wav')
      const outputWav = await download(page, '#loopWav')
      const frames = Math.round((n * 100) / speed)
      assert.equal(outputWav.length, 44 + 4 * frames)
      for (const c of [0, 1]) {
        assert.equal(scheduled[c].length, frames)
        const pcm = Int16Array.from(scheduled[c], (_, i) => outputWav.readInt16LE(44 + 4 * i + 2 * c))
        for (let i = 0; i < frames; i++)
          assert.ok(pcm[i] === Math.round(((scheduled[c][i] * 80) / 100) * 32767))
        for (const x of [scheduled[c], pcm]) {
          if (pair || c === 1) {
            const hz = pair ? (c === 0 ? 55 : 82.41) : 880
            const observed = peakHz(x, rate)
            assert.ok(Math.abs(observed - hz) < 0.15, JSON.stringify({ speed, hz, observed, c }))
          } else {
            const scale = x === pcm ? 0.8 * 32767 : 1
            const peak = x.reduce((m, y) => Math.max(m, y / scale - 0.005), 0)
            assert.ok(peak > 0.55 && peak < 0.63, JSON.stringify({ speed, peak }))
          }
        }
      }
    }
  })
}
