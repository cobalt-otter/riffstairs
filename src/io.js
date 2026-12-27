import { limit, minimum, validate } from './model.js'

const maxBytes = 100 * 1024 * 1024
// Always compare to the decoded file's own metadata. A project may retain its
// original timeline across small browser padding differences, but it cannot
// be used as the reference duration for linking another project.
export function checkRecording(expected, { size, hash, name, duration }) {
  if (size !== expected.size) throw Error('File size differs. Relink the original recording.')
  if (expected.hash && expected.hash !== hash) {
    throw Error(
      hash
        ? 'Audio does not match this project. Select the original file.'
        : 'This browser cannot verify this recording. Open the app over HTTPS or localhost.',
    )
  }
  if (!expected.hash && name !== expected.name)
    throw Error('Choose the original filename for this project.')
  if (Math.abs(expected.duration - duration) > 0.05 + 1e-9) {
    throw Error('Decoded length differs by over 50 ms. Try the original browser.')
  }
}
export async function decode(file, expected) {
  if (!file.size || file.size > maxBytes) throw Error('Choose a non-empty recording up to 100 MiB.')
  if (expected && file.size !== expected.size)
    throw Error('File size differs. Relink the original recording.')
  const bytes = await file.arrayBuffer()
  let hash
  if (globalThis.crypto?.subtle) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    hash = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')
  }
  let buffer
  try {
    buffer = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(bytes)
  } catch {
    throw Error('Cannot decode this file here. Try an unprotected PCM WAV or MP3.')
  }
  if (buffer.duration < minimum || buffer.duration > limit || buffer.numberOfChannels > 2) {
    throw Error('Use mono or stereo audio between 0.12 seconds and 12 minutes.')
  }
  const source = { kind: 'file', name: file.name, size: file.size, duration: buffer.duration, hash }
  if (expected) checkRecording(expected, source)
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i))
  if (channels.some((channel) => channel.some((n) => !Number.isFinite(n))))
    throw Error('Recording contains invalid samples.')
  return { source, recording: { channels, rate: buffer.sampleRate, source } }
}
export async function readProject(file) {
  if (!file.size || file.size > 512 * 1024) throw Error('Choose a Riffstairs project up to 512 KiB.')
  let parsed
  try {
    parsed = JSON.parse(await file.text())
  } catch {
    throw Error('Could not read this project. Choose a Riffstairs JSON file.')
  }
  return validate(parsed)
}

export function saveFile(data, filename, type) {
  const url = URL.createObjectURL(new Blob([data], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
