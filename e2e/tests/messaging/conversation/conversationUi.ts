/**
 * The chat UI a conversation scenario drives, on what the harness handed
 * it: the hub phone attached for `phone`, or a page in the runner's
 * browser at the surface's size. It is the chat2 UI's own readers and
 * actions (`src/test/chat2Ui.ts`), with the steps that reached past
 * maestro-d done through it instead: links open through the develop
 * build's scheme, paste is maestro-d `pasteText`, and a transition is
 * recorded with maestro-d and read in the video layer, and the Android
 * keyboard window is Mason's own `keyboardVisible` (`androidIme.ts`).
 */
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

import { APP_STARTED_BY_LINK, Chat2UI } from '../../../../src/test/chat2Ui'
import type { HarnessContext, WebSession } from '../../../core/spec'
import {
  frames,
  recordScreen,
  videoSeconds,
  videoSize
} from '../../../core/video'
import type { Chat2Fixture, Chat2Surface } from '../../../fixtures/chat2Fixture'
import { onceMoreOnTimeout } from '../../../rigs/app/appearance'
import { appLink } from '../../../rigs/app/pointAtStack'
import { exactText, type PublicNode } from '../../../rigs/chat2Maestro'
import { scriptLiteral } from '../../../rigs/pageScript'
import { type ImeDevice, type ImeMode, observeAndroidIme } from './androidIme'
import { iphoneVariant } from './conversationAppearance'

/** The sizes the chat2 web surfaces had: a desktop, a phone-width window, a touch phone, a 320 px phone. */
export const WEB_SURFACES: Record<
  Exclude<Chat2Surface, 'ios' | 'android'>,
  { width: number; height: number; coarse: boolean }
> = {
  'web-wide': { width: 1440, height: 1000, coarse: false },
  'web-narrow': { width: 390, height: 844, coarse: false },
  'web-touch': { width: 390, height: 844, coarse: true },
  'web-320': { width: 320, height: 700, coarse: true }
}

/** How long a scenario may take, as the chat2 UI allowed each platform. */
function deadline(surface: Chat2Surface): AbortSignal {
  return AbortSignal.timeout(
    surface === 'ios' ? 10800000 : surface === 'android' ? 2700000 : 900000
  )
}

export interface ConversationUi {
  ui: Chat2UI
  web?: WebSession
  close: () => Promise<void>
}

/**
 * The chat UI for `surface`. On a phone it is the device the runner
 * attached and pointed at the stack; in the browser, a page at the
 * surface's size, its pixel scale and pointer as the chat2 surface had them.
 */
export async function conversationUi(
  ctx: HarnessContext,
  f: Chat2Fixture,
  surface: Chat2Surface,
  scenario: string
): Promise<ConversationUi> {
  const native = surface === 'ios' || surface === 'android'
  const runDir = join(ctx.runDir, 'chat-ui')
  mkdirSync(runDir, { recursive: true, mode: 0o700 })
  const source = 'stack ' + ctx.stack.origin
  const ui = Object.create(Chat2UI.prototype) as Chat2UI
  const fields: Record<string, unknown> = {
    fixture: f,
    surface,
    scenario,
    native,
    steps: [],
    captures: [],
    pageErrors: [],
    cleanup: {},
    runDir,
    root: runDir,
    artifactRoot: runDir,
    daemonName: 'harness',
    deviceId: native ? 'hub-phone' : 'harness-browser',
    deadline: deadline(surface),
    binding: {
      source,
      applicationSource: source,
      harnessSource: source,
      changedTestFiles: [],
      binding: {}
    }
  }
  let web: WebSession | undefined
  if (native) {
    fields.device = ctx.attached('phone')
  } else {
    const size = WEB_SURFACES[surface]
    web = await ctx.browser(
      { width: size.width, height: size.height },
      size.coarse ? { touch: { width: size.width, height: size.height } } : {}
    )
    fields.device = web.m
    // A browser of this run's own, as a fresh profile was.
    fields.freshBrowserProfile = 'harness'
  }
  if (surface === 'ios')
    fields.nativeVariant = iphoneVariant(
      onceMoreOnTimeout(ctx.attached('phone'), ctx.degrade),
      f.appId
    )
  Object.assign(ui, fields)
  const device = fields.device as Chat2UI['device'] & Record<string, any>
  Object.assign(ui, {
    /** A develop build's own link; iOS may ask once to open it in the app. */
    openNativeLink: async (path: string): Promise<void> => {
      await device.openLink({ link: appLink(path) })
      if (surface !== 'ios') return
      for (let i = 0; i < 10; i++) {
        const nodes = await ui.nodes()
        const open = nodes.find(n => n.text === 'Open' && n.bounds != null)
        if (
          open != null &&
          nodes.some((n: PublicNode) =>
            /Open in .TeamStation/.test(n.text ?? '')
          )
        ) {
          await ui.tapObserved(open)
          ui.steps.push({ name: 'iOS link confirmation accepted', path })
          return
        }
        await new Promise(resolve => setTimeout(resolve, 200))
      }
    },
    /**
     * As the chat2 UI opened a chat route, with one change: a link the app
     * dropped twice is sent to the stopped app, which starts with it.
     */
    open: async (path: string): Promise<void> => {
      assert(
        path.startsWith('/chat') ||
          (scenario === 'I3' && path === '/dev/chat-bench'),
        'Only fixture chat routes or the exact I3 bench route may be opened'
      )
      const self = ui as unknown as {
        openNativeLink: (path: string) => Promise<void>
      }
      if (!native) {
        await ui.dom(
          'history.pushState(null,"",' +
            scriptLiteral(path) +
            ');dispatchEvent(new PopStateEvent("popstate"));return {publicHistoryNavigation:true,path:location.pathname}'
        )
        return
      }
      await self.openNativeLink(path)
      const routed =
        path === '/chat'
          ? { id: 'chat-conversation-list' }
          : path === '/dev/chat-bench'
            ? { text: exactText('Chat crypto bench') }
            : { id: 'chat-message-history' }
      if (
        (path === '/chat' ||
          path === '/dev/chat-bench' ||
          /^\/chat\/cnv_[^/]+$/.test(path)) &&
        !(await ui.visible(routed, 45000))
      ) {
        ui.steps.push({
          name: 'Native chat link resent after an unrouted first delivery',
          path,
          outcome: 'passed'
        })
        await self.openNativeLink(path)
        if (!(await ui.visible(routed, 45000))) {
          await device.stopApp({ appId: f.appId })
          ui.steps.push({
            name: APP_STARTED_BY_LINK,
            path,
            outcome: 'passed'
          })
          await self.openNativeLink(path)
        }
      }
    },
    /** The paste key the chat2 UI sent is maestro-d's paste into the focused field. */
    androidKey: async (code: number): Promise<void> => {
      assert.equal(code, 279, 'Only the paste key is sent')
      await device.pasteText()
    },
    /** The chat2 UI's IME read, from Mason's own keyboardVisible. */
    observeAndroidIme: async (
      options: { signal?: AbortSignal; timeoutMs?: number },
      mode: ImeMode
    ) =>
      await observeAndroidIme(device as unknown as ImeDevice, {
        ...options,
        mode,
        runDir,
        steps: ui.steps
      }),
    /**
     * Records `work` with maestro-d and reads the movie in the video layer:
     * a picture of positive size, decoded frames and a positive length, as
     * the chat2 UI's movie check required.
     */
    recordTransition: async (
      path: string,
      work: () => Promise<void>
    ): Promise<void> => {
      const name = basename(path, '.mp4')
      const { file } = await recordScreen(
        device as never,
        dirname(path),
        name,
        work
      )
      const size = videoSize(file)
      assert(
        size.width > 0 && size.height > 0,
        'Actual decoded video frames required'
      )
      const decoded = await frames(file, {
        x: 0,
        y: 0,
        width: size.width,
        height: size.height
      })
      assert(decoded.length > 0, 'Actual decoded video frames required')
      assert(videoSeconds(file) > 0, 'Actual positive video duration required')
      if (file !== path) copyFileSync(file, path)
    }
  })
  if (web != null) {
    const size = WEB_SURFACES[surface as keyof typeof WEB_SURFACES]
    const cdp = await web.page.createCDPSession()
    const errors = ui.pageErrors
    cdp.on('Runtime.exceptionThrown', event => {
      if (errors.length < 50)
        errors.push({
          at: new Date().toISOString(),
          kind: 'exception',
          text: (
            event.exceptionDetails.exception?.description ??
            event.exceptionDetails.text
          ).slice(0, 4000)
        })
    })
    await cdp.send('Runtime.enable')
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })
    await device.openLink({ link: f.webUrl })
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: size.width,
      height: size.height,
      deviceScaleFactor: 2,
      mobile: size.coarse
    })
    // Only a touch frame emulates touch: turning it off sends a headless
    // Linux browser back to its detected pointer, none.
    if (size.coarse)
      await cdp.send('Emulation.setTouchEmulationEnabled', {
        enabled: true,
        maxTouchPoints: 1
      })
    const metrics = { ...size, dpr: 2 }
    const actual = await ui.dom(
      'return {width:innerWidth,height:innerHeight,coarse:matchMedia("(pointer:coarse)").matches,dpr:devicePixelRatio}'
    )
    const matches =
      actual.width === metrics.width &&
      actual.height === metrics.height &&
      actual.coarse === metrics.coarse &&
      actual.dpr === metrics.dpr
    ui.steps.push({
      name: 'Viewport and pointer measurements',
      outcome: matches ? 'passed' : 'failed',
      expected: metrics,
      actual
    })
    assert(
      matches,
      'Actual viewport/pointer/pixel scale differs from requested surface'
    )
    Object.assign(ui, { cdp, webFrame: metrics })
  }
  ;(ui as unknown as { environment: unknown }).environment = native
    ? await device.platformInfo()
    : await ui.dom(
        'return {width:innerWidth,height:innerHeight,coarse:matchMedia("(pointer:coarse)").matches,fine:matchMedia("(pointer:fine)").matches,dpr:devicePixelRatio,userAgent:navigator.userAgent}'
      )
  return {
    ui,
    web,
    // The session that set the frame stays attached: detaching it clears
    // Chromium's metrics override before the harness takes its failure
    // evidence. The harness's own browser close ends it.
    close: async () => undefined
  }
}

/** Whether the hub phone is a phone rather than a simulator or emulator, as its daemon reports it. */
export async function isPhysical(m: {
  platformInfo: () => Promise<Record<string, unknown>>
}): Promise<boolean> {
  const info = await m.platformInfo()
  const data = (info.data ?? info) as Record<string, unknown>
  return (
    data.physical === true ||
    data.isSimulator === false ||
    data.simulator === false ||
    data.emulator === false
  )
}
