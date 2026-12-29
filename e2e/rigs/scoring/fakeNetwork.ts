import type { MasonPage } from '../../core/masonPage'
import { type NetworkLog, networkLog } from '../../core/networkLog'
import type { WebSession } from '../../core/spec'
import type { Page } from '../../core/web'
import { reader } from './scoringPage'

/** Mason's network log for the rigs' unit tests, filled by hand. */
export interface FakeNetwork {
  network: NetworkLog
  /** How many entries each read of the log answered. */
  reads: number[]
  /** The browser sends a request. */
  send: (
    method: string,
    url: string
  ) => { answer: (status?: number) => void; fail: () => void }
}

/** Whether `url` holds the parts of Mason's `pattern`, joined by `*`, in order. */
function holds(url: string, pattern: string): boolean {
  let at = 0
  for (const part of pattern.split('*')) {
    const found = url.indexOf(part, at)
    if (found === -1) return false
    at = found + part.length
  }
  return true
}

export function fakeNetwork(): FakeNetwork {
  const entries: any[] = []
  const reads: number[] = []
  const add = (entry: Record<string, unknown>): void => {
    entries.push({
      seq: entries.length + 1,
      time: '2026-01-01T00:00:00.000Z',
      source: 'page',
      tab: 1,
      ...entry
    })
  }
  const network = networkLog({
    getNetworkLog: async ({ since = 0, url = '', types, entries: list }) => {
      const found =
        list === false
          ? []
          : entries.filter(
              entry =>
                entry.seq >= since &&
                (types == null || types.includes(entry.type)) &&
                holds(entry.url, url)
            )
      reads.push(found.length)
      return {
        // As Mason's: every read answers entries of its own.
        data: {
          entries: found.map(entry => ({ ...entry })),
          nextSeq: entries.length + 1,
          dropped: 0
        }
      }
    },
    waitForNetworkIdle: async () => undefined
  })
  return {
    network,
    reads,
    send: (method, url) => {
      const request = { requestId: `r${entries.length + 1}`, method, url }
      add({ ...request, type: 'request', resourceType: 'Fetch' })
      return {
        answer: (status = 200) => {
          add({ ...request, type: 'response', status, finished: true })
        },
        fail: () => {
          add({ ...request, type: 'failed', errorText: 'net::ERR_FAILED' })
        }
      }
    }
  }
}

const pages = new WeakMap<object, Page>()
const readerPage = reader.page
reader.page = web => pages.get(web) ?? readerPage(web)

/** A session of the Mason device `m`, which the rigs read as the test's own `page`. */
export function sessionOver(
  m: unknown,
  page: unknown,
  more: Partial<WebSession> & Record<string, unknown> = {}
): any {
  const web = {} as unknown as MasonPage
  pages.set(web, page as Page)
  return {
    m,
    web,
    network: fakeNetwork().network,
    get page(): never {
      throw new Error('the rig read the puppeteer page')
    },
    ...more
  }
}
