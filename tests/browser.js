import assert from 'node:assert/strict'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import {
  app,
  base,
  browser,
  setup,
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
import { initial, validate, routine } from '../src/model.js'
import { renderWav, frames } from '../src/audio.js'

await mkdir('test-results', { recursive: true })
const rate = 44100
const tone = Float32Array.from(
  { length: rate * 2 },
  (_, i) => 0.54 * Math.sin((220 * 2 * Math.PI * i) / rate),
)
const wav = Buffer.from(renderWav([tone], rate, initial(), [{ a: 0, b: 2, speed: 100 }]))
try {
  const page = await setup(base)
  const click = (id) => page.click('#' + id)
  const val = (id) => page.inputValue('#' + id)
  const attr = (id, key) => page.getAttribute('#' + id, key)
  const text = (id) => page.textContent('#' + id)
  assert.equal(await text('trackName'), 'Dusk Runner')
  for (const item of await page.locator('#resetSpeed, .section-row .times').all()) {
    assert.ok((await item.getAttribute('aria-label')).includes((await item.textContent()).trim()))
  }
  await page.setViewportSize({ width: 390, height: 844 })
  for (const button of await page.locator('.section-row .grip, .section-row .check').all()) {
    const rect = await button.boundingBox()
    assert.ok(rect.width >= 24 && rect.height >= 24)
  }
  await page.setViewportSize({ width: 1440, height: 960 })
  assert.match(
    await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content'),
    /script-src 'sha256-/,
  )
  assert.equal(await page.locator('.section-row').count(), 3)
  assert.equal(await val('a'), '00:10.000')
  await page.screenshot({ path: 'test-results/studio.png' })
  if (process.env.SCREENSHOT === '1')
    await writeFile('artwork/studio.png', await readFile('test-results/studio.png'))
  await page.setViewportSize({ width: 1280, height: 800 })
  const bounds = await page.locator('#run').boundingBox()
  assert.ok(bounds.y + bounds.height < 800)
  await page.keyboard.press('Space')
  await waitText(page, '#feedback', 'Pass 1')
  await page.waitForFunction(() => window.scheduled.length >= 4)
  const schedule = await page.evaluate(() => window.scheduled)
  assert.ok(schedule[0].signal)
  assert.ok(!schedule[1].signal)
  assert.equal(schedule[0].at, schedule[1].at)
  assert.equal(schedule[2].at, schedule[0].end)
  assert.equal(schedule[1].end, schedule[0].end)
  assert.ok(Math.abs(schedule[0].end - schedule[0].at - 2) < 1e-8)
  const guard = schedule[0].outputRate > schedule[0].rate ? 1 : 0
  assert.equal(Math.round((schedule[0].length - 2) * schedule[0].rate), guard)
  await page.keyboard.press('Space')
  await waitText(page, '#feedback', 'Paused')
  const paused = await text('position')
  await page.waitForTimeout(130)
  assert.equal(await text('position'), paused)
  await click('play')
  await page.waitForFunction((x) => document.querySelector('#position').textContent !== x, paused)
  await click('stop')
  assert.equal(await text('position'), '00:10.000')
  console.log('✓ muted live Web Audio signal, contiguous chunk schedule, pause and stop')

  const rect = await page.locator('#peaks').boundingBox()
  const handle = await page.locator('#handleA span').boundingBox()
  await page.mouse.move(handle.x + 6, handle.y + 8)
  await page.mouse.down()
  await page.mouse.move(rect.x + rect.width * 0.25, rect.y + 40, { steps: 4 })
  await page.mouse.up()
  assert.equal(await val('a'), '00:12.500')
  await click('undo')
  assert.equal(await val('a'), '00:10.000')
  await click('redo')
  assert.equal(await val('a'), '00:12.500')
  await page.focus('#handleB')
  await page.keyboard.press('Shift+ArrowLeft')
  assert.equal(await val('b'), '00:19.990')
  await page.mouse.click(rect.x + rect.width * 0.75, rect.y + 60)
  assert.equal(await attr('loop', 'aria-pressed'), 'false')
  assert.match(await text('position'), /^00:37/)
  await click('zoomIn')
  assert.ok(await page.isVisible('#pan'))
  await click('fit')
  assert.ok(await page.isHidden('#pan'))
  await field(page, '#a', '3.004')
  await field(page, '#b', '3.1')
  assert.equal(await val('b'), '00:19.990')
  await field(page, '#b', '5.045')
  await click('add')
  const literal = '<img src=x onerror=alert(1)>'
  await page.fill('#sectionName', literal)
  await page.fill('#note', 'Articulate <softly> & listen.')
  await page.locator('input[name=color]').nth(4).check()
  await page.click('#sectionForm .primary')
  assert.equal(await page.locator('.section-label strong').last().textContent(), literal)
  assert.equal(await page.locator('#rows img').count(), 0)
  await page.locator('.grip').last().focus()
  await page.keyboard.press('ArrowUp')
  assert.equal(await page.locator('.section-label strong').nth(2).textContent(), literal)
  await page.locator('[data-action=delete]').nth(2).click()
  await page.locator('.section-row .check').last().click()
  assert.equal(await text('quantity'), '2')
  await click('mixer')
  await page.locator('#volume').press('Home')
  assert.equal(await text('volumeValue'), '0%')
  await page.locator('#volume').press('End')
  await close(page)
  await click('timing')
  await page.fill('#offset', '1.222')
  await page.selectOption('#meter', '3')
  await page.selectOption('#count', '2')
  await page.click('#timingForm .primary')
  assert.match(await text('countIn'), /2 beats/)
  await click('project')
  const project = validate(JSON.parse((await download(page, '#save')).toString()))
  assert.equal(project.offset, 1.222)
  assert.equal(project.volume, 100)
  assert.equal(project.meter, 3)
  await click('project')
  await click('wav')
  const loop = await download(page, '#loopWav')
  assert.equal(loop.toString('ascii', 0, 4), 'RIFF')
  assert.equal(loop.length, 44 + 4 * (Math.round(((5.045 - 3.004) * 32000) / 0.8) + 50000))
  assert.ok(loop.readInt16LE(48) > 0)
  console.log(
    '✓ waveform drag and snap, keyboard nudge, undo, precise fields, queue, mixer, project and WAV downloads',
  )

  const fast = {
    ...initial(),
    bpm: 300,
    click: true,
    count: 1,
    gap: 1,
    start: 90,
    target: 100,
    reps: 1,
    sections: [
      { ...initial().sections[0], a: 0, b: 0.27 },
      { ...initial().sections[1], a: 0.5, b: 0.78 },
    ],
  }
  await replace(page, '#json', json(fast))
  await page.evaluate(() => (window.scheduled = []))
  await click('run')
  await waitText(page, '#feedback', 'Count in')
  await waitText(page, '#feedback', 'Bridge')
  await waitText(page, '#feedback', 'Routine complete')
  const nodes = await page.evaluate(() => window.scheduled)
  assert.equal(nodes.length, 8)
  assert.ok(nodes.every((n) => n.signal))
  assert.ok(
    Math.abs(
      nodes.at(-1).at + nodes.at(-1).length - nodes[0].at - frames(routine(fast), fast, 32000) / 32000,
    ) < 0.0001,
  )
  await click('log')
  assert.match(await text('content'), /4 passes/)
  await close(page)
  await click('project')
  await click('wav')
  const result = await download(page, '#routineWav')
  assert.equal(result.length, 44 + frames(routine(fast), fast, 32000) * 4)
  await page.evaluate(
    () =>
      (window.print = () => {
        window.printed = true
      }),
  )
  await click('project')
  await click('chart')
  assert.equal(await page.locator('article').count(), 2)
  assert.ok(await page.evaluate(() => window.printed))
  console.log(
    '✓ count-in, rests, two-section speed ladder transitions, total audio duration, log and printable chart',
  )

  await page.setInputFiles('#json', json({ ...fast, b: 1000 }))
  await click('confirm')
  await waitText(page, '#content', 'unchanged')
  await close(page)
  await page.setInputFiles('#file', file('bad.mp3', Buffer.from('invalid music'), 'audio/mpeg'))
  await click('confirm')
  await waitText(page, '#content', 'Cannot decode')
  await close(page)
  await replace(page, '#file', file('Local take.wav', wav))
  assert.equal(await text('trackName'), 'Local take')
  assert.equal(await text('quantity'), '0')
  await field(page, '#b', '0.25')
  await click('add')
  await page.click('#sectionForm .primary')
  await click('project')
  const link = JSON.parse((await download(page, '#save')).toString())
  assert.match(link.source.hash, /^[a-f0-9]{64}$/)
  assert.equal(link.sections.length, 1)
  await page.reload()
  await page.waitForSelector('#missing')
  assert.ok(await page.isDisabled('#play'))
  const wrong = Buffer.from(wav)
  wrong[128] ^= 1
  const picker = page.waitForEvent('filechooser')
  await click('relink')
  await (await picker).setFiles(file('Local take.wav', wrong))
  await waitText(page, '#content', 'does not match')
  await close(page)
  const again = page.waitForEvent('filechooser')
  await click('relink')
  await (await again).setFiles(file('renamed.wav', wav))
  await page.waitForSelector('#missing', { state: 'hidden' })
  assert.equal(await text('trackName'), 'renamed')
  assert.equal(await val('b'), '00:00.250')
  await click('play')
  await waitText(page, '#feedback', 'Pass 3')
  await click('stop')
  await click('project')
  const standalone = await download(page, '#offline')
  assert.ok(!standalone.includes(Buffer.from('Local take.wav')))
  await writeFile('test-results/offline.html', standalone)
  console.log(
    '✓ malformed files, real WAV decode, autosave, relink mismatch, rename, repeated 250 ms loop',
  )

  const offline = await setup(pathToFileURL('test-results/offline.html').href)
  await offline.click('#play')
  await waitText(offline, '#feedback', 'Pass 1')
  await offline.click('#stop')
  await replace(offline, '#json', json(link), false)
  await offline.waitForSelector('#missing')
  assert.equal(await offline.inputValue('#b'), '00:00.250')
  console.log(
    '✓ downloaded standalone HTML on file:// with bundled audio worker and portable project import',
  )

  const phone = await setup(base, {
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
  })
  await phone.tap('#play')
  await waitText(phone, '#feedback', 'Pass 1')
  await phone.tap('#stop')
  await phone.tap('#add')
  await phone.fill('#sectionName', 'Long section '.repeat(4))
  await phone.tap('#sectionForm .primary')
  assert.equal(await phone.locator('.section-row').count(), 4)
  await phone.tap('#timing')
  await phone.selectOption('#gap', '8')
  await phone.selectOption('#count', '8')
  await phone.tap('#timingForm .primary')
  for (const width of [320, 360, 390, 430, 560, 668, 720, 840, 980, 1024, 1200]) {
    await phone.setViewportSize({ width, height: 844 })
    await phone.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
    const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    assert.equal(overflow, 0, 'overflow at ' + width)
    const widths = await phone.evaluate(() =>
      ['.transport', '.edit-tools', '.status', '.section-row', '.ladder'].map((selector) => {
        const el = document.querySelector(selector)
        return [selector, el.scrollWidth - el.clientWidth]
      }),
    )
    for (const [selector, diff] of widths)
      assert.ok(diff <= 1, selector + ' overflow at ' + width + ' by ' + diff)
  }
  console.log('✓ touch transport, mobile editing, 11 layout widths from 320 to 1200')
  assert.deepEqual(errors, [])
  assert.ok(
    requests.every((url) => url === base),
    JSON.stringify(requests),
  )
  console.log('✓ no page errors or external HTTP requests')
} finally {
  await browser.close()
  app.close()
}
