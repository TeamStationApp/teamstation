import { expect } from 'chai'

import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  type CrashReport,
  reportsSince
} from '../../../rigs/app-shell/creationLogic'

/**
 * Crash reporting on a phone: the site administrator sends a test error
 * from About TeamStation, then crashes the app natively, relaunching after
 * each so the crash SDK sends what it saved, and the stack's crash-report
 * capture must then hold each event.
 *
 * The crash and the app leaving the foreground are what these scenarios
 * do, so neither is a failure here: no checkpoint looks at the phone while
 * the app is down, and each is taken only after the relaunch has brought
 * the app back in front.
 *
 * A pool stack has no crash-report capture: the build sends its events to
 * the DSN it was built with, and nothing on the stack receives them. So each
 * scenario is blocked, naming that capture, before it touches the phone, and
 * sends nothing anywhere until a stack offers one.
 */

interface CrashCapture {
  /** The reports the capture received since `since`. */
  read: (since: number) => Promise<CrashReport[]>
}

/** The stack's crash-report capture, which no pool stack has yet. */
function crashCapture(ctx: HarnessContext): CrashCapture {
  throw new BlockedError(
    `no crash-report capture on a pool stack (${ctx.stack.kind}): nothing on the stack receives the build's Sentry events, so a test error or a native crash cannot be read back`
  )
}

interface Phone {
  m: any
  appId: string
}

async function openPhone(ctx: HarnessContext): Promise<Phone> {
  const ios = ctx.surface === 'ios-app'
  const appId = ctx.app(ios ? 'teamstation-ios' : 'teamstation-android')
  const m = await ctx.attach('phone', {
    platform: ios ? 'ios' : 'android',
    appId
  })
  await m.launchApp({ appId })
  return { m, appId }
}

/**
 * Opens About TeamStation from the TeamStation menu. A tap while Home is
 * still loading its teams can be lost, so the menu and the sheet are asked
 * for again until the sheet opens.
 */
async function openBuildInfo(phone: Phone): Promise<void> {
  await phone.m.assertVisible({ text: '^Account, .*', timeout: 60000 })
  for (let attempt = 1; ; attempt++) {
    try {
      await phone.m.tapOn({ text: '^TeamStation menu$' })
      await phone.m.tapOn({ text: '^About TeamStation$', timeout: 15000 })
      await phone.m.assertVisible({
        text: '^Send a test error$',
        timeout: 15000
      })
      return
    } catch (error) {
      if (attempt === 3) throw error
    }
  }
}

/** Waits `ms`, for the app to fall over or the SDK to send. */
async function pause(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** Relaunches the app after it fell over, and waits for Home. */
async function relaunched(phone: Phone): Promise<void> {
  await phone.m.launchApp({ appId: phone.appId, stopApp: true })
  await phone.m.assertVisible({ text: '^Account, .*', timeout: 60000 })
}

/** How long the SDK gets, after the relaunch, to send what it saved. */
const SEND_MS = 15000

export default defineHarness({
  id: 'app-shell/crash-reporting/sentry-events',
  title:
    'A test error and a native crash from About TeamStation reach crash reporting after a relaunch',
  kind: 'e2e',
  covers: [
    'src/app/components/BuildInfoModal.tsx',
    'src/app/components/AppHeader.tsx',
    'src/app/sentry.ts',
    'src/app/sentrySdk.native.ts'
  ],
  stack: 'isolated',
  fixtures: ['league-pair'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'test-error-sent': async ctx => {
      const capture = crashCapture(ctx)
      await ctx.fixture('league-pair')
      const phone = await openPhone(ctx)
      await ctx.signIn('siteAdmin', phone.m)
      await openBuildInfo(phone)
      await ctx.checkpoint('build-info', {
        expect: [{ text: '^Send a test error$' }]
      })
      const since = Date.now()
      // A JavaScript error from a press is fatal in a release build; the
      // SDK saves it and sends it when the app next starts.
      await phone.m.tapOn({ text: '^Send a test error$' })
      await pause(3000)
      await relaunched(phone)
      await pause(SEND_MS)
      await ctx.checkpoint('after-test-error', {
        expect: [{ text: '^Account, .*' }],
        readBack: async () => {
          expect(
            reportsSince(await capture.read(since), 'javascript', since),
            'the test error'
          ).length.greaterThan(0)
        }
      })
    },

    'native-crash-sent': async ctx => {
      const capture = crashCapture(ctx)
      await ctx.fixture('league-pair')
      const phone = await openPhone(ctx)
      await ctx.signIn('siteAdmin', phone.m)
      await openBuildInfo(phone)
      await phone.m.assertVisible({ text: '^Test a native crash$' })
      await ctx.checkpoint('build-info', {
        expect: [{ text: '^Test a native crash$' }]
      })
      const since = Date.now()
      await phone.m.tapOn({ text: '^Test a native crash$' })
      await pause(3000)
      await relaunched(phone)
      await pause(SEND_MS)
      await ctx.checkpoint('after-crash', {
        expect: [{ text: '^Account, .*' }],
        readBack: async () => {
          expect(
            reportsSince(await capture.read(since), 'native', since),
            'the native crash'
          ).length.greaterThan(0)
        }
      })
    }
  }
})
