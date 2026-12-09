import { BlockedError } from '../../../core/result'
import { defineHarness } from '../../../core/spec'
import {
  ABOUT_GOLDEN,
  openAbout,
  SEND_TEST_ERROR,
  TEST_NATIVE_CRASH
} from '../../../rigs/platform/aboutTeamStation'
import { newAppError, since } from '../../../rigs/platform/logCollector'

/**
 * The apps' crashes reach the stack's log collector: the node
 * administrator's "Send a test error" (an unhandled JavaScript exception,
 * fatal in a release build) and "Test a native crash" are each stored as a
 * fatal app error once the app starts again, with the build's version, `D`
 * first and none of the test error's words; Android's native crash carries
 * its class, RuntimeException. The relaunched app is whole: the About sheet
 * opens again. The app is the develop build Mason made for this stack
 * (`teamstation-stack-*`), whose log DSN is the stack's.
 */

const PHONE_APP = 'TS'
/**
 * The develop app built for this run's stack (`seat` its host), so its
 * crashes report to the stack's own collector: the runner has Mason make it.
 */
const STACK_APPS = {
  'ios-app': 'teamstation-stack-ios',
  'android-app': 'teamstation-stack-android'
} as const
/** How long a crash the SDK saved takes to be sent and stored after the relaunch. */
const STORED_MS = 60_000

const wait = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

export default defineHarness({
  id: 'platform/observability/app-crashes',
  title:
    'The apps’ JavaScript and native crashes reach the log collector, sanitized, after the relaunch',
  kind: 'e2e',
  covers: [
    'src/app/sentry.ts',
    'src/app/sentrySdk.native.ts',
    'src/app/observability/log.ts',
    'src/app/components/BuildInfoModal.tsx',
    'src/common/observability/**'
  ],
  stack: 'isolated',
  fixtures: ['observability-funnel'],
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
  services: ['log-collector'],
  apps: [STACK_APPS['ios-app'], STACK_APPS['android-app']],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'js-and-native-crash-indexed': async ctx => {
      const stack = ctx.stack.control
      if (stack == null) {
        throw new BlockedError('this stack has no control routes')
      }
      await ctx.fixture('observability-funnel')
      const appId = ctx.app(
        STACK_APPS[ctx.surface === 'ios-app' ? 'ios-app' : 'android-app']
      )
      const m = await ctx.attach('phone', { appId })
      await ctx.signIn('admin')
      await openAbout(m)
      await ctx.checkpoint('about-sheet', {
        expect: [{ text: SEND_TEST_ERROR }, { text: TEST_NATIVE_CRASH }],
        golden: ABOUT_GOLDEN
      })
      const seen = new Set<string>()

      // The JavaScript exception: the SDK keeps it and sends it at the next start.
      let from = since()
      await m.tapOn({ text: SEND_TEST_ERROR })
      await wait(3000)
      await m.launchApp({ appId, stopApp: true })
      await newAppError(
        stack,
        { from, app: PHONE_APP, level: 'fatal', seen },
        STORED_MS
      )

      // The native crash, the same way.
      from = since()
      await openAbout(m)
      await m.tapOn({ text: TEST_NATIVE_CRASH })
      await wait(3000)
      await m.launchApp({ appId, stopApp: true })
      await newAppError(
        stack,
        {
          from,
          app: PHONE_APP,
          level: 'fatal',
          seen,
          ...(ctx.surface === 'android-app'
            ? { classification: 'RuntimeException' }
            : {})
        },
        STORED_MS
      )

      await openAbout(m)
      await ctx.checkpoint('relaunched-about', {
        expect: [{ text: SEND_TEST_ERROR }, { text: TEST_NATIVE_CRASH }],
        golden: ABOUT_GOLDEN
      })
    }
  }
})
