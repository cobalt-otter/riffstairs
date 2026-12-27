import { createHash } from 'node:crypto'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { build } from 'esbuild'
import { icons } from 'lucide'

const read = (path) => readFile(path, 'utf8')
const data = async (path, type) =>
  'data:' + type + ';base64,' + (await readFile(path)).toString('base64')
const bundle = async (entry, define = {}) =>
  (
    await build({
      entryPoints: [entry],
      bundle: true,
      write: false,
      minify: true,
      target: 'es2022',
      format: 'iife',
      legalComments: 'none',
      define,
    })
  ).outputFiles[0].text
const library = {}
for (const name of [
  'FolderOpen',
  'ChevronDown',
  'ChevronRight',
  'Undo2',
  'Redo2',
  'Keyboard',
  'History',
  'Github',
  'SlidersHorizontal',
  'Magnet',
  'ZoomIn',
  'ZoomOut',
  'Maximize',
  'Play',
  'Pause',
  'Square',
  'SkipBack',
  'SkipForward',
  'Repeat2',
  'Volume2',
  'VolumeX',
  'Lock',
  'LockOpen',
  'Plus',
  'Minus',
  'ListMusic',
  'GripVertical',
  'Pencil',
  'Trash2',
  'Check',
  'X',
  'ArrowUp',
  'ArrowDown',
  'Clock3',
  'Music2',
  'Headphones',
  'Download',
  'Upload',
  'FileMusic',
  'FileJson',
  'Printer',
  'CircleHelp',
  'ArrowRight',
  'AudioLines',
  'RotateCcw',
  'ChartNoAxesColumnIncreasing',
  'Timer',
  'ChevronUp',
  'LoaderCircle',
  'Settings2',
  'ListStart',
  'BookOpen',
  'ShieldCheck',
  'CircleAlert',
  'Crosshair',
]) {
  if (!icons[name]) throw Error('Missing icon ' + name)
  library[name] = icons[name]
    .map(
      ([tag, attrs]) =>
        '<' +
        tag +
        ' ' +
        Object.entries(attrs)
          .map(([k, v]) => k + '="' + v + '"')
          .join(' ') +
        '/>',
    )
    .join('')
}
library.Metronome = '<path d="m3 21 5-18h6l5 18zM5 15h12M11 15l9-11M16 6l4 3"/>'
const worker = await bundle('src/worker.js')
const app = await bundle('src/main.js', {
  WORKER_SOURCE: JSON.stringify(worker),
  ICONS: JSON.stringify(library),
})
const font = await data(
  'node_modules/@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2',
  'font/woff2',
)
const mark = await data('artwork/mark.svg', 'image/svg+xml')
const cover = await data('artwork/cover.svg', 'image/svg+xml')
const notices = await Promise.all(['LICENSE', 'licenses/lucide.txt', 'licenses/dm-sans.txt'].map(read))
const styles = (await read('src/style.css')).replace('FONT_URL', font)
const document = (await read('src/index.html'))
  .replaceAll('MARK_URL', mark)
  .replace('COVER_URL', cover)
  .replace('/*STYLE*/', () => styles)
  .replace('/*SCRIPT*/', () => app.replace(/<\/script/gi, '<\\/script'))
  .replace('LICENSE_TERMS', () => notices.join('\n\n').replaceAll('&', '&amp;').replaceAll('<', '&lt;'))

const matches = [...document.matchAll(/<script>([\s\S]*?)<\/script>/g)]
if (matches.length !== 1) throw Error('Expected one embedded application script')
const hash = createHash('sha256').update(matches[0][1].replaceAll('\r\n', '\n')).digest('base64')
const result = document.replace("script-src 'unsafe-inline'", "script-src 'sha256-" + hash + "'")
await mkdir('dist', { recursive: true })
await Promise.all(['index.html', 'riffstairs.html'].map((name) => writeFile('dist/' + name, result)))
console.log(
  'Built dist/index.html and dist/riffstairs.html (' +
    Math.ceil(Buffer.byteLength(result) / 1024) +
    ' KiB each)',
)
