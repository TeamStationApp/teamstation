import { writeFileSync } from 'node:fs'

import { masonCommand, masonGap } from '../../../core/masonGap'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type SurfaceNeeds
} from '../../../core/spec'
import {
  openPhoneScorer,
  type PhoneScorer,
  scorePath
} from '../../../rigs/scoring/phoneScorer'

/**
 * The scoring field with all nine positions empty (`empty-defense`: neither
 * team has a player) fits every position's label, at the phone's normal
 * text size and at its largest standard one: P, C, 1B … RF, each "Assign …" or bare,
 * all on screen, in the app on iPhone and Android and in Safari.
 */

const POSITIONS = ['P', 'C', '1B', '2B', 'SS', '3B', 'LF', 'CF', 'RF']

/**
 * The scoring field of the `empty-defense` game, signed in as the scorer.
 * `beforeOpen` runs once the app is launched and signed in, before the link
 * opens the field: a step that relaunches the app (iOS text size) keeps the
 * session and leaves the field to open after it.
 */
async function openEmpty(
  ctx: HarnessContext,
  beforeOpen?: (app: PhoneScorer) => Promise<void>
): Promise<PhoneScorer> {
  const world = await ctx.fixture('empty-defense')
  const app = await openPhoneScorer(ctx, 'scorer')
  if (beforeOpen != null) await beforeOpen(app)
  await app.open(scorePath(world.ids.game))
  await app.m.assertVisible({ text: 'Assign a pitcher', timeout: 60000 })
  // A first-run notice, when the app shows one, is dismissed.
  if ((await app.nodes()).some(node => node.text === 'OK'))
    await app.m.tapOn({ text: '^OK$' })
  return app
}

async function capture(
  ctx: HarnessContext,
  app: PhoneScorer,
  size: string
): Promise<void> {
  if (app.browser)
    // Safari's tree leaves the nameplates out: the web field draws them as
    // DOM labels ("Assign P", text "P") inside its role="img" "Baseball
    // field", whose children it hides. The tree keeps the toast and the
    // board's "Pitcher unassigned"; the labels are judged on the screen.
    await ctx.checkpoint(
      `safari-${size}`,
      {
        expect: [
          { text: 'Assign a pitcher' },
          { text: '.*Pitcher unassigned.*' }
        ],
        compare: 'ai',
        prompt: `On the baseball field, each of the nine positions ${POSITIONS.join(', ')} shows its label whole, in a dashed box of its own, and every box is on screen.`
      },
      app.m
    )
  else
    for (const position of POSITIONS)
      await app.m.assertVisible({
        text: `^(Assign )?${position}$`,
        timeout: 15000
      })
  const mode = app.browser ? 'safari' : app.platform
  await app.m.takeScreenshot({ path: ctx.artifact(`${mode}-${size}.png`) })
  writeFileSync(
    ctx.artifact(`${mode}-${size}.json`),
    JSON.stringify(await app.m.hierarchy(), null, 2)
  )
}

/**
 * The Dynamic Type size the largest-text row sets on an iPhone: the largest
 * outside the accessibility sizes, which the app does not support.
 */
const LARGEST_IOS = 'extraExtraExtraLarge'

const TEXT_SIZE = { commands: ['setTextSize', 'resetTextSize'] }

/**
 * Mason's `setTextSize` / `resetTextSize` data, whether or not the client
 * wraps it in `data`.
 */
function textSizeData(answer: unknown): Record<string, unknown> {
  const data = (answer as { data?: unknown } | null | undefined)?.data
  const value = data != null && typeof data === 'object' ? data : answer
  return value != null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {}
}

/**
 * The field at the iPhone's largest standard text size. On a physical iPhone Mason's
 * `setTextSize` relaunches the app under test with
 * `-UIPreferredContentSizeCategoryName`, so it is given the app's id, runs
 * after the scorer's fresh launch and sign-in (a later fresh launch would
 * drop it), and the field is opened after it. `resetTextSize` relaunches the
 * app at the device's own size however the row went. Each answer is kept as
 * `text-size.json`.
 */
async function largestTextIos(ctx: HarnessContext): Promise<void> {
  const appId = ctx.app('teamstation-ios')
  const answers: Record<string, unknown> = {}
  let sized: any
  let failure: { error: unknown } | undefined
  try {
    const app = await openEmpty(ctx, async ({ m }) => {
      sized = m
      const set = textSizeData(
        await masonCommand(
          'text-size',
          TEXT_SIZE,
          async () => await m.setTextSize({ size: LARGEST_IOS, appId })
        )
      )
      answers.setTextSize = set
      if (
        set.scope !== 'app' ||
        set.appId !== appId ||
        set.size !== LARGEST_IOS
      )
        throw new Error(
          `setTextSize did not relaunch ${appId} at ${LARGEST_IOS}: ${JSON.stringify(set)}`
        )
    })
    await capture(ctx, app, 'largest')
  } catch (error) {
    failure = { error }
  }
  // resetTextSize runs however the row went; when the row already failed,
  // its own failure is the one reported.
  if (sized != null)
    try {
      answers.resetTextSize = textSizeData(
        await masonCommand(
          'text-size',
          TEXT_SIZE,
          async () => await sized.resetTextSize()
        )
      )
    } catch (error) {
      answers.resetTextSize = { error: String(error) }
      failure ??= { error }
    }
  writeFileSync(
    ctx.artifact('text-size.json'),
    JSON.stringify(answers, null, 2)
  )
  if (failure != null) throw failure.error
}

const phone = (needs: string): SurfaceNeeds => ({
  // The scoring field draws in 3D: a GPU, so a physical phone.
  devices: [
    { role: 'device', needs: [needs, 'gpu'], simulator: 'never' as const }
  ]
})

export default defineHarness({
  id: 'scoring/position-font-fit/empty-positions',
  title: "Every empty position's label fits on the scoring field",
  kind: 'e2e',
  covers: [
    'src/app/field/NativeNameplates.tsx',
    'src/app/scoring/DefensiveField.tsx',
    'src/app/scoring/PlayerPositionField.tsx'
  ],
  stack: 'isolated',
  fixtures: ['empty-defense'],
  exclusive: false,
  surfaces: {
    'ios-app': phone('ios-phone'),
    'android-app': phone('android-phone'),
    'web-safari-ios': phone('ios-phone')
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  // Safari's one AI look at the field.
  costUsd: 0.05,
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'normal-text': async ctx => {
      await capture(ctx, await openEmpty(ctx), 'normal')
    },
    // The phone's text size is a system setting: on iOS its content size
    // (Mason's setTextSize, for the app under test on a physical iPhone),
    // on Android its font scale. Safari's page has no such setting.
    'largest-text': async ctx => {
      if (ctx.surface === 'web-safari-ios') {
        ctx.degrade('Safari has no system text size to set for the page')
        return
      }
      if (ctx.surface === 'ios-app') {
        await largestTextIos(ctx)
        return
      }
      throw new BlockedError(
        masonGap(
          'text-size',
          'Mason sets the text size on iOS only (setTextSize answers UNSUPPORTED on Android), so the Android font scale 1.3 cannot be set and the largest-text labels cannot be shown'
        )
      )
    }
  }
})
