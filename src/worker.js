import { blocks, renderWav } from './audio.js'
let channels, rate, stream, settings
self.onmessage = ({ data }) => {
  const { type, p, steps, repeat, id } = data
  try {
    if (type === 'load') {
      channels = data.channels
      rate = data.rate
      stream = null
    } else if (type === 'export') {
      let last = -1
      const buffer = renderWav(channels, rate, p, steps, (f) => {
        const percent = Math.floor(f * 100)
        if (percent !== last) postMessage({ id, progress: (last = percent) })
      })
      postMessage({ id, buffer }, [buffer])
    } else {
      if (type === 'start') {
        settings = p
        stream = blocks(channels, rate, settings, steps, repeat, undefined, data.upsample)
      } else settings.bpm = data.bpm
      const { value, done } = stream.next()
      postMessage({ id, value, done }, done ? [] : [...value.music, value.tick].map((arr) => arr.buffer))
    }
  } catch (error) {
    postMessage({ id, error: error.message })
  }
}
