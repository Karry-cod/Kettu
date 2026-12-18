import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const BRIDGE_PORT = 17520
const BRIDGE_PORT_ATTEMPTS = 10
const PROBE_TIMEOUT_MS = 1200

export interface WechatBridgeLookup {
  env?: NodeJS.ProcessEnv
  /** Ports tried after any configured port; the bridge's default range by default. */
  ports?: readonly number[]
}

function isPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1024 && value <= 65535
}

function defaultPorts(): number[] {
  return Array.from({ length: BRIDGE_PORT_ATTEMPTS }, (_, index) => BRIDGE_PORT + index)
}

/** Reads the non-secret port from the bridge data directories the environment names. */
async function configuredPorts(env: NodeJS.ProcessEnv): Promise<number[]> {
  const dirs: string[] = []
  const dataDir = env.KETTU_WECHAT_DATA_DIR?.trim()
  if (dataDir) dirs.push(dataDir)
  const root = env.KETTU_WECHAT_ROOT?.trim()
  if (root) dirs.push(join(root, 'Cache', 'wechat-bridge'))
  const ports: number[] = []
  for (const dir of dirs) {
    try {
      const settings: unknown = JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8'))
      if (
        typeof settings === 'object' &&
        settings !== null &&
        'port' in settings &&
        isPort(settings.port)
      ) {
        ports.push(settings.port)
      }
    } catch {
      // The bridge uses its default port before it first writes settings.
    }
  }
  return ports
}

function isBridgeState(state: unknown, url: string): boolean {
  return (
    typeof state === 'object' &&
    state !== null &&
    'pageUrl' in state &&
    state.pageUrl === url &&
    'hostRunning' in state &&
    state.hostRunning === true &&
    'connected' in state &&
    typeof state.connected === 'boolean'
  )
}

async function bridgeAt(port: number): Promise<string | null> {
  const url = `http://127.0.0.1:${port}/`
  try {
    const response = await fetch(`${url}api/state`, {
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json'))
      return null
    return isBridgeState(await response.json(), url) ? url : null
  } catch {
    return null
  }
}

/**
 * The running local bridge's scan and status page, or null when no bridge answers. Only the
 * bridge's non-secret port is read; the state response stays in main and is checked before the
 * fixed loopback URL is returned.
 */
export async function wechatManagementUrl(lookup: WechatBridgeLookup = {}): Promise<string | null> {
  const env = lookup.env ?? process.env
  const ports = [...new Set([...(await configuredPorts(env)), ...(lookup.ports ?? defaultPorts())])]
  const urls = await Promise.all(ports.map(bridgeAt))
  return urls.find((url) => url !== null) ?? null
}
