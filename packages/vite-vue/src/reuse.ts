import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { resolve } from 'node:path'
import type { ViteDevServer } from 'vite'

const probe = '/.well-known/collect-i18n'
const challenge = 'x-collect-i18n-challenge'
const signature = 'x-collect-i18n-proof'
const baseHeader = 'x-collect-i18n-base'

function proof(token: string, root: string, origin: string, base: string, nonce: string): Buffer {
  return createHmac('sha256', token)
    .update(JSON.stringify([probe, resolve(root), origin, base, nonce]))
    .digest()
}

// Opt in on the server as well as the CLI. Never embed the secret or project
// path in the browser runtime. Bind the proof to the socket, not the Host header.
export function registerServerProbe(server: ViteDevServer, root: string): void {
  const token = process.env.COLLECT_I18N_SERVER_TOKEN
  if (!token || token.length < 32) return
  server.middlewares.use((req, res, next) => {
    const nonce = req.headers[challenge]
    if (req.method !== 'HEAD' || req.url !== probe || typeof nonce !== 'string' || !/^[a-f0-9]{64}$/.test(nonce)) return next()
    const host = req.socket.localAddress?.replace(/^::ffff:/, '')
    if (host !== '127.0.0.1' && host !== '::1') return next()
    const protocol = server.config.server.https ? 'https' : 'http'
    const origin = new URL(`${protocol}://${host === '::1' ? '[::1]' : host}:${req.socket.localPort}`).origin
    const base = encodeURIComponent(server.config.base)
    res.writeHead(204, {
      'cache-control': 'no-store',
      [baseHeader]: base,
      [signature]: proof(token, root, origin, base, nonce).toString('hex'),
    })
    res.end()
  })
}

/** Verify the project and Marker plugin before opening a browser with project cookies. */
export async function verifyExistingViteServer(root: string, origin: string): Promise<string> {
  const token = process.env.COLLECT_I18N_SERVER_TOKEN
  const url = new URL(origin)
  if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('复用 Vite 服务仅支持本机回环地址')
  }
  if (!token || token.length < 32) throw new Error('复用 Vite 服务需要两端设置同一个至少 32 字符的随机 COLLECT_I18N_SERVER_TOKEN')
  const nonce = randomBytes(32).toString('hex')
  const response = await fetch(new URL(probe, url.origin), {
    method: 'HEAD', headers: { [challenge]: nonce }, redirect: 'manual', signal: AbortSignal.timeout(3000),
  }).catch(() => undefined)
  const base = response?.headers.get(baseHeader)
  const received = response?.headers.get(signature)
  if (response?.status !== 204 || !base || !received || !/^[a-f0-9]{64}$/.test(received)
    || !timingSafeEqual(Buffer.from(received, 'hex'), proof(token, root, url.origin, base, nonce))) {
    throw new Error(`无法确认 ${url.origin} 是当前项目的 Key Marker 服务。请检查插件和共享令牌，或取消 COLLECT_I18N_REUSE_SERVER 以自动启动独立服务。`)
  }
  return decodeURIComponent(base)
}
