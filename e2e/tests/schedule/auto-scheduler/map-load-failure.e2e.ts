import { expect } from 'chai'

import { FRAME_SCRIPT_GAP, pageFor } from '../../../core/masonGap'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  inMapFrame,
  pointInMapFrame,
  waitInMapFrame
} from '../../../rigs/eventWeb'
import {
  must,
  openStageWeb,
  pageHolds,
  stagePaths,
  storedPin
} from '../../../rigs/schedule/divisionStages'

/**
 * When Google refuses the map's key, a field's map gives way to a panel:
 * "The map couldn’t load", the field's coordinates and Retry, which draws
 * the map again (legacy F8's failure, `src/app/autoSchedulerFixes.e2e.ts`).
 * The legacy module loaded its Google stand-in again with `authFailure=1`
 * inside the map's frame; a stack serves the real Google, which only
 * refuses a bad key.
 */

/**
 * The stack has no Google Maps stand-in a scenario can make refuse the key
 * (call `gm_authFailure`) and then accept it again.
 */
function needsRefusingMaps(): void {
  throw new BlockedError(
    'waiting on lane 0: a Google Maps script stand-in on the stack that a scenario can make refuse the key and then accept it (PUT /__e2e/google-maps { refuse: true } | null)'
  )
}

/** The failure panel inside the map's frame. */
const PANEL = `(() => {
  const failed = document.querySelector('#failed')
  const retry = document.querySelector('#retry')
  const map = document.querySelector('#map')
  return {
    shown: failed != null && !failed.hidden,
    text: failed == null ? '' : String(failed.textContent),
    retry: retry == null ? '' : String(retry.textContent),
    mapHidden: map == null ? false : map.hidden
  }
})()`

async function failedThenRetry(ctx: HarnessContext): Promise<void> {
  needsRefusingMaps()
  const { web, ids, visit } = await openStageWeb(ctx, 'fields')
  const fieldId = must(ids.field, 'Field 1')
  const control = ctx.stack.control!
  const point = (await storedPin(ctx, fieldId))!
  const path = stagePaths(ids).field
  await control.call('PUT', 'google-maps', { refuse: true })
  await visit(path)
  await pageHolds(web, 'Step 1: Where it is')
  const page = pageFor(web, FRAME_SCRIPT_GAP)
  await waitInMapFrame(page, `${PANEL}.shown`)
  await ctx.checkpoint('map-failed-panel', {
    readBack: async () => {
      const panel = await inMapFrame<{
        text: string
        retry: string
        mapHidden: boolean
      }>(page, PANEL)
      expect(panel.text).includes('The map couldn’t load')
      expect(panel.text).includes(
        `${point.latitude.toFixed(5)}, ${point.longitude.toFixed(5)}`
      )
      expect(panel.retry).equals('Retry')
      expect(panel.mapHidden).equals(true)
    }
  })
  await web.m.takeScreenshot(ctx.artifact('field-map-failed.png'))
  // Retry loads the map again, and it draws.
  await control.call('PUT', 'google-maps', null)
  const retry = await pointInMapFrame(page, '#retry')
  await web.m.tapOn({ point: `${Math.round(retry.x)},${Math.round(retry.y)}` })
  await waitInMapFrame(page, 'window.pinMarker != null')
  await ctx.checkpoint('map-drawn-again', {
    readBack: async () => {
      const lat = await inMapFrame<number>(
        page,
        `(() => { const p = window.pinMarker.position; return typeof p.lat === 'function' ? p.lat() : p.lat })()`
      )
      expect(lat).equals(point.latitude)
    }
  })
}

export default defineHarness({
  id: 'schedule/auto-scheduler/map-load-failure',
  title:
    "A field's map that Google refuses shows the couldn't-load panel with its coordinates, and Retry draws it again",
  kind: 'e2e',
  covers: [
    'src/app/components/pinMapDocument.ts',
    'src/app/components/MapFrame.tsx',
    'src/app/screens/FieldScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['auto-scheduler-division'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: ['google-maps'],
  apps: [],
  secrets: ['googleMaps'],
  costUsd: 0,
  minutes: 3,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'failed-then-retry': failedThenRetry
  }
})
