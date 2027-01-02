import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  inMapFrame,
  tapInMapFrame,
  waitInMapFrame
} from '../../../rigs/mapFrame'
import { answerFrames, REFUSING_SCRIPT } from '../../../rigs/mapStandIns'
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
 * A stack serves the real Google, which only refuses a bad key, so the
 * refusal is given to the map's frame in place of Google's script
 * (`rigs/mapStandIns.ts`); Retry then draws Google's own map.
 */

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
  const { web, ids, visit } = await openStageWeb(ctx, 'fields')
  const fieldId = must(ids.field, 'Field 1')
  const point = (await storedPin(ctx, fieldId))!
  const path = stagePaths(ids).field
  await answerFrames(web, { google: { script: REFUSING_SCRIPT } })
  await visit(path)
  await pageHolds(web, 'Step 1: Where it is')
  await waitInMapFrame(web, `${PANEL}.shown`)
  await ctx.checkpoint('map-failed-panel', {
    readBack: async () => {
      const panel = await inMapFrame<{
        text: string
        retry: string
        mapHidden: boolean
      }>(web, PANEL)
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
  await answerFrames(web, {})
  await tapInMapFrame(web, '#retry')
  await waitInMapFrame(web, 'window.pinMarker != null')
  await ctx.checkpoint('map-drawn-again', {
    readBack: async () => {
      const lat = await inMapFrame<number>(
        web,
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
