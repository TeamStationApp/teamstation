import { expect } from 'chai'

import { launchAppFresh } from '../../../core/cloudPhone'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'
import { assessmentDay } from '../../../rigs/league/assessmentDay'
import { proof } from '../../../rigs/league/assessmentPeople'
import {
  flatten,
  type HierarchyNode
} from '../../../rigs/people/pinnedHeadLogic'
import { stackSql } from '../../../rigs/umpires/seed'
import { NARROW, signedIn, WIDE } from '../../../rigs/umpires/session'
import { until as waitForWeb } from '../../../rigs/umpires/web'

/**
 * Taps a dialog's Done after typing in it. On an iPhone the driver's typing
 * puts the keyboard away for a moment, and the dialog, which sits above the
 * keyboard, drops and rises again: a tap aimed at Done meanwhile lands beside
 * the dialog. So there it waits until two reads, further apart than that,
 * find Done in one place.
 */
async function tapDone(
  ctx: HarnessContext,
  m: ReturnType<HarnessContext['attached']>
): Promise<void> {
  if (ctx.surface === 'ios-app') {
    const places = async (): Promise<string> =>
      JSON.stringify(
        flatten((await m.hierarchy()) as HierarchyNode)
          .filter(node => node.text === 'Done')
          .map(node => node.bounds)
      )
    let last = await places()
    let still = false
    for (let i = 0; i < 8 && !still; i++) {
      await new Promise(resolve => setTimeout(resolve, 1500))
      const now = await places()
      still = now === last && now !== '[]'
      last = now
    }
    expect(still, 'Done holds still after typing').eq(true)
  }
  await m.tapOn({ text: '^Done$' })
}

async function field(ctx: HarnessContext, narrow: boolean): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const id = await assessmentDay(ctx, world, 'Saturday tryouts')
  const path = '/groups/league/' + world.ids.league + '/assessments/' + id
  const web =
    ctx.surface === 'web-chromium'
      ? await signedIn(ctx, world, 'uma', narrow ? NARROW : WIDE, {
          clock: false,
          path
        })
      : undefined
  const reviewing =
    web != null && !narrow
      ? await signedIn(ctx, world, 'ada', WIDE, { clock: false, path })
      : undefined
  if (reviewing != null) {
    await reviewing.m.tapOn({ text: 'View assessment results', timeout: 15000 })
    await reviewing.m.assertVisible({
      text: '1 player · 0 complete · 0 partial · 1 unrated'
    })
    await reviewing.m.tapOn({ text: 'Assessor ratings for .*' })
    await reviewing.m.assertVisible({ text: 'Combined ratings' })
  }
  const appId =
    web == null
      ? ctx.app(
          ctx.surface === 'android-app'
            ? 'teamstation-android'
            : 'teamstation-ios'
        )
      : undefined
  let m = web?.m
  if (m == null) {
    const android = ctx.surface === 'android-app'
    if (appId == null) throw Error('Missing assessor device application')
    m = await ctx.attach('assessor', {
      platform: android ? 'android' : 'ios',
      appId
    })
    await launchAppFresh(m, { appId })
    await pointAtStack(m, ctx.stack.origin, appId)
    await ctx.signIn('uma', m)
    await openInApp(m, appId, appLink(path))
  }
  await ctx.checkpoint(
    'assigned-player',
    {
      expect: [
        { text: 'Your progress · 0 of 1 player rated by you', timeout: 15000 }
      ]
    },
    m
  )
  await m.tapOn({ text: '^Do player assessments(,.*)?$', timeout: 15000 })
  await m.assertVisible({ text: 'Rating station, Throwing' })
  if (web != null) {
    await m.tapOn({ css: '[aria-label^="Throwing for "]' })
    await m.pressKey({ key: 'Enter' })
    await m.tapOn({ css: 'input[aria-label="Enter rating"]' })
  } else {
    await m.longPressOn({ text: '^N/A$' })
    // The typed-entry field itself. iOS names an empty field by its label,
    // so there '^N/A$' finds the wheel behind the dialog, whose centre lies
    // under the dialog's Cancel once the keyboard is up; Android shows the
    // field's "N/A" placeholder as its text.
    await m.tapOn({
      text: ctx.surface === 'ios-app' ? '^Enter rating$' : '^N/A$'
    })
  }
  await m.inputText({ text: '4' })
  await tapDone(ctx, m)
  await m.tapOn({ text: 'Edit Field note for .*' })
  await m.tapOn({ id: 'assessment-note' })
  await m.inputText({ text: 'Clean pickup' })
  await m.pressKey({ key: 'Enter' })
  await m.inputText({ text: 'Quick throw' })
  await tapDone(ctx, m)
  if (reviewing != null) {
    await waitForWeb(reviewing, () => {
      const sheet = document.querySelector(
        '[data-testid="assessment-assessor-rows"]'
      )
      return (
        sheet instanceof HTMLElement && sheet.innerText.includes('Quick throw')
      )
    })
  }
  const sql = stackSql(ctx)
  // "Saved" fades two seconds after a save, so the checkpoint reads what
  // stays: the station, and no failed save's actions. The read-back proves
  // the save.
  await ctx.checkpoint(
    'recorded-rating-and-note',
    {
      expect: [
        { text: 'Rating station, Throwing' },
        { text: '^Retry save$', absent: true },
        { text: '^Apply my edit$', absent: true }
      ],
      readBack: async () => {
        const until = Date.now() + 8000
        let values: Array<Record<string, unknown>> = []
        do {
          values = (
            await sql(
              'select reading,note from assessment_entries where assessment_id=$1 order by rating_id',
              [id]
            )
          ).rows
          if (values.length === 2) break
          await new Promise(resolve => setTimeout(resolve, 75))
        } while (Date.now() < until)
        expect(values).deep.equal([
          { reading: 4, note: null },
          { reading: null, note: 'Clean pickup\nQuick throw' }
        ])
      }
    },
    m
  )
  if (web != null && !narrow) await proof(ctx, web, 'assessment-entry-1440.png')
  // Reopen the overview through its own navigation and inspect the authored sheet.
  if (web != null) await m.openLink({ link: ctx.stack.origin + path })
  else await openInApp(m, appId!, appLink(path))
  await m.assertVisible({ text: '^Do player assessments(,.*)?$' })
  await m.assertVisible({ text: 'Your progress · 1 of 1 player rated by you' })
  await m.tapOn({ text: 'View assessment results' })
  await m.assertVisible({
    text: '1 player · 1 complete · 0 partial · 0 unrated'
  })
  await m.tapOn({ text: 'Assessor ratings for .*' })
  await m.assertVisible({ text: 'Assessor ratings for player .*' })
  await m.assertVisible({ text: 'Uma Lee' })
  await m.tapOn({ text: '^Done$' })
  if (web != null && !narrow)
    await proof(ctx, web, 'assessment-results-1440.png')
}

export default defineHarness({
  id: 'league/assessments/field-entry',
  title:
    'An assigned assessor records a rating and multiline note and reads the authored result',
  kind: 'e2e',
  covers: [
    'src/app/assessments/AssessmentEntry.tsx',
    'src/app/assessments/AssessmentWheel.tsx',
    'src/app/assessments/AssessorSheet.tsx',
    'src/server/assessments/service.ts'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } },
    'android-app': {
      devices: [
        { role: 'assessor', needs: ['android-phone'], simulator: 'never' }
      ]
    },
    'ios-app': {
      devices: [{ role: 'assessor', needs: ['ios-phone'], simulator: 'never' }]
    }
  },
  services: [],
  apps: ['teamstation-android', 'teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: ['api-500', 'api-hang', 'api-garbage', 'wrong-data', 'not-saved'],
  manual: false,
  scenarios: {
    'rate-and-reopen': async ctx => {
      await field(ctx, false)
    },
    'phone-width-field': async ctx => {
      await field(ctx, true)
    }
  }
})
