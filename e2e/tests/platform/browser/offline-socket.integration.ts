import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { SEARCH_SOCKET_PATH } from '../../../../src/common/search/types'
import { frameJson } from '../../../core/networkLog'
import { defineHarness } from '../../../core/spec'

/** How often the page asks, and how long each of the three parts lasts. */
const EVERY_MS = 100
const PART_MS = 2_000

/** What the page's socket has sent and heard, on `window.__asked`. */
interface Asked {
  sent: number[]
  heard: number[]
  closed: boolean
}

/**
 * What `rigs/networkCut.ts` says of a browser that is offline by emulation:
 * an open WebSocket stays open and goes silent, and answers afterwards.
 * If a later Chrome changes that, this row fails and that comment is wrong.
 */
export default defineHarness({
  id: 'platform/browser/offline-socket',
  title:
    'A Mason browser that is offline by emulation keeps its open WebSocket, which goes silent',
  kind: 'integration',
  covers: ['e2e/rigs/networkCut.ts'],
  stack: 'isolated',
  fixtures: [],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: [] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 1,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'silent-or-not': async ctx => {
      const { m, web, network } = await ctx.browser(
        { width: 900, height: 600 },
        { observeNetwork: true }
      )
      // A page of the app's own origin, whose sockets it takes; the app itself does not run on it.
      await m.openLink({ link: `${ctx.stack.origin}/favicon.png` })
      const since = await network.mark()
      // The search socket answers a frame that is no search with an error that carries its number.
      await web.evaluate(
        async (path: string, every: number) => {
          const asked: Asked = { sent: [], heard: [], closed: false }
          const ws = new WebSocket(`wss://${location.host}${path}`)
          await new Promise((resolve, reject) => {
            ws.onopen = resolve
            ws.onerror = () => {
              reject(new Error('the socket did not open'))
            }
          })
          ws.onmessage = event => {
            asked.heard.push(JSON.parse(String(event.data)).seq)
          }
          ws.onclose = () => {
            asked.closed = true
          }
          setInterval(() => {
            const seq = asked.sent.length + 1
            asked.sent.push(seq)
            ws.send(JSON.stringify({ type: 'nothing', seq }))
          }, every)
          ;(window as any).__asked = asked
        },
        SEARCH_SOCKET_PATH,
        EVERY_MS
      )
      const read = async (): Promise<Asked> =>
        await web.evaluate(() => (window as any).__asked as Asked)
      /** What was sent and heard over one part, read once at each end. */
      const part = async (): Promise<{ sent: number[]; heard: number[] }> => {
        const before = await read()
        await new Promise(resolve => setTimeout(resolve, PART_MS))
        const after = await read()
        return {
          sent: after.sent.slice(before.sent.length),
          heard: after.heard.slice(before.heard.length)
        }
      }
      const online = await part()
      await m.setNetworkConditions({ offline: true })
      const offline = await part()
      const { closed } = await read()
      await m.setNetworkConditions({ offline: false })
      const again = await part()
      const last = await read()
      const logged = async (direction: string): Promise<number[]> =>
        (
          await network.frames(
            {
              url: SEARCH_SOCKET_PATH,
              where: frame => frame.direction === direction
            },
            { since }
          )
        ).map(frame => frameJson(frame).seq as number)
      const [logSent, logHeard] = [
        await logged('sent'),
        await logged('received')
      ]
      const among = (all: number[], some: number[]): number =>
        some.filter(seq => all.includes(seq)).length
      const report = {
        userAgent: await web.evaluate(() => navigator.userAgent),
        online: { sent: online.sent.length, heard: online.heard.length },
        offline: {
          sent: offline.sent.length,
          heard: offline.heard.length,
          closed,
          logSaysSent: among(logSent, offline.sent),
          logSaysReceived: among(logHeard, offline.sent),
          // The answers to the offline frames that came once it was online again.
          heardLater: among(last.heard, offline.sent)
        },
        again: { sent: again.sent.length, heard: again.heard.length },
        closedAtEnd: last.closed
      }
      writeFileSync(
        ctx.artifact('offline-socket.json'),
        JSON.stringify(report, null, 2)
      )
      console.error(JSON.stringify(report))
      expect(online.heard.length, 'answers online').greaterThan(10)
      expect(offline.sent.length, 'frames asked offline').greaterThan(10)
      expect(closed, 'closed while offline').equals(false)
      // One answer may have been on its way when the browser went offline.
      expect(offline.heard.length, 'answers offline').at.most(1)
      expect(again.heard.length, 'answers online again').greaterThan(10)
      expect(
        report.offline.heardLater,
        'answers to the offline frames, once online'
      ).equals(offline.sent.length)
    }
  }
})
