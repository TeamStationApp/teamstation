import { HarnessError } from '../core/result'

/**
 * The network of a page already open, really slowed and really cut. A
 * browser's emulated offline and latency (`setNetworkConditions`) are not a
 * lost connection: its requests are still answered. Latency does not slow an
 * open WebSocket, and offline does not close it: offline it goes silent, and
 * what was asked on it meanwhile is answered once the browser is online again
 * (`platform/browser/offline-socket` measures it; seen on Chrome 159). The
 * page and the browser's log cannot tell whether the server got it before
 * then. So requests are blocked as well, the page's search sockets are slowed
 * and cut in the page, and `networkIsCut` proves it before a row says anything
 * about being offline.
 */

/** The parts of a browser's maestro-d device this file uses. */
export interface CutDevice {
  setNetworkConditions: (conditions: {
    offline?: boolean
    latency?: number
  }) => Promise<unknown>
  blockNetwork: (options: { patterns: string[] }) => Promise<unknown>
  clearNetworkMocks: () => Promise<unknown>
  evalBrowserScript: (options: {
    script: string
    output?: string
  }) => Promise<unknown>
  vars: () => Promise<Record<string, string>>
}

/**
 * Page script: the search sockets opened from now on are held on
 * `window.__searchSockets`: `wait` holds each message back that many ms, and
 * `cut` closes those open and each one opened, as a lost connection does. An
 * app that lets a socket go before a held message is due never hears it.
 */
export const HOLD_SEARCH_SOCKETS = `(() => {
  if (window.__searchSockets != null) return true
  const net = { wait: 0, off: false, all: [] }
  net.cut = off => {
    net.off = off
    if (off) for (const socket of net.all) socket.close()
  }
  window.__searchSockets = net
  const Real = window.WebSocket
  function Held(url, protocols) {
    const socket = protocols === undefined ? new Real(url) : new Real(url, protocols)
    if (String(url).indexOf('/api/v1/search') < 0) return socket
    net.all.push(socket)
    let heard = null
    Object.defineProperty(socket, 'onmessage', {
      configurable: true,
      get: () => heard,
      set: handler => { heard = handler }
    })
    socket.addEventListener('message', event => {
      const handler = heard
      const deliver = () => {
        if (handler != null && handler === heard) handler.call(socket, event)
      }
      if (net.wait > 0) setTimeout(deliver, net.wait)
      else deliver()
    })
    if (net.off) socket.close()
    return socket
  }
  Held.prototype = Real.prototype
  for (const name of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'])
    Object.defineProperty(Held, name, { value: Real[name] })
  window.WebSocket = Held
  return true
})()`

/** Reads `expression` out of the page. */
async function read<T>(m: CutDevice, expression: string): Promise<T> {
  await m.evalBrowserScript({
    script: `return JSON.stringify(${expression})`,
    output: 'networkCut'
  })
  return JSON.parse((await m.vars()).networkCut) as T
}

/** Holds the search sockets the open page opens from now on. */
export async function holdSearchSockets(m: CutDevice): Promise<void> {
  await m.evalBrowserScript({ script: `return ${HOLD_SEARCH_SOCKETS}` })
}

/** Slows the page's requests and its held search sockets by `latency` ms, or with 0 no longer. */
export async function slowNetwork(
  m: CutDevice,
  latency: number
): Promise<void> {
  await m.setNetworkConditions({ latency })
  await m.evalBrowserScript({
    script: `window.__searchSockets.wait = ${latency}; return ''`
  })
}

/** Cuts the page off from the API and its search, and proves it; or lets both by again. */
export async function cutNetwork(m: CutDevice, off: boolean): Promise<void> {
  await m.evalBrowserScript({
    script: `window.__searchSockets.cut(${off}); return ''`
  })
  if (!off) {
    await m.clearNetworkMocks()
    await m.setNetworkConditions({ offline: false })
    return
  }
  await m.blockNetwork({ patterns: ['*/api/*'] })
  await m.setNetworkConditions({ offline: true })
  await networkIsCut(m)
}

/**
 * Fails unless a request the page makes now is refused and none of its held
 * search sockets is open.
 */
export async function networkIsCut(
  m: CutDevice,
  timeout = 10000
): Promise<void> {
  await m.evalBrowserScript({
    script: `window.__cutProbe = 'no answer'; fetch('/api/v1/me', { cache: 'no-store' }).then(answer => { window.__cutProbe = 'answered ' + answer.status }, () => { window.__cutProbe = 'refused' }); return ''`
  })
  const end = Date.now() + timeout
  for (;;) {
    const seen = await read<{ request: string; open: number }>(
      m,
      `{ request: window.__cutProbe, open: window.__searchSockets.all.filter(socket => socket.readyState < 2).length }`
    )
    if (seen.request === 'refused' && seen.open === 0) return
    if (seen.request.startsWith('answered') || Date.now() > end)
      throw new HarnessError(
        `the page is not cut off: its request was ${seen.request}, and ${seen.open} search socket(s) are open`
      )
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}
