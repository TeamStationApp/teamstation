import { type CutDevice, holdSearchSockets } from '../networkCut'
import { searchFrameLog, type SearchFrames } from './searchRig'

/**
 * Page script: every message the page's search sockets send and hear from now
 * on is kept on `window.__searchFrames`, as [socket, 'sent' or 'received',
 * text]. It goes over `networkCut`'s hold on those sockets, so that a page can
 * be watched and cut. It uses neither ?. nor ??, which sucrase would turn into
 * helpers the page lacks.
 */
export const KEEP_SEARCH_FRAMES = `(() => {
  if (window.__searchFrames != null) return true
  const kept = (window.__searchFrames = [])
  const Real = window.WebSocket
  let count = 0
  function Kept(url, protocols) {
    const socket = protocols === undefined ? new Real(url) : new Real(url, protocols)
    if (String(url).indexOf('/api/v1/search') < 0) return socket
    const id = 'search ' + ++count
    const send = socket.send.bind(socket)
    socket.send = data => {
      kept.push([id, 'sent', String(data)])
      send(data)
    }
    socket.addEventListener('message', event => {
      kept.push([id, 'received', String(event.data)])
    })
    return socket
  }
  Kept.prototype = Real.prototype
  for (const name of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'])
    Object.defineProperty(Kept, name, { value: Real[name] })
  window.WebSocket = Kept
  return true
})()`

/**
 * The search sockets' messages of the page now open, told by the page itself
 * where the browser has no network record to read (mason#77): begin before the
 * page opens a search socket, and `read` before each look at `frames`. The
 * sockets are held for `cutNetwork` too. A page that loads anew loses both.
 */
export async function keepSearchFrames(
  m: CutDevice
): Promise<{ frames: SearchFrames; read: () => Promise<void> }> {
  await holdSearchSockets(m)
  await m.evalBrowserScript({ script: `return ${KEEP_SEARCH_FRAMES}` })
  const log = searchFrameLog()
  return {
    frames: log.frames,
    read: async () => {
      await m.evalBrowserScript({
        script: `return JSON.stringify(window.__searchFrames.splice(0))`,
        output: 'searchFrames'
      })
      const kept = JSON.parse((await m.vars()).searchFrames) as Array<
        [string, 'sent' | 'received', string]
      >
      for (const [socket, way, text] of kept) log[way](socket, text)
    }
  }
}
