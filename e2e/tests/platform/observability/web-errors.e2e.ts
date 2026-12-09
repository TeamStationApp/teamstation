import { randomUUID } from 'node:crypto'

import { expect } from 'chai'

import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type StackControl,
  type WebSession
} from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  ABOUT_WEB_GOLDEN,
  openAbout,
  SEND_TEST_ERROR
} from '../../../rigs/platform/aboutTeamStation'
import {
  collectorEndpoint,
  newAppError,
  since
} from '../../../rigs/platform/logCollector'

/**
 * What the web build reports reaches the stack's log collector, and only in
 * the shape the collector keeps: the node administrator's "Send a test
 * error" is stored as an app error with the build's version, `D` first, and
 * none of the test error's words; and the collector takes the page's JSON
 * lines and SDK envelopes from the app's origin, answers a malformed body
 * with 400, and refuses an origin it does not list.
 */

/** Phone width, so the header's TeamStation menu is on the page. */
const PHONE = { width: 430, height: 932 }
const WEB_APP = 'TS web'

function control(ctx: HarnessContext): StackControl {
  const found = ctx.stack.control
  if (found == null) {
    throw new BlockedError('this stack has no control routes')
  }
  return found
}

/** The page's status for a POST it sends with `fetch`, as text; never the body. */
async function postFromPage(
  web: WebSession,
  url: string,
  contentType: string,
  body: string
): Promise<string> {
  const answer = await web.m.evalBrowserScript({
    script: `try {
      const r = await fetch(${scriptLiteral(url)}, { method: 'POST',
        headers: { 'content-type': ${scriptLiteral(contentType)} },
        body: ${scriptLiteral(body)}, credentials: 'omit' })
      return String(r.status)
    } catch { return 'blocked' }`
  })
  return String(answer.data)
}

export default defineHarness({
  id: 'platform/observability/web-errors',
  title:
    'The web build’s errors reach the log collector sanitized, and the collector takes rows only from the app’s origin',
  kind: 'e2e',
  covers: [
    'src/app/sentry.ts',
    'src/app/sentrySdk.ts',
    'src/app/observability/log.ts',
    'src/app/components/BuildInfoModal.tsx',
    'src/common/observability/**'
  ],
  stack: 'isolated',
  fixtures: ['observability-funnel'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: ['log-collector'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'test-error-indexed': async ctx => {
      const stack = control(ctx)
      await ctx.fixture('observability-funnel')
      const web = await ctx.browser(PHONE)
      await web.m.openLink({ link: `${ctx.stack.origin}/sign-in` })
      await ctx.signIn('admin')
      await openAbout(web.m)
      // Before the error: the page's console is clean up to here.
      await ctx.checkpoint('about-sheet', {
        expect: [{ text: SEND_TEST_ERROR }],
        golden: ABOUT_WEB_GOLDEN
      })
      const from = since()
      await web.m.tapOn({ text: SEND_TEST_ERROR })
      const row = await newAppError(stack, {
        from,
        app: WEB_APP,
        level: 'error',
        seen: new Set()
      })
      expect(row.L ?? 'error').equals('error')
    },

    'collector-cors': async ctx => {
      const stack = control(ctx)
      const { origin, project } = await collectorEndpoint(stack)
      expect(project).matches(/^[0-9]+$/)
      const collector = origin.replace(/\/+$/, '')
      const web = await ctx.browser(PHONE)
      await web.m.openLink({ link: `${ctx.stack.origin}/sign-in` })
      await ctx.checkpoint('sign-in-page', {
        expect: [{ text: 'E-mail address' }]
      })
      const ingest = `${collector}/ingest/${project}`
      const row = {
        D: new Date().toISOString(),
        A: WEB_APP,
        I: randomUUID(),
        E: 'app_error',
        L: 'error',
        R: 1,
        P: { ec: 'internal' }
      }
      expect(
        await postFromPage(
          web,
          ingest,
          'application/x-ndjson',
          `${JSON.stringify(row)}\n`
        ),
        'a JSON line from the app’s origin'
      ).equals('202')
      const event = {
        event_id: randomUUID().replaceAll('-', ''),
        timestamp: new Date().toISOString(),
        level: 'error',
        release: 'e2e-canary-1.0.0',
        exception: { values: [{ type: 'Error', value: 'private-canary' }] }
      }
      const envelope = `${[{}, { type: 'event' }, event].map(part => JSON.stringify(part)).join('\n')}\n`
      expect(
        await postFromPage(
          web,
          `${collector}/api/${project}/envelope`,
          'application/x-sentry-envelope',
          envelope
        ),
        'an SDK envelope'
      ).equals('200')
      expect(
        await postFromPage(web, ingest, 'application/x-ndjson', 'invalid'),
        'a malformed body, answered readably'
      ).equals('400')
      // A page of no listed origin: the browser's preflight is refused.
      await web.m.openLink({
        link: 'data:text/html,<title>Unlisted origin</title>'
      })
      expect(
        await postFromPage(web, ingest, 'application/x-ndjson', '{}'),
        'an unlisted origin'
      ).equals('blocked')
    }
  }
})
