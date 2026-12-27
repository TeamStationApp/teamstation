import { randomUUID } from 'node:crypto'

import { expect } from 'chai'

import type { Emulation } from '../../../core/browserCdp'
import { emulateMedia, emulateSafeArea } from '../../../core/meshSession'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'

/** The page's own style rules, one for each thing Mason emulates: what they paint is what the page was told. */
const STYLE = `
  body { margin: 0; font: 16px sans-serif;
    padding: env(safe-area-inset-top) env(safe-area-inset-right)
      env(safe-area-inset-bottom) env(safe-area-inset-left);
    --motion: full; --contrast: usual; --scheme: light; --colors: own }
  @media (prefers-reduced-motion: reduce) { body { --motion: reduced } }
  @media (prefers-contrast: more) { body { --contrast: more } }
  @media (prefers-color-scheme: dark) { body { --scheme: dark } }
  @media (forced-colors: active) { body { --colors: forced } }
  main { background: #cde; padding: 16px }`

/** Opens a browser on two linked pages of this run's own, served by the stack's `pages` stand-in. */
async function open(
  ctx: HarnessContext,
  emulation: Emulation = {}
): Promise<WebSession> {
  const control = ctx.stack.control
  const pagesOrigin = ctx.stack.pagesOrigin
  if (control == null || pagesOrigin == null)
    throw new BlockedError('this stack has no pages stand-in')
  const folder = `/emulation-${randomUUID()}`
  const page = (
    title: string
  ): { type: string; body: string; headers: Record<string, string> } => ({
    type: 'text/html',
    body: `<!doctype html><html><head>
      <meta name="viewport" content="width=device-width, viewport-fit=cover">
      <style>${STYLE}</style></head><body><main>
      <h1>${title}</h1><a href="${folder}/second">Open the second page</a>
      </main></body></html>`,
    headers: { 'Cache-Control': 'no-store' }
  })
  await control.pages.script({
    [`${folder}/first`]: page('First page'),
    [`${folder}/second`]: page('Second page')
  })
  const session = await ctx.browser({ width: 900, height: 600 }, emulation)
  await session.m.openLink({
    link: `${pagesOrigin.replace(/\/+$/, '')}${folder}/first`
  })
  await session.m.assertVisible({ text: 'First page' })
  return session
}

/** What the page's style rules answer for `name`. */
async function ruled(session: WebSession, name: string): Promise<string> {
  return await session.web.evaluate(
    (property: string) =>
      getComputedStyle(document.body).getPropertyValue(property).trim(),
    name
  )
}

/** The page's own padding, top, right, bottom and left. */
async function padding(session: WebSession): Promise<string> {
  return await session.web.evaluate(() => {
    const style = getComputedStyle(document.body)
    return [
      style.paddingTop,
      style.paddingRight,
      style.paddingBottom,
      style.paddingLeft
    ].join(' ')
  })
}

/**
 * What a leased Mason browser is told about its viewer, through Mason's
 * `setDeviceEmulation`, reaches a page's own style rules.
 */
export default defineHarness({
  id: 'platform/browser/emulation',
  title: 'A Mason browser passes the emulated viewer settings to the page',
  kind: 'integration',
  covers: ['e2e/core/meshSession.ts'],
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
    'reduced-motion': async ctx => {
      const session = await open(ctx, { reducedMotion: true })
      expect(await ruled(session, '--motion'), 'asked at open').equals(
        'reduced'
      )
      await session.m.tapOn({ text: 'Open the second page' })
      // By its address: the first page's link holds the second page's words too.
      await session.web.waitFor(() => location.pathname.endsWith('/second'), {
        timeout: 10000
      })
      await session.m.assertVisible({ text: 'Second page' })
      expect(await ruled(session, '--motion'), 'after a navigation').equals(
        'reduced'
      )
      await emulateMedia(session.m, {
        'prefers-reduced-motion': 'no-preference'
      })
      expect(await ruled(session, '--motion'), 'turned off').equals('full')
      await emulateMedia(session.m, { 'prefers-reduced-motion': 'reduce' })
      expect(await ruled(session, '--motion'), 'turned on').equals('reduced')
    },
    'media-features': async ctx => {
      const session = await open(ctx)
      await emulateMedia(session.m, { 'prefers-contrast': 'more' })
      await emulateMedia(session.m, { 'prefers-color-scheme': 'dark' })
      expect(
        await ruled(session, '--contrast'),
        'kept beside a later one'
      ).equals('more')
      expect(await ruled(session, '--scheme')).equals('dark')
      await emulateMedia(session.m, { 'forced-colors': 'active' })
      expect(await ruled(session, '--colors')).equals('forced')
      await emulateMedia(session.m, {
        'prefers-contrast': 'no-preference',
        'prefers-color-scheme': 'light',
        'forced-colors': 'none'
      })
      expect([
        await ruled(session, '--contrast'),
        await ruled(session, '--scheme'),
        await ruled(session, '--colors')
      ]).deep.equals(['usual', 'light', 'own'])
    },
    'safe-area': async ctx => {
      const session = await open(ctx)
      expect(await padding(session)).equals('0px 0px 0px 0px')
      await emulateSafeArea(session.m, {
        top: 30,
        right: 44,
        bottom: 21,
        left: 44
      })
      expect(await padding(session)).equals('30px 44px 21px 44px')
      await session.m.takeScreenshot({
        path: ctx.artifact('safe-area-insets.png')
      })
      await emulateSafeArea(session.m, {})
      expect(await padding(session), 'cleared').equals('0px 0px 0px 0px')
    }
  }
})
