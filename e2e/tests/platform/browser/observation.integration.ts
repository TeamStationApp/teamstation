import { randomUUID } from 'node:crypto'

import { expect } from 'chai'

import type { Emulation } from '../../../core/browserCdp'
import { COVERAGE_GAP, pageFor } from '../../../core/masonGap'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'

/** A page whose button downloads 64 KB, opened in a browser of the row's own. */
interface Download {
  session: WebSession
  origin: string
  folder: string
  payload: string
  /** Taps the button and waits for the page to say what it received. */
  tap: () => Promise<void>
  /** How many times the stand-in served the payload. */
  served: () => Promise<number>
}

/** Serves the page from the stack's `pages` stand-in, under a folder of this run's own, and opens it. */
async function openDownload(
  ctx: HarnessContext,
  emulation: Emulation = {}
): Promise<Download> {
  const control = ctx.stack.control
  const pagesOrigin = ctx.stack.pagesOrigin
  if (control == null || pagesOrigin == null) {
    throw new BlockedError('this stack has no pages stand-in')
  }
  const folder = `/observation-${randomUUID()}`
  const origin = pagesOrigin.replace(/\/+$/, '')
  const page = `${origin}${folder}/`
  const payload = `${origin}${folder}/payload`
  const since = Date.now()
  await control.pages.script({
    [`${folder}/payload`]: {
      type: 'application/octet-stream',
      body: 'x'.repeat(65536),
      headers: { 'Cache-Control': 'no-store' }
    },
    [`${folder}/fixture.js`]: {
      type: 'text/javascript',
      body: `
        document.querySelector('#download').onclick = async () => {
          const response = await fetch('${folder}/payload');
          const bytes = await response.arrayBuffer();
          document.querySelector('#result').textContent =
            'Received ' + bytes.byteLength + ' bytes';
        };
      `,
      headers: { 'Cache-Control': 'no-store' }
    },
    [`${folder}/`]: {
      type: 'text/html',
      body: `<!doctype html><html><body>
        <h1>Browser observer</h1>
        <button id="download">Download sample</button>
        <output id="result">Ready</output>
        <script src="${folder}/fixture.js"></script>
      </body></html>`,
      headers: { 'Cache-Control': 'no-store' }
    }
  })
  const served = async (): Promise<number> => {
    const log = (await control.pages.requests(since)) as {
      requests: Array<{ method: string; path: string }>
    }
    return log.requests.filter(
      row => row.method === 'GET' && row.path === `${folder}/payload`
    ).length
  }
  const session = await ctx.browser({ width: 900, height: 600 }, emulation)
  await session.m.openLink({ link: page })
  return {
    session,
    origin,
    folder,
    payload,
    tap: async () => {
      await session.m.tapOn({ id: 'download' })
      await session.m.assertVisible({ text: 'Received 65536 bytes' })
    },
    served
  }
}

/**
 * Drives and reads a Mason browser on pages the stack's `pages` stand-in
 * serves; the stack needs no service beyond it. The JavaScript coverage is a
 * read Mason cannot serve yet, so its scenario names that gap.
 */
export default defineHarness({
  id: 'platform/browser/observation',
  title:
    'A Mason browser is observed: its requests without their bodies, its page and its script coverage',
  kind: 'integration',
  covers: ['e2e/core/browserCdp.ts', 'e2e/core/networkLog.ts'],
  stack: 'isolated',
  fixtures: [],
  // A script replaces every page of the stack's stand-in: a scenario beside
  // this one would take its page away.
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
    network: async ctx => {
      const { session, payload, tap, served } = await openDownload(ctx, {
        observeNetwork: true
      })
      const { m, network, web } = session
      const since = await network.mark()
      await tap()
      expect(
        await web.evaluate(() => {
          const result = document.querySelector('#result')
          return result == null ? null : result.textContent
        })
      ).equals('Received 65536 bytes')
      expect(
        await served(),
        'the browser really downloaded the response'
      ).equals(1)
      const { response, seq } = await network.waitForResponse(
        { url: payload, method: 'GET' },
        { since, need: 'finished' }
      )
      expect(response.status, 'the logged answer').equals(200)
      expect(response.body, 'a body nobody asked for').equals(undefined)
      expect(
        (await network.exchanges({ url: payload }, { since })).map(
          exchange => exchange.seq
        ),
        'the download, logged once'
      ).deep.equals([seq])
      expect(
        await web.evaluate(
          () =>
            (performance as unknown as { memory: { usedJSHeapSize: number } })
              .memory.usedJSHeapSize
        )
      ).greaterThan(0)
      expect((await m.screenshot()).byteLength).greaterThan(0)
      await ctx.checkpoint('observer-download', {
        expect: [{ text: 'Received 65536 bytes' }]
      })
    },
    coverage: async ctx => {
      const { session, origin, folder, tap } = await openDownload(ctx)
      await tap()
      // The runner may own a precise coverage collector. Read a snapshot
      // through our own session without starting or stopping that collector.
      const profiler = await pageFor(session, COVERAGE_GAP).createCDPSession()
      try {
        await profiler.send('Profiler.enable')
        const { result: coverage } = await profiler.send(
          'Profiler.getBestEffortCoverage'
        )
        expect(
          coverage.some(
            entry =>
              entry.url === `${origin}${folder}/fixture.js` &&
              entry.functions.some(fn =>
                fn.ranges.some(range => range.count > 0)
              )
          ),
          'JavaScript coverage remains available'
        ).equals(true)
      } finally {
        await profiler.detach()
      }
    }
  }
})
