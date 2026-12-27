import { chromium } from 'playwright'
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import { server } from '../scripts/serve.js'
const app = server().listen(0, '127.0.0.1')
await once(app, 'listening')
const base = 'http://127.0.0.1:' + app.address().port + '/riffstairs/'
const browser = await chromium.launch({ args: ['--mute-audio'] })
const errors = [],
  requests = []
async function setup(url, settings = {}) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    acceptDownloads: true,
    ...settings,
  })
  await context.addInitScript(() => {
    // Silence final output independently of Chromium's mute flag while testing
    // real buffer scheduling. No physical microphone, input or speakers needed.
    const connect = AudioNode.prototype.connect
    window.scheduled = []
    window.AudioContext = class extends AudioContext {
      constructor(options = {}) {
        super({ ...options, sinkId: { type: 'none' } })
      }
    }
    AudioNode.prototype.connect = function (destination, ...args) {
      // Offline contexts produce a buffer only. Leave their samples intact
      // so tests can check the browser's final mix after resampling.
      if (
        destination instanceof AudioDestinationNode &&
        !(this.context instanceof OfflineAudioContext)
      ) {
        const mute = this.context.createGain()
        mute.gain.value = 0
        connect.call(mute, destination)
        return connect.call(this, mute, ...args)
      }
      return connect.call(this, destination, ...args)
    }
    const { start, stop } = AudioBufferSourceNode.prototype
    const entries = new WeakMap()
    AudioBufferSourceNode.prototype.start = function (at, ...args) {
      if (!(this.context instanceof OfflineAudioContext)) {
        const entry = {
          at,
          length: this.buffer.duration,
          rate: this.buffer.sampleRate,
          outputRate: this.context.sampleRate,
          signal: this.buffer.getChannelData(0).some((v) => Math.abs(v) > 0.01),
        }
        entries.set(this, entry)
        window.scheduled.push(entry)
      }
      return start.call(this, at, ...args)
    }
    AudioBufferSourceNode.prototype.stop = function (when = 0) {
      const entry = entries.get(this)
      if (entry) entry.end = when
      return stop.call(this, when)
    }
  })
  return newTab(context, url)
}
export async function newTab(context, url = base) {
  const page = await context.newPage()
  page.setDefaultTimeout(5500)
  page.on('pageerror', (err) => {
    console.error(err)
    errors.push(err.message)
  })
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      console.error(msg.text())
      errors.push(msg.text())
    }
  })
  page.on('request', (req) => {
    if (/^https?:/.test(req.url())) requests.push(req.url())
  })
  await page.goto(url)
  await page.locator('#rows .section-row').first().waitFor()
  await page.evaluate(() => document.fonts.ready)
  return page
}
const file = (name, buffer, mimeType = 'audio/wav') => ({ name, buffer, mimeType })
const json = (p) => file('song.riffstairs.json', Buffer.from(JSON.stringify(p)), 'application/json')
const waitText = (page, id, word) =>
  page.waitForFunction(([id, word]) => document.querySelector(id).textContent.includes(word), [id, word])
const close = (page) => page.click('#close')
async function download(page, id) {
  const pending = page.waitForEvent('download')
  await page.click(id)
  const result = await pending
  return readFile(await result.path())
}
async function field(page, id, value) {
  await page.fill(id, String(value))
  await page.press(id, 'Enter')
}
async function replace(page, selector, input, confirm = true) {
  await page.setInputFiles(selector, input)
  if (confirm) await page.click('#confirm')
  await page.waitForSelector('dialog:not([open])', { state: 'attached' })
}
export {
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
}
