import { expect } from 'chai'

import type { ScheduleSetup } from '../../../../src/common/divisionScheduling'
import { eventLocalFields, zoneName } from '../../../../src/common/eventTime'
import type { SchedulePreview } from '../../../../src/common/schedulePreviews'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  api,
  cellSelected,
  DIVISION_TIMEZONE,
  labelCss,
  labelled,
  openedPreview,
  openStageWeb,
  pageHolds,
  pageText,
  sqlRows,
  stagePaths,
  type StageWeb,
  tapLabel,
  tapText
} from '../../../rigs/schedule/divisionStages'

/**
 * A division is dates (legacy F2 and F2b, `src/app/autoSchedulerFixes.e2e.ts`):
 * every division's setup says its times are local to each field, whatever zone
 * it holds, and a settings save writes no zone. A division stored as UTC is
 * built in its field's local time, the preview shows each time in the
 * viewer's zone and names the field's, and Add game reads its date and
 * start at the chosen field. The browser is in Los Angeles throughout.
 */

const VIEWER = 'America/Los_Angeles'
const FIELD_ZONE = DIVISION_TIMEZONE
const LOCAL = 'Times are local to each field.'

/** A division's stored zone, as the league's schedule setup lists it. */
async function storedZone(
  stage: StageWeb,
  divisionId: string
): Promise<string> {
  const setup = await api<ScheduleSetup>(
    stage.web,
    'GET',
    `/leagues/${encodeURIComponent(stage.ids.league)}/schedule-setup`
  )
  return setup.divisions.find(division => division.id === divisionId)!.timezone
}

/** A time as the preview's game boxes show it: the viewer's, then the field's. */
function rowTime(
  game: { startAt: string },
  field: string,
  viewer: string
): string {
  const at = (timeZone: string): string =>
    new Intl.DateTimeFormat('en', {
      timeZone,
      hour: 'numeric',
      minute: '2-digit'
    }).format(new Date(game.startAt))
  return `${at(viewer)} · ${at(field)} ${zoneName(game.startAt, field)} at the field`
}

/** F2, from the `setup` stage. */
async function localToField(ctx: HarnessContext): Promise<void> {
  const stage = await openStageWeb(ctx, 'setup', {
    emulation: { timeZone: VIEWER }
  })
  const { web, ids, names, visit } = stage
  const paths = stagePaths(ids)
  const named = [
    'UTC',
    'Coordinated Universal Time',
    'Eastern Time',
    'Pacific Time',
    'America/',
    'time zone'
  ]
  expect(await storedZone(stage, ids.playoffs)).equals('UTC')
  // The Regular division holds America/New_York; the playoffs, the UTC default.
  await visit(paths.division(ids.division))
  await pageHolds(web, names.regular)
  await pageHolds(web, LOCAL)
  await ctx.checkpoint('regular-local', {
    readBack: async () => {
      const text = await pageText(web)
      for (const other of named) expect(text).not.includes(other)
    }
  })
  await visit(paths.division(ids.playoffs))
  await pageHolds(web, names.playoffs)
  await pageHolds(web, LOCAL)
  await ctx.checkpoint('playoffs-local', {
    readBack: async () => {
      const text = await pageText(web)
      for (const other of named) expect(text).not.includes(other)
    }
  })
  await web.m.takeScreenshot(ctx.artifact('division-zone-after.png'))
  // In the Auto-Scheduler, the playoffs join the run and save a number.
  const regularGames = `${names.playoffs} Regular-season games`
  await visit(paths.scheduler)
  await pageHolds(web, 'Step 2: Select division schedule constraints')
  // The division's checkbox, "Auto-schedule <division>" (a86703d7e).
  await tapLabel(web, `Auto-schedule ${names.playoffs}`)
  await labelled(web, `${regularGames}: 0`)
  await web.m.tapOn({ css: labelCss(`${regularGames}: 0`), timeout: 15000 })
  await cellSelected(web, regularGames, '0')
  await web.m.inputText({ text: '2' })
  await web.m.pressKey({ key: 'Enter' })
  await labelled(web, `${regularGames}: 2`)
  // The save stored the number and no zone.
  await ctx.checkpoint('number-saved-no-zone', {
    readBack: async () => {
      expect(await storedZone(stage, ids.playoffs)).equals('UTC')
    }
  })
  await visit(paths.division(ids.playoffs))
  await pageHolds(web, LOCAL)
  await ctx.checkpoint('playoffs-still-local', {
    readBack: async () => {
      expect(await pageText(web)).not.includes('UTC')
    }
  })
}

/** F2b, from the `setup` stage with the Regular division forced to UTC. */
async function builtInFieldTime(ctx: HarnessContext): Promise<void> {
  const stage = await openStageWeb(ctx, 'setup', {
    emulation: { timeZone: VIEWER }
  })
  const { web, ids, names, visit } = stage
  // A division's stored zone written directly, so it differs from its fields',
  // as the UTC every new division holds does; and weekday games, which this
  // scenario reads the wall times of.
  await sqlRows(ctx, 'update divisions set timezone = $1 where id = $2', [
    'UTC',
    ids.division
  ])
  await sqlRows(
    ctx,
    'update division_schedule_settings set prefer_game_on = $1 where division_id = $2',
    ['weekdays', ids.division]
  )
  expect(await storedZone(stage, ids.division)).equals('UTC')
  await visit(stagePaths(ids).scheduler)
  await pageHolds(web, 'Step 2: Select division schedule constraints')
  await tapText(web, 'Build schedule')
  await pageHolds(web, 'These divisions already have 2 upcoming games')
  await tapLabel(web, 'Work around them')
  const previewId = await openedPreview(web)
  await pageHolds(web, 'Publish this option')
  // Weekday games meet the division's windows and Field 1's 17:00–21:00 hours
  // in New York: 17:30–21:00 until June, 18:00–21:00 from June 1, for
  // 90-minute games with 10 between. Read in UTC, the 17:30 window would
  // start at 13:30 in New York, before Field 1 opens, and there would be no
  // 17:30 game.
  const preview = await api<SchedulePreview>(
    web,
    'GET',
    `/schedule-previews/${encodeURIComponent(previewId)}`
  )
  const weekday = preview.options[0].games
    .map(game => ({ game, local: eventLocalFields(game.startAt, FIELD_ZONE) }))
    .filter(({ local }) => {
      const day = new Date(`${local.date}T12:00:00Z`).getUTCDay()
      return day >= 1 && day <= 5
    })
  await ctx.checkpoint('built-in-field-time', {
    expect: [{ text: 'Publish this option' }],
    readBack: async () => {
      expect(
        preview.fields.map(field => [field.name, field.timezone])
      ).deep.equals([['Field 1', FIELD_ZONE]])
      expect(weekday.length).greaterThan(0)
      for (const { local } of weekday)
        expect(
          local.date < '2027-06-01' ? ['17:30', '19:10'] : ['18:00', '19:40'],
          JSON.stringify(local)
        ).includes(local.time)
      // The rows show Los Angeles times and name Field 1's zone.
      const shown = await pageText(web)
      for (const { game } of weekday)
        expect(shown, game.startAt).includes(rowTime(game, FIELD_ZONE, VIEWER))
      expect(shown).not.includes('UTC')
    }
  })
  // Add game reads its date and start at the chosen field.
  await tapText(web, 'Add game')
  await pageHolds(web, 'The date and start are local to the field you choose.')
  await tapLabel(web, 'Field: Choose')
  await tapText(web, `${names.park}/Field 1`)
  await pageHolds(
    web,
    `The date and start are local to Field 1 at ${names.park}.`
  )
  await ctx.checkpoint('add-game-at-field', {
    readBack: async () => {
      const text = await pageText(web)
      for (const other of ['UTC', 'America/', 'time zone'])
        expect(text).not.includes(other)
      expect(await storedZone(stage, ids.division)).equals('UTC')
    }
  })
  await web.m.takeScreenshot(ctx.artifact('preview-zone-after.png'))
}

export default defineHarness({
  id: 'schedule/auto-scheduler/division-zone',
  title:
    "A division's times are local to each field: no zone shown or saved, and a UTC division built in its field's local time",
  kind: 'e2e',
  covers: [
    'src/app/screens/ScheduleDivisionScreen.tsx',
    'src/app/screens/SchedulePreviewScreen.tsx',
    'src/app/screens/AutoSchedulerScreen.tsx',
    'src/common/eventTime.ts',
    'src/common/autoScheduler/**',
    'src/server/routes/schedulingSetup.ts'
  ],
  stack: 'isolated',
  fixtures: ['auto-scheduler-division'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'local-to-field': localToField,
    'built-in-field-time': builtInFieldTime
  }
})
