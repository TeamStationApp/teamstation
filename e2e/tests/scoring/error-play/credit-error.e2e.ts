import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { placeOffered } from '../../../rigs/fieldPointer'
import {
  labelHas,
  labelIs,
  labelStarts,
  withFieldPlays
} from '../../../rigs/scoring/port/field-plays'

const ANOTHER = labelStarts('Tap or drag another defender')
const CREDIT = labelStarts('Error by ')

/**
 * An Error advances the batter and asks for another defender with no home
 * plate decision yet; Finish offers a credit for each defender, Cancel goes
 * back, and the chosen credit closes the play. With the bases loaded the
 * runner from third is asked about at home, and Safe scores him.
 */
async function creditError(
  ctx: HarnessContext,
  loaded: boolean
): Promise<void> {
  await withFieldPlays(ctx, {}, async f => {
    if (loaded)
      await f.overrideBases([
        ['First base', 'Player 6'],
        ['Second base', 'Player 7'],
        ['Third base', 'Player 8']
      ])
    await f.chooseHit('Error')
    await f.shown(ANOTHER, 30000)
    const homeDecision = await f.has(labelStarts('Home plate decision'))
    await f.verify('error-asks-another-defender', () => {
      expect(homeDecision, 'no home plate decision yet').equals(false)
    })
    if (loaded) {
      await placeOffered(f.field, 1)
      await f.shown(ANOTHER, 10000)
    }
    await f.click('Finish defensive play')
    await f.shown(CREDIT)
    const credits = await f.labels(CREDIT)
    await f.verify('a-credit-each-defender', () => {
      expect(credits).has.length(loaded ? 2 : 1)
    })
    await f.click('Cancel')
    await f.click('Finish defensive play')
    await f.click(credits.at(-1)!)
    if (loaded) {
      await f.shown(labelIs('Home plate decision for Player 8'))
      await f.click('Safe')
    }
    await f.shown(labelIs('Time to edit play'), 30000)
    await f.click('Finish at-bat')
    await f.shown(labelHas('Batter Player 2'))
    const score = labelHas(`Owls ${loaded ? 1 : 0} · Hawks 0`)
    await f.shown(score)
    await f.verify('error-credited-and-scored', async () => {
      expect(await f.has(labelHas('Batter Player 2'))).equals(true)
      expect(await f.has(score)).equals(true)
    })
  })
}

/** An Error on the field, credited to a defender, with empty and loaded bases. */
export default defineHarness({
  id: 'scoring/error-play/credit-error',
  title: 'An Error advances the batter and is credited to the chosen defender',
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: ['scoring-field'],
  exclusive: false,
  surfaces: {
    // The field draws in 3D: a GPU, so the Mac's Chrome.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'empty-bases': async ctx => {
      await creditError(ctx, false)
    },
    'loaded-bases': async ctx => {
      await creditError(ctx, true)
    }
  }
})
