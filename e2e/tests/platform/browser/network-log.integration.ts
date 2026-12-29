import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { SEARCH_SOCKET_PATH } from '../../../../src/common/search/types'
import { exchangeLine, frameJson } from '../../../core/networkLog'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'

/** What a button of the page does, and the text the page shows once it has. */
interface Action {
  label: string
  /** Runs in the page, where `FOLDER` is the run's own path. */
  script: string
}

interface Opened {
  session: WebSession
  origin: string
  folder: string
  /** Taps an action and waits until the page says it is done. */
  run: (action: Action) => Promise<void>
}

const READ: Action = {
  label: 'Read',
  script: "await (await fetch(FOLDER + '/read')).json()"
}
const WRITE: Action = {
  label: 'Write',
  script:
    "await fetch(FOLDER + '/write', { method: 'POST', body: JSON.stringify({ inning: 3 }) })"
}
const MOVED: Action = {
  label: 'Follow',
  script: "await (await fetch(FOLDER + '/moved')).json()"
}
const REFUSED: Action = {
  label: 'Refused',
  script: "await (await fetch(FOLDER + '/refused')).json()"
}
const POPUP: Action = {
  label: 'Popup',
  script: "window.open(FOLDER + '/popup')"
}
const BLOCKED: Action = {
  label: 'Blocked',
  script: "await fetch(FOLDER + '/blocked').catch(() => undefined)"
}
const UNREACHED: Action = {
  label: 'Unreached',
  // A name that never resolves (RFC 6761).
  script: "await fetch('https://closed.invalid/gone').catch(() => undefined)"
}
const ACTIONS = [READ, WRITE, MOVED, REFUSED, POPUP, BLOCKED, UNREACHED]

/** Opens a browser that keeps response bodies on this run's own page, served by the stack's `pages` stand-in. */
async function open(ctx: HarnessContext): Promise<Opened> {
  const control = ctx.stack.control
  const pagesOrigin = ctx.stack.pagesOrigin
  if (control == null || pagesOrigin == null)
    throw new BlockedError('this stack has no pages stand-in')
  const origin = pagesOrigin.replace(/\/+$/, '')
  const folder = `/network-log-${randomUUID()}`
  const json = (
    value: unknown
  ): { type: string; body: string; headers: Record<string, string> } => ({
    type: 'application/json',
    body: JSON.stringify(value),
    headers: { 'Cache-Control': 'no-store' }
  })
  await control.pages.script({
    [`${folder}/`]: {
      type: 'text/html',
      body: `<!doctype html><html><body><h1>Network page</h1>
        ${ACTIONS.map(({ label }) => `<button>${label}</button>`).join('\n')}
        <p>Ready</p><script>
          const FOLDER = ${JSON.stringify(folder)};
          const actions = {${ACTIONS.map(
            ({ label, script }) => `${label}: async () => { ${script} }`
          ).join(',')}};
          for (const button of document.querySelectorAll('button'))
            button.onclick = async () => {
              await actions[button.textContent]();
              document.querySelector('p').textContent =
                'Done: ' + button.textContent;
            };
        </script></body></html>`,
      headers: { 'Cache-Control': 'no-store' }
    },
    [`${folder}/popup`]: {
      type: 'text/html',
      body: '<!doctype html><html><body><h1>Second tab</h1></body></html>',
      headers: { 'Cache-Control': 'no-store' }
    },
    [`${folder}/read`]: json({ runs: 4 }),
    [`${folder}/moved`]: {
      ...json({}),
      status: 302,
      headers: { location: `${folder}/read` }
    },
    [`${folder}/refused`]: { ...json({ error: 'not yours' }), status: 403 }
  })
  const session = await ctx.browser(
    { width: 900, height: 600 },
    { observeNetwork: 'bodies' }
  )
  await session.m.openLink({ link: `${origin}${folder}/` })
  await session.m.assertVisible({ text: 'Network page' })
  return {
    session,
    origin,
    folder,
    run: async ({ label }) => {
      await session.m.tapOn({ text: `^${label}$` })
      await session.m.assertVisible({ text: `Done: ${label}` })
    }
  }
}

/** Keeps what the log answered in the run's directory, a line each: method, path and status, or a frame's path, way and number. */
function keep(
  ctx: HarnessContext,
  what: string,
  lines: string[],
  folder = ''
): void {
  writeFileSync(
    ctx.artifact('network-log.log'),
    [`${what}:`, ...lines]
      .map(line => (folder === '' ? line : line.replaceAll(folder, '')) + '\n')
      .join('')
  )
}

/**
 * Mason's network log as a spec reads it, on a leased Mason browser:
 * `WebSession.network` against pages of this run's own and the stack's own
 * search socket.
 */
export default defineHarness({
  id: 'platform/browser/network-log',
  title:
    'A Mason browser’s requests, responses, bodies and WebSocket frames are read from its network log',
  kind: 'integration',
  covers: ['e2e/core/networkLog.ts', 'e2e/core/meshSession.ts'],
  stack: 'isolated',
  fixtures: [],
  // The stack's pages stand-in holds one script: another spec's would replace these pages.
  exclusive: true,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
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
    'requests-and-bodies': async ctx => {
      const { session, folder, run } = await open(ctx)
      const { network } = session
      const since = await network.mark()
      for (const action of [READ, WRITE, MOVED, REFUSED]) await run(action)
      const refused = await network.waitForResponse(
        { url: `${folder}/refused` },
        { since, need: 'body' }
      )
      const sent = await network.exchanges(
        { url: `${folder}/` },
        { since, need: 'body' }
      )
      keep(ctx, 'requests', sent.map(exchangeLine), folder)
      // The pages stand-in takes no POST, and says so with a 405.
      expect(sent.map(exchangeLine)).deep.equals([
        `GET ${folder}/read 200`,
        `POST ${folder}/write 405`,
        `GET ${folder}/moved 302`,
        `GET ${folder}/read 200`,
        `GET ${folder}/refused 403`
      ])
      const [read, write, , followed] = sent
      expect(network.json(read), 'the read').deep.equals({ runs: 4 })
      expect(network.postJson(write), 'the write').deep.equals({ inning: 3 })
      expect(network.json(followed), 'the redirect').deep.equals({ runs: 4 })
      expect(network.json(refused), 'the refusal').deep.equals({
        error: 'not yours'
      })
    },
    'stray-write': async ctx => {
      const { session, folder, run } = await open(ctx)
      const { network } = session
      await run(WRITE)
      const since = await network.mark()
      const writes = async (): Promise<string[]> =>
        (
          await network.exchanges(
            {
              url: `${folder}/`,
              where: request => request.method !== 'GET'
            },
            { since, need: 'sent' }
          )
        ).map(exchange => `${exchange.method} ${exchange.path}`)
      await run(READ)
      expect(await writes(), 'a write before the mark').deep.equals([])
      // Sent and read at once, with nothing waited for between them.
      await session.web.evaluate((path: string) => {
        fetch(path, { method: 'PUT', body: '{}' }).catch(() => undefined)
      }, `${folder}/stray`)
      const stray = await writes()
      keep(ctx, 'sent just before the read', stray, folder)
      expect(stray).deep.equals([`PUT ${folder}/stray`])
      await network.settled()
      expect(await writes(), 'read again').deep.equals(stray)
    },
    'socket-frames': async ctx => {
      const session = await ctx.browser(
        { width: 900, height: 600 },
        { observeNetwork: true }
      )
      const { network, web } = session
      // A page of the app's own origin, whose sockets it takes; the app itself does not run on it.
      await session.m.openLink({ link: `${ctx.stack.origin}/favicon.png` })
      const since = await network.mark()
      // The search socket answers a frame that is no search with an error that carries its number.
      const answers = await web.evaluate(async (path: string) => {
        const socket = async (): Promise<WebSocket> =>
          await new Promise((resolve, reject) => {
            const ws = new WebSocket(`wss://${location.host}${path}`)
            ws.onopen = () => {
              resolve(ws)
            }
            ws.onerror = () => {
              reject(new Error('the socket did not open'))
            }
          })
        const ask = async (ws: WebSocket, seq: number): Promise<string> =>
          await new Promise(resolve => {
            ws.onmessage = event => {
              resolve(String(event.data))
            }
            ws.send(JSON.stringify({ type: 'nothing', seq }))
          })
        const first = await socket()
        const second = await socket()
        const heard = [
          await ask(first, 1),
          await ask(second, 2),
          await ask(first, 3)
        ]
        first.close()
        second.close()
        return heard
      }, SEARCH_SOCKET_PATH)
      const frames = await network.frames(
        {
          url: SEARCH_SOCKET_PATH,
          where: frame => frame.direction != null
        },
        { since }
      )
      const sockets = [...new Set(frames.map(frame => frame.socket))]
      const seen = frames.map(frame => [
        sockets.indexOf(frame.socket) + 1,
        frame.direction,
        frameJson(frame).seq
      ])
      keep(
        ctx,
        'frames',
        seen.map(
          ([socket, way, seq]) =>
            `${SEARCH_SOCKET_PATH} socket ${socket} ${way} ${seq}`
        )
      )
      expect(seen).deep.equals([
        [1, 'sent', 1],
        [1, 'received', 1],
        [2, 'sent', 2],
        [2, 'received', 2],
        [1, 'sent', 3],
        [1, 'received', 3]
      ])
      expect(
        frames
          .filter(frame => frame.direction === 'received')
          .map(frame => frame.payload),
        'the frames the page itself heard'
      ).deep.equals(answers)
    },
    'popup-tab': async ctx => {
      const { session, folder, run } = await open(ctx)
      const { m, network, web } = session
      const [page] = await network.exchanges({ url: `${folder}/` })
      const since = await network.mark()
      await run(POPUP)
      const popup = await network.waitForResponse(
        {
          url: `${folder}/popup`,
          where: request => request.resourceType === 'Document'
        },
        { since, need: 'body' }
      )
      keep(ctx, 'popup', [`${exchangeLine(popup)} in tab ${popup.tab}`], folder)
      expect(popup.response.status).equals(200)
      expect(popup.response.body, 'the popup’s page').contains('Second tab')
      expect(popup.tab, 'the popup’s own tab').is.a('number')
      expect(popup.tab).not.equals(page.tab)
      await m.switchTab({ url: `${folder}/popup` })
      // Read by a script: Mason finds elements only in a tab it opened itself.
      expect(await web.evaluate(() => document.body.innerText)).contains(
        'Second tab'
      )
      await m.closeTab()
      await m.assertVisible({ text: 'Network page' })
      expect(new URL(await web.url()).pathname).equals(`${folder}/`)
    },
    'blocked-and-failed': async ctx => {
      const { session, folder, run } = await open(ctx)
      const { m, network } = session
      await m.blockNetwork({ patterns: [`*${folder}/blocked*`] })
      const since = await network.mark()
      await run(BLOCKED)
      await run(UNREACHED)
      const failures = [
        ...(await network.exchanges({ url: `${folder}/blocked` }, { since })),
        ...(await network.exchanges({ url: 'closed.invalid/' }, { since }))
      ]
      keep(ctx, 'failures', failures.map(exchangeLine), folder)
      expect(
        failures.map(({ method, path, response, failed }) => ({
          line: `${method} ${path}`,
          answered: response != null,
          failed: failed != null,
          blocked: failed?.blocked === true
        }))
      ).deep.equals([
        {
          line: `GET ${folder}/blocked`,
          answered: false,
          failed: true,
          blocked: true
        },
        { line: 'GET /gone', answered: false, failed: true, blocked: false }
      ])
    }
  }
})
