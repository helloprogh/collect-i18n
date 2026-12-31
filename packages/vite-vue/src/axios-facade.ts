/** The real Axios object, exports and normal HTTP transports stay intact.
 * Only an explicit collector adapter plan installs the temporary interceptor.
 * It runs after user request interceptors and transforms, at the adapter
 * boundary where the final method, parameters and payload are available. */
export const axiosFacade = `
import axios from 'axios'
export * from 'axios'
export default axios

const reply = globalThis.__COLLECT_I18N_AXIOS__
if (typeof window !== 'undefined' && window === window.top && typeof reply === 'function') {
  const installed = new WeakSet()
  function install(client) {
    if (!client?.interceptors?.request || !client.getUri || installed.has(client)) return client
    installed.add(client)
    if (typeof client.create === 'function') {
      const create = client.create
      client.create = function (...args) { return install(create.apply(this, args)) }
    }
    client.interceptors.request.use(config => {
      const original = config.adapter
      if (typeof original !== 'function') return config
      config.adapter = async function (request) {
        const url = new URL(client.getUri(request), location.href)
        url.hash = ''
        url.username = ''
        url.password = ''
        const result = await reply('request', {
          url: url.href, method: String(request.method || 'GET').toUpperCase(),
          contentType: request.headers?.get?.('Content-Type') || request.headers?.['Content-Type'],
          data: typeof request.data === 'string' ? request.data : undefined,
        })
        request.adapter = original
        if (result === 'pass') return original(request)
        if (!result || result === 'blocked') throw new Error('Collector blocked an unmatched adapter request')
        const cancelled = request.signal?.aborted || !!request.cancelToken?.reason
        const response = {
          data: result.data, status: result.status, statusText: '',
          headers: result.headers || { 'content-type': 'application/json' },
          config: request, request: {},
        }
        if (!await reply('finish', result.ticket, !cancelled)) throw new Error('Collector adapter request expired')
        if (!request.validateStatus || request.validateStatus(result.status)) return response
        const message = 'Request failed with status code ' + result.status
        const code = result.status >= 500 ? 'ERR_BAD_RESPONSE' : 'ERR_BAD_REQUEST'
        if (axios.AxiosError) throw new axios.AxiosError(message, code, request, response.request, response)
        throw Object.assign(new Error(message), { isAxiosError: true, config: request, response, code })
      }
      return config
    }, undefined, { synchronous: true })
    return client
  }
  install(axios)
}
`
