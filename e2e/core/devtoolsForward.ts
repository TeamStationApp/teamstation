import WebSocket from 'ws'

/**
 * Chrome's DevTools protocol to one page of a leased browser, through the
 * loopback address of the DevTools forward the runner made (`WebSession`'s
 * `devtools`, `e2e/runner/mesh.mjs` devtoolsForwards). Mason serves pages
 * there and no browser-level session.
 */

/** Sends a DevTools command to the page and answers its result. */
export type CdpSend = (
  method: string,
  params?: Record<string, unknown>
) => Promise<unknown>

export interface PageDevtools {
  send: CdpSend
  /** Calls `listener` with each `event`'s parameters, until the function it answers is called. */
  on: (event: string, listener: (params: unknown) => void) => () => void
  close: () => void
}

export interface DevtoolsOptions {
  /** How long the page list, the connection and each command may take. */
  timeoutMs?: number
  /** The wait between two looks for the page. */
  pollMs?: number
}

const TIMEOUT_MS = 30_000

/** The looks for the page: one that is still being redirected changes its address between the two reads. */
const PAGE_LOOKS = 10
const PAGE_POLL_MS = 500

interface ListedPage {
  type?: string
  url?: string
  webSocketDebuggerUrl?: string
}

interface CdpMessage {
  id?: number
  result?: unknown
  error?: { message?: string }
  method?: string
  params?: unknown
}

interface PendingCall {
  resolve: (result: unknown) => void
  reject: (error: Error) => void
}

/** The pages the forward lists. */
async function listPages(
  address: string,
  timeoutMs: number
): Promise<ListedPage[]> {
  const answer = await fetch(`http://${address}/json/list`, {
    signal: AbortSignal.timeout(timeoutMs)
  })
  if (!answer.ok) {
    throw new Error(
      `the DevTools forward's page list answered ${answer.status}`
    )
  }
  return ((await answer.json()) as ListedPage[]).filter(
    page => page.type === 'page'
  )
}

/** The WebSocket address of the page open at `url()`, among the pages the forward lists. */
async function pageSocket(
  address: string,
  url: () => Promise<string>,
  timeoutMs: number,
  pollMs: number
): Promise<string> {
  for (let look = 1; ; look++) {
    const pages = await listPages(address, timeoutMs)
    const open = await url()
    const socket = pages.find(page => page.url === open)?.webSocketDebuggerUrl
    if (socket != null) return socket
    if (look === PAGE_LOOKS) {
      // No address is named: the run's sign-in link holds a token.
      throw new Error(
        `none of the ${pages.length} pages the DevTools forward lists is the run's`
      )
    }
    await new Promise(resolve => setTimeout(resolve, pollMs))
  }
}

/** Connects to the page open at `url()`, over the forward at `address` (`127.0.0.1:<port>`). */
export async function connectPage(
  address: string,
  url: () => Promise<string>,
  options: DevtoolsOptions = {}
): Promise<PageDevtools> {
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS
  const socket = new WebSocket(
    await pageSocket(address, url, timeoutMs, options.pollMs ?? PAGE_POLL_MS),
    { handshakeTimeout: timeoutMs }
  )
  const pending = new Map<number, PendingCall>()
  const listeners = new Map<string, Set<(params: unknown) => void>>()
  let nextId = 1
  let ended: Error | undefined

  const end = (error: Error): void => {
    ended ??= error
    for (const call of pending.values()) call.reject(ended)
    pending.clear()
  }

  await new Promise<void>((resolve, reject) => {
    socket.once('open', resolve)
    socket.once('error', reject)
  })
  socket.on('error', error => {
    end(new Error(`the DevTools connection failed: ${error.message}`))
  })
  socket.on('close', () => {
    end(new Error('the DevTools connection closed'))
  })
  socket.on('message', (data: Buffer) => {
    const message = JSON.parse(data.toString()) as CdpMessage
    if (message.id == null) {
      for (const listener of listeners.get(message.method ?? '') ?? []) {
        listener(message.params)
      }
      return
    }
    const call = pending.get(message.id)
    if (message.error == null) call?.resolve(message.result)
    else call?.reject(new Error(message.error.message ?? 'unknown error'))
  })

  return {
    send: async (method, params = {}) => {
      if (ended != null) throw new Error(`${method}: ${ended.message}`)
      const id = nextId++
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return await new Promise((resolve, reject) => {
          pending.set(id, { resolve, reject })
          timer = setTimeout(() => {
            reject(new Error(`no answer within ${timeoutMs} ms`))
          }, timeoutMs)
          socket.send(JSON.stringify({ id, method, params }))
        })
      } catch (error) {
        throw new Error(`${method}: ${(error as Error).message}`)
      } finally {
        clearTimeout(timer)
        pending.delete(id)
      }
    },
    on: (event, listener) => {
      const heard = listeners.get(event) ?? new Set()
      listeners.set(event, heard.add(listener))
      return () => {
        heard.delete(listener)
      }
    },
    close: () => {
      socket.close()
    }
  }
}
