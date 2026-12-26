import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { waitForCss } from '../../../core/webReads'
import { anywhere } from '../../../rigs/people/namePrivacyLogic'
import { withPrivacyWeb } from '../../../rigs/people/namePrivacyWeb'

/**
 * E4: the scorekeeper, who may read Alex Lee in full, walks him. On first,
 * the scoring diamond names him by the public label, Alex L, and no
 * nameplate holds his surname, while the scorer's own play label and the
 * lineup sheet read him in full, as their reader may.
 * The diamond is drawn in 3D, so the browser needs a GPU.
 */
async function diamondVsSheet(ctx: HarnessContext): Promise<void> {
  await withPrivacyWeb(ctx, async web => {
    const scorer = await web.as('scorekeeper')
    const { m } = scorer.session
    await scorer.open(`/games/${web.ids.game}/score`, 'BUNT')
    await waitForCss(scorer.session, 'canvas[data-field-ready="true"]')
    // The world's game holds one ball: three more walk Alex.
    for (let ball = 0; ball < 3; ball++) {
      await m.tapOn({ css: '[aria-label="Ball"]' })
      await m.waitForAnimationToEnd()
    }
    const plates = async (): Promise<string[]> =>
      await scorer.session.web.evaluate(() =>
        // Written for the page, where the test's own helpers are not.
        Array.from(document.querySelectorAll('[data-nameplate]')).map(plate =>
          String(plate.textContent)
        )
      )
    await scorer.session.web.waitFor(() =>
      Array.from(document.querySelectorAll('[data-nameplate]')).some(
        plate => plate.textContent === 'Alex L'
      )
    )
    expect((await plates()).filter(plate => plate.includes('Lee'))).deep.equals(
      []
    )
    // The diamond's nameplates are the public label (checked above); the play
    // label under the controls names the play for its reader, in full here.
    await scorer.shot('scoring-overlay', [
      { text: 'Alex L' },
      { text: anywhere('Alex Lee walks') }
    ])
    await m.tapOn({ css: '[aria-label="Open scoring menu"]' })
    await scorer.tap('Set Team Rosters')
    // The sheet draws its tabs again as it finishes opening: a tap that
    // finds the tab it aimed at replaced is made again on the new one.
    for (let attempt = 1; ; attempt++) {
      try {
        await m.tapOn({ css: '[aria-label="Away Team"]' })
        break
      } catch (error) {
        if (attempt === 3 || !String(error).includes('detached')) throw error
      }
    }
    await m.tapOn({ css: '[aria-label="Lineup"]' })
    await scorer.batsFirst('Alex Lee')
    await scorer.shot('scoring-lineup', [{ text: anywhere('Alex Lee') }])
  })
}

export default defineHarness({
  id: 'people/name-privacy/diamond',
  title:
    'The scoring diamond names a walked batter by the public label while the lineup sheet reads him in full',
  kind: 'e2e',
  covers: [
    'src/app/scoring/**',
    'src/common/scoring/readerNames.ts',
    'src/server/users/readerNames.ts'
  ],
  stack: 'isolated',
  fixtures: ['name-privacy'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 3,
  guards: [],
  faults: ['api-500', 'api-hang', 'socket-drop', 'wrong-data', 'not-saved'],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'diamond-vs-sheet': diamondVsSheet }
})
