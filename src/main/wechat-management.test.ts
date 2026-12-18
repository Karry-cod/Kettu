import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { wechatManagementUrl } from './wechat-management'

const servers: Server[] = []
const dirs: string[] = []

async function serve(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<{ port: number; url: string }> {
  const server = createServer((request, response) => handler(request, response))
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected a TCP port')
  return { port: address.port, url: `http://127.0.0.1:${address.port}/` }
}

function stateHandler(state: () => unknown, contentType = 'application/json') {
  return (request: IncomingMessage, response: ServerResponse) => {
    if (request.url !== '/api/state') {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, { 'Content-Type': contentType })
    response.end(JSON.stringify(state()))
  }
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve())
          server.closeAllConnections()
        }),
    ),
  )
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('the WeChat bridge management page', () => {
  it('returns the page URL of a bridge running on a configured port', async () => {
    const { port, url } = await serve(
      stateHandler(() => ({ pageUrl: url, hostRunning: true, connected: false })),
    )
    const dir = await mkdtemp(join(tmpdir(), 'kettu-wechat-'))
    dirs.push(dir)
    await writeFile(join(dir, 'settings.json'), JSON.stringify({ port }))

    await expect(
      wechatManagementUrl({ env: { KETTU_WECHAT_DATA_DIR: dir }, ports: [] }),
    ).resolves.toBe(url)
  })

  it('reads the port under KETTU_WECHAT_ROOT when no data directory is set', async () => {
    const { port, url } = await serve(
      stateHandler(() => ({ pageUrl: url, hostRunning: true, connected: true })),
    )
    const root = await mkdtemp(join(tmpdir(), 'kettu-wechat-root-'))
    dirs.push(root)
    const dir = join(root, 'Cache', 'wechat-bridge')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'settings.json'), JSON.stringify({ port }))

    await expect(
      wechatManagementUrl({ env: { KETTU_WECHAT_ROOT: root }, ports: [] }),
    ).resolves.toBe(url)
  })

  it('rejects other local services and malformed bridge states', async () => {
    let state: unknown = null
    let contentType = 'application/json'
    const { port, url } = await serve((request, response) => {
      if (request.url !== '/api/state') {
        response.writeHead(404).end()
        return
      }
      response.writeHead(200, { 'Content-Type': contentType })
      response.end(JSON.stringify(state))
    })
    const lookup = () => wechatManagementUrl({ env: {}, ports: [port] })

    state = { pageUrl: url, hostRunning: true, connected: false }
    contentType = 'text/html'
    await expect(lookup()).resolves.toBeNull()

    contentType = 'application/json'
    for (const invalid of [
      null,
      { pageUrl: url, hostRunning: false, connected: false },
      { pageUrl: url, hostRunning: true, connected: 'no' },
      { pageUrl: 'http://127.0.0.1:1/', hostRunning: true, connected: false },
      { pageUrl: `${url}api/state`, hostRunning: true, connected: false },
      { hostRunning: true, connected: false },
    ]) {
      state = invalid
      await expect(lookup()).resolves.toBeNull()
    }
  })

  it('returns null when no bridge is running', async () => {
    const { port } = await serve(() => undefined)
    await new Promise<void>((resolve) => servers.pop()!.close(() => resolve()))

    await expect(wechatManagementUrl({ env: {}, ports: [port] })).resolves.toBeNull()
  })
})
