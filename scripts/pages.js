import { copyFile, readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

if (process.argv.includes('--check')) {
  const bundle = await readFile('dist/index.html')
  const page = await readFile('docs/index.html')
  assert.ok(bundle.equals(page), 'Run npm run pages and commit the refreshed docs/index.html')
  console.log('GitHub Pages bundle matches the source build')
} else {
  await copyFile('dist/index.html', 'docs/index.html')
}
