import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

export function server() {
  return createServer(async (req, res) => {
    const path = req.url.split('?')[0]
    if (path === '/' || path === '/riffstairs') {
      res.writeHead(302, { Location: '/riffstairs/' }).end()
    } else if (
      ['/riffstairs/', '/riffstairs/index.html', '/riffstairs/riffstairs.html'].includes(path)
    ) {
      try {
        const html = await readFile('dist/index.html')
        res
          .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
          .end(html)
      } catch {
        res.writeHead(404).end('Run npm run build first.')
      }
    } else res.writeHead(404).end()
  })
}
if (pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.PORT || 4173)
  server().listen(port, '127.0.0.1', () =>
    console.log('Riffstairs at http://127.0.0.1:' + port + '/riffstairs/'),
  )
}
