import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { Emulation } from '../../../core/browserCdp'
import { servesTouch, touchOf } from '../../../core/meshSession'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { tapPoint } from '../../../rigs/tapPoint'

const PHONE = { width: 390, height: 844 }
const DESKTOP = { width: 1440, height: 900 }

/** Where the button at the wide page's right edge is tapped: past a phone's width. */
const FAR = { x: 1171, y: 60 }

/** The page's own rules: what a narrow and a wide page paint differ, and the button is only on the wide one. */
const STYLE = `
  body { margin: 0; font: 16px sans-serif; --layout: narrow }
  button { display: none }
  @media (min-width: 1000px) {
    body { --layout: wide }
    button { display: block; position: fixed; left: 1100px; top: 20px;
      width: 160px; height: 80px }
  }`

/** Opens a browser on a page of this run's own, served by the stack's `pages` stand-in. */
async function open(
  ctx: HarnessContext,
  size: { width: number; height: number },
  emulation: Emulation = {}
): Promise<WebSession> {
  const control = ctx.stack.control
  const pagesOrigin = ctx.stack.pagesOrigin
  if (control == null || pagesOrigin == null)
    throw new BlockedError('this stack has no pages stand-in')
  const path = `/resize-${randomUUID()}`
  await control.pages.script({
    [path]: {
      type: 'text/html',
      body: `<!doctype html><html><head>
        <meta name="viewport" content="width=device-width">
        <style>${STYLE}</style></head><body><h1>Sized page</h1>
        <button onclick="this.textContent = 'Tapped'">Far right</button>
        </body></html>`,
      headers: { 'Cache-Control': 'no-store' }
    }
  })
  const session = await ctx.browser(size, emulation)
  await session.m.openLink({
    link: `${pagesOrigin.replace(/\/+$/, '')}${path}`
  })
  await session.m.assertVisible({ text: 'Sized page' })
  return session
}

/** The page's size, and which of its two layouts its media query painted. */
async function drawn(
  session: WebSession
): Promise<{ width: number; height: number; layout: string }> {
  return await session.web.evaluate(() => ({
    width: innerWidth,
    height: innerHeight,
    layout: getComputedStyle(document.body).getPropertyValue('--layout').trim()
  }))
}

/** A Mason screenshot's shape: its height over its width, from the PNG's own header. */
async function shape(
  ctx: HarnessContext,
  session: WebSession,
  name: string
): Promise<number> {
  const png = Buffer.from(await session.m.screenshot())
  writeFileSync(ctx.artifact(name), png)
  return png.readUInt32BE(20) / png.readUInt32BE(16)
}

export default defineHarness({
  id: 'platform/browser/resize',
  title:
    'A Mason browser’s page takes another size, and taps, pictures and touch follow',
  kind: 'integration',
  covers: ['e2e/core/meshSession.ts', 'e2e/core/harness.ts'],
  stack: 'isolated',
  fixtures: [],
  // The stack's `pages` stand-in serves one script at a time.
  exclusive: true,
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
    'page-follows': async ctx => {
      const session = await open(ctx, PHONE)
      expect(await drawn(session)).deep.equals({ ...PHONE, layout: 'narrow' })
      await session.resize(DESKTOP)
      expect(await drawn(session)).deep.equals({ ...DESKTOP, layout: 'wide' })
      // Past the width the browser opened at: Mason checks it against the page's present size.
      await session.m.tapOnPoint(tapPoint(FAR))
      await session.m.assertVisible({ text: 'Tapped' })
      expect(await shape(ctx, session, 'wide.png')).closeTo(900 / 1440, 0.01)
      await session.resize(PHONE)
      expect(await drawn(session)).deep.equals({ ...PHONE, layout: 'narrow' })
      expect(await shape(ctx, session, 'narrow.png')).closeTo(844 / 390, 0.01)
    },
    'keeps-touch': async ctx => {
      const session = await open(ctx, DESKTOP, { touch: PHONE })
      expect(await drawn(session)).deep.equals({ ...PHONE, layout: 'narrow' })
      expect(servesTouch(await touchOf(session.m)), 'touch at the open').equals(
        true
      )
      await session.resize(DESKTOP)
      expect(await drawn(session)).deep.equals({ ...DESKTOP, layout: 'wide' })
      expect(
        servesTouch(await touchOf(session.m)),
        'touch after a resize'
      ).equals(true)
    }
  }
})
