import { expect } from 'chai'

import type { SchedulePreview } from '../../../../src/common/schedulePreviews'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  api,
  fillLabel,
  HARBOR_ADDRESS,
  labelled,
  labelText,
  must,
  openedPreview,
  openStageWeb,
  pageHolds,
  sqlRows,
  stagePaths,
  tapLabel,
  tapText
} from '../../../rigs/schedule/divisionStages'

/**
 * Division constraints add a field of a venue nobody has claimed (legacy F6,
 * `src/app/autoSchedulerFixes.e2e.ts`): the picker opens in field mode, the
 * field is added at once with no size step, the run builds and publishes on
 * it alone, and, unchecked, it stays listed with its Remove action when the
 * admin comes back.
 */

const AUTO_SCHEDULER = 'Auto-Scheduler, Fields, division settings and schedules'

type Web = Parameters<typeof api>[0]

/** Waits until the run-field row with this label is unchecked. */
async function unchecked(web: Web, label: string): Promise<void> {
  await web.page.waitForFunction(
    (wanted: string) => {
      const row = document.querySelector(`[aria-label="${wanted}"]`)
      return row !== null && !String(row.textContent).startsWith('✓')
    },
    { timeout: 15000 },
    label
  )
}

/** F6, from the `setup` stage (the legacy E7) and the world's Harbor Field. */
async function unclaimedField(ctx: HarnessContext): Promise<void> {
  const { web, ids, names, visit } = await openStageWeb(ctx, 'setup')
  const paths = stagePaths(ids)
  const diamond = must(ids.harborDiamond, 'Harbor Diamond')
  const harbor = `Harbor Diamond, ${names.harbor}`
  const fieldOne = `Field 1, ${names.park}`
  const settingsPath = `/divisions/${encodeURIComponent(ids.division)}/schedule-settings`
  await visit(paths.division(ids.division))
  await pageHolds(web, 'SELECT FIELDS TO USE')
  await pageHolds(web, fieldOne)
  expect(await labelText(web, harbor)).equals(null)
  // Add field opens the picker in field mode: a venue, then its field. The
  // stack holds every seed's Harbor Field, so the search names this one.
  await tapLabel(web, 'Add a field from the registry')
  await pageHolds(web, 'Choose field')
  await fillLabel(web, 'Search venues', names.harbor)
  await tapLabel(web, `${names.harbor}, ${HARBOR_ADDRESS}`)
  await pageHolds(web, 'Harbor Diamond')
  await tapLabel(web, 'Harbor Diamond, 50/70')
  await web.page.waitForFunction(
    () => document.querySelector('[data-testid="field-picker"]') === null,
    { timeout: 15000 }
  )
  await pageHolds(web, `${names.harbor} · unclaimed`)
  await pageHolds(web, 'Field added.')
  await ctx.checkpoint('unclaimed-field-added', {
    readBack: async () => {
      expect(await labelText(web, harbor)).equals(
        `✓${harbor}50/70 · ${names.harbor} · unclaimed`
      )
    }
  })
  // Field 1 leaves the run, so every game goes to Harbor Diamond.
  await tapLabel(web, fieldOne)
  await unchecked(web, fieldOne)
  await ctx.checkpoint('only-harbor-in-run', {
    readBack: async () => {
      const setup = await api<{ settings: { fieldIds: string[] } }>(
        web,
        'GET',
        settingsPath
      )
      expect(setup.settings.fieldIds).deep.equals([diamond])
    }
  })
  await web.m.takeScreenshot(ctx.artifact('run-fields-after.png'))
  // Build the division's schedule, working around its two games on Field 1.
  await visit(paths.scheduler)
  await pageHolds(web, 'Build schedule')
  await tapText(web, 'Build schedule')
  await pageHolds(web, 'These divisions already have 2 upcoming games')
  await tapLabel(web, 'Work around them')
  const previewId = await openedPreview(web)
  await pageHolds(web, 'Publish this option')
  const preview = await api<SchedulePreview>(
    web,
    'GET',
    `/schedule-previews/${encodeURIComponent(previewId)}`
  )
  expect(preview.options.length).greaterThan(0)
  const planned = preview.options[0].games
  expect(planned.length).greaterThan(0)
  expect(planned.every(game => game.fieldId === diamond)).equals(true)
  await tapText(web, 'Publish this option')
  await pageHolds(web, `${planned.length} games scheduled`)
  // The division's games over the API: the two it had on Field 1, and every
  // new one on Harbor Diamond.
  await ctx.checkpoint('published-on-harbor', {
    readBack: async () => {
      const listed = (
        await api<{
          games: Array<{ id: string; startAt: string; venue: string | null }>
        }>(web, 'GET', `/divisions/${encodeURIComponent(ids.division)}`)
      ).games
      const published = await sqlRows(
        ctx,
        'select id from games where schedule_preview_id = $1',
        [previewId]
      )
      const fresh = new Set(published.map(game => String(game.id)))
      expect(fresh.size).equals(planned.length)
      const newGames = listed.filter(game => fresh.has(game.id))
      expect(newGames.length).equals(planned.length)
      expect(listed.length).equals(planned.length + 2)
      for (const game of newGames) {
        const { game: scheduled } = await api<{
          game: { fieldId: string; fieldSize: string; venue: string }
        }>(web, 'GET', `/games/${encodeURIComponent(game.id)}/scheduling`)
        expect(
          {
            fieldId: scheduled.fieldId,
            fieldSize: scheduled.fieldSize,
            venue: scheduled.venue
          },
          game.id
        ).deep.equals({
          fieldId: diamond,
          fieldSize: '50/70',
          venue: names.harbor
        })
      }
    }
  })
  // Unchecked, the added field stays listed after the admin leaves the
  // screen and comes back, with its Remove action.
  await visit(paths.division(ids.division))
  await pageHolds(web, 'SELECT FIELDS TO USE')
  await tapLabel(web, harbor)
  await unchecked(web, harbor)
  // The Auto-Scheduler row is on the Season screen of the division's own
  // season, read through the API.
  const { group } = await api<{ group: { season: { id: string } } }>(
    web,
    'GET',
    `/divisions/${encodeURIComponent(ids.division)}`
  )
  await visit(`/seasons/${encodeURIComponent(group.season.id)}`)
  await labelled(web, AUTO_SCHEDULER)
  await visit(paths.division(ids.division))
  await pageHolds(web, 'SELECT FIELDS TO USE')
  await pageHolds(web, `${names.harbor} · unclaimed`)
  await labelled(web, `Remove ${harbor} from the list`)
  await ctx.checkpoint('unchecked-field-kept', {
    readBack: async () => {
      expect(await labelText(web, harbor)).equals(
        `${harbor}50/70 · ${names.harbor} · unclaimed`
      )
      expect(
        (
          await api<{ settings: { fieldIds: string[] } }>(
            web,
            'GET',
            settingsPath
          )
        ).settings.fieldIds
      ).deep.equals([])
      const kept = await api<{ addedFieldIds: string[] }>(
        web,
        'GET',
        `/leagues/${encodeURIComponent(ids.league)}/schedule-setup`
      )
      expect(kept.addedFieldIds).deep.equals([diamond])
    }
  })
  await web.m.takeScreenshot(ctx.artifact('run-fields-kept.png'))
}

export default defineHarness({
  id: 'schedule/auto-scheduler/run-fields',
  title:
    "A division's run takes a field of a venue nobody has claimed, builds and publishes on it, and keeps it listed once unchecked",
  kind: 'e2e',
  covers: [
    'src/app/screens/ScheduleDivisionScreen.tsx',
    'src/app/screens/AutoSchedulerScreen.tsx',
    'src/app/screens/SchedulePreviewScreen.tsx',
    'src/server/routes/schedulingSetup.ts',
    'src/server/routes/schedulePreviews.ts'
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
    'unclaimed-field': unclaimedField
  }
})
