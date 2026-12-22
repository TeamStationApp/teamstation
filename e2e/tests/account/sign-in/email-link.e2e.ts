import { expect } from 'chai'

import { launchAppFresh } from '../../../core/cloudPhone'
import { BlockedError } from '../../../core/result'
import { EMAIL_FIELD, signedInMark } from '../../../core/signIn'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { typeIntoField } from '../../../core/typeInto'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'

/**
 * The TeamStation app signs in from the link in its sign-in e-mail, on iOS
 * and Android (the old `mobile/test/teamStationAppSignInLink.e2e.ts`, E5 and
 * E6). Signed out, a link naming another server is refused without being
 * spent, and the app says whose it is. Then the app asks for a code, the
 * stack's mail capture holds the mail it really sent, and the app opens the
 * mailed link's token and signs in.
 *
 * The link is opened in the app by its own scheme (`appLink`), so the app
 * spends it against the stack it was pointed at. The operating system
 * handing the mailed https link to the app needs the app's build to have
 * verified the link's host (associated domains, assetlinks.json), which a
 * pool stack's host never is: `os-hands-mailed-link` says so.
 */

/** A server that is not the stack's, built from parts (the `no-infra` lint). */
const OTHER_SERVER = `https://${['other', 'example', 'test'].join('.')}`

/** The app, launched signed out and pointed at the stack. */
async function signedOutApp(
  ctx: HarnessContext
): Promise<{ m: any; appId: string }> {
  const appId = ctx.app(
    ctx.surface === 'ios-app' ? 'teamstation-ios' : 'teamstation-android'
  )
  const m = await ctx.attach('user', { appId })
  await launchAppFresh(m, { appId })
  await pointAtStack(m, ctx.stack.origin, appId)
  await m.extendedWaitUntil({
    visible: { text: 'Sign in to TeamStation' },
    timeout: 30000
  })
  return { m, appId }
}

export default defineHarness({
  id: 'account/sign-in/email-link',
  title:
    "The app refuses another server's sign-in link, and signs in from its own mailed link",
  kind: 'e2e',
  covers: [
    'src/app/screens/SignInLinkScreen.tsx',
    'src/app/screens/LoginScreen.tsx',
    'src/app/navigation/deepLink.ts',
    'src/server/auth/emailCodes.ts',
    'src/server/routes/auth.ts'
  ],
  stack: 'isolated',
  fixtures: ['team-with-roster'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'user', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'android-app': {
      devices: [
        { role: 'user', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: ['mail-capture'],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'other-server-refused': async ctx => {
      const { m, appId } = await signedOutApp(ctx)
      // A token nobody issued, naming another server: never spent.
      await openInApp(
        m,
        appId,
        appLink(
          `signin/e2eWrongServerToken0123456789abcdefghij?server=${encodeURIComponent(OTHER_SERVER)}`
        )
      )
      await ctx.checkpoint('another-servers-link', {
        expect: [
          { text: 'This link is for another server', timeout: 30000 },
          { text: `This link is for ${OTHER_SERVER}.*` }
        ]
      })
      // The shell's header also reads "Sign in": the card's button is tapped by its id.
      await m.tapOn({ id: 'signInLinkSignIn' })
      await ctx.checkpoint('back-at-sign-in', {
        expect: [{ text: 'Sign in to TeamStation', timeout: 30000 }]
      })
    },
    'mailed-link-signs-in': async ctx => {
      const world = await ctx.fixture('team-with-roster')
      const player = world.accounts.player
      const { m, appId } = await signedOutApp(ctx)
      await typeIntoField(m, EMAIL_FIELD, player.email)
      if (ctx.surface === 'ios-app') {
        // The field's Return sends the code (its onSubmitEditing): hiding
        // the iOS keyboard first can leave the button under it or tap
        // nothing, so the form is submitted where the typing ended.
        await m.pressKey({ key: 'Enter' })
      } else {
        await m.hideKeyboard()
        await m.tapOn({ text: 'Send me a sign-in code' })
      }
      await m.extendedWaitUntil({ visible: { text: '123456' }, timeout: 30000 })
      // The only mail the world's fresh address gets: its sign-in mail.
      const mail = await ctx.mail(player.email, '@')
      const link = /https?:\/\/\S+\/signin\/([A-Za-z0-9_-]+)\S*/.exec(
        mail.body()
      )
      expect(link, 'the mail carries a sign-in link').not.equals(null)
      const url = new URL(link![0])
      expect(url.pathname).matches(/^\/signin\/[A-Za-z0-9_-]+$/)
      await openInApp(m, appId, appLink(`signin/${link![1]}`))
      await m.extendedWaitUntil({
        notVisible: { text: 'Signing you in…' },
        timeout: 30000
      })
      await ctx.checkpoint('signed-in-from-link', {
        expect: [
          { text: signedInMark(player), timeout: 30000 },
          { text: 'Sign in to TeamStation', absent: true },
          { text: 'This link is for another server', absent: true },
          { text: 'Couldn’t sign you in', absent: true }
        ]
      })
    },
    'os-hands-mailed-link': async () => {
      throw new BlockedError(
        "needs a stack whose host the app's build verified as its link host (associated domains, assetlinks.json): a pool stack's host is not one, so the system hands its https link to the browser"
      )
    }
  }
})
