import type { WebSession } from '../../core/spec'
import type { Read } from './homeLogic'

/** A socket frame's fields a scenario reads. */
export interface Frame {
  type?: string
  scope?: string
  gameId?: string
  kind?: string
}

/** One browser session's API reads and socket frames, on the browser's clock. */
export interface Watched {
  reads: Read[]
  frames: Array<{ at: number; text: string; frame: Frame }>
}

/** Records the page's GETs to the API and the change frames it hears. */
export async function watch(
  session: WebSession,
  origin: string,
  name: string,
  print: (line: string) => void
): Promise<Watched> {
  const watched: Watched = { reads: [], frames: [] }
  const apiPath = '/api/v1'
  const cdp = await session.page.createCDPSession()
  await cdp.send('Network.enable')
  cdp.on('Network.requestWillBeSent', event => {
    const url = new URL(event.request.url)
    if (event.request.method !== 'GET' || url.origin !== origin) return
    if (!url.pathname.startsWith(apiPath)) return
    const path = url.pathname.slice(apiPath.length) + url.search
    watched.reads.push({ at: event.timestamp, path })
    print(`  ${name} read ${path}`)
  })
  cdp.on('Network.webSocketFrameReceived', event => {
    const text = event.response.payloadData
    let frame: Frame
    try {
      frame = JSON.parse(text) as Frame
    } catch {
      return
    }
    if (frame.type !== 'change' && frame.type !== 'changed') return
    watched.frames.push({ at: event.timestamp, text, frame })
    print(
      `  ${name} heard ${frame.type === 'change' ? `change ${frame.kind ?? ''}` : text}`
    )
  })
  return watched
}
