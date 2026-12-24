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
  /** How the reads `keep` picks ended, with no text for one that failed. */
  ends: Map<Read, { at: number; text?: string }>
}

/**
 * Records the page's GETs to the API and the change frames it hears, and the
 * answers to the reads of the paths `keep` picks.
 */
export async function watch(
  session: WebSession,
  origin: string,
  name: string,
  print: (line: string) => void,
  keep: (path: string) => boolean = () => false
): Promise<Watched> {
  const watched: Watched = { reads: [], frames: [], ends: new Map() }
  /** The reads picked and still out, by request, and whether one is refused. */
  const out = new Map<string, { read: Read; ok: boolean }>()
  const apiPath = '/api/v1'
  const cdp = await session.page.createCDPSession()
  await cdp.send('Network.enable')
  cdp.on('Network.requestWillBeSent', event => {
    const url = new URL(event.request.url)
    if (event.request.method !== 'GET' || url.origin !== origin) return
    if (!url.pathname.startsWith(apiPath)) return
    const path = url.pathname.slice(apiPath.length) + url.search
    const read = { at: event.timestamp, path }
    watched.reads.push(read)
    if (keep(path)) out.set(event.requestId, { read, ok: false })
    print(`  ${name} read ${path}`)
  })
  cdp.on('Network.responseReceived', event => {
    const kept = out.get(event.requestId)
    if (kept != null) kept.ok = event.response.status < 400
  })
  cdp.on('Network.loadingFailed', event => {
    const kept = out.get(event.requestId)
    out.delete(event.requestId)
    if (kept != null) watched.ends.set(kept.read, { at: event.timestamp })
  })
  cdp.on('Network.loadingFinished', event => {
    const kept = out.get(event.requestId)
    out.delete(event.requestId)
    if (kept == null) return
    const end: { at: number; text?: string } = { at: event.timestamp }
    if (!kept.ok) {
      watched.ends.set(kept.read, end)
      return
    }
    cdp
      .send('Network.getResponseBody', { requestId: event.requestId })
      .then(({ body, base64Encoded }) => {
        end.text = base64Encoded ? Buffer.from(body, 'base64').toString() : body
        watched.ends.set(kept.read, end)
      })
      .catch((error: unknown) => {
        print(
          `  ${name} lost the answer to ${kept.read.path}: ${String(error)}`
        )
      })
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
