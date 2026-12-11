import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { placeFielder, setTrajectory } from '../../../rigs/fieldPointer'
import {
  ballDisabled,
  checkpoint,
  type Field,
  fieldReady,
  gone,
  labelled,
  openField,
  picture,
  present,
  ready,
  shown,
  tap,
  TWO_FRAMES
} from '../../../rigs/scoring/port/scoring-port-small'

/**
 * Scoring waits only for a pitcher: with just a pitcher on the field the
 * pitch controls are live and every empty position keeps its plate to fill,
 * and a ball hit to an empty position is played by a nameless stand-in, who
 * throws to the stand-in at first. With the mound emptied too, the screen
 * asks for a pitcher and the pitch controls wait.
 */

const PHONE = { width: 402, height: 874 }
const POSITIONS = ['P', 'C', '1B', '2B', 'SS', '3B', 'LF', 'CF', 'RF']

/** Leaves on the hosts' defense only the positions named. */
async function fieldOnly(f: Field, kept: readonly string[]): Promise<void> {
  await tap(f, 'Open scoring menu')
  await tap(f, 'Set Team Rosters')
  // The hosts take the field in the top of the first.
  await tap(f, 'Home Team')
  await tap(f, 'Defense')
  for (const position of POSITIONS)
    if (!kept.includes(position)) await tap(f, `Clear ${position}`)
  await tap(f, 'Save Rosters')
  await gone(f, labelled('Save Rosters'), 30000)
}

/** Whether the page's text says `text`. */
async function says(f: Field, text: string): Promise<boolean> {
  return (
    (await f.page.evaluate('document.body.innerText')) as string
  ).includes(text)
}

/** Taps `label`, or its copy on the screen's bottom bar. */
async function tapEither(f: Field, label: string): Promise<void> {
  await shown(f, `${labelled(label)}, ${labelled(`Bottom ${label}`)}`, 30000)
  await tap(f, (await present(f, labelled(label))) ? label : `Bottom ${label}`)
}

export default defineHarness({
  id: 'scoring/pitcher-only/stand-in-fielders',
  title: 'Scoring with only a pitcher on the field',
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
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'pitcher-alone-and-a-stand-in-at-short': async ctx => {
      const f = await openField(ctx, { size: PHONE, touch: true })
      await fieldReady(f)
      await fieldOnly(f, ['P'])
      await picture(f, 'missing-defense')
      await ready(f)
      await checkpoint(
        f,
        'pitch-controls-live',
        async () => {
          // No prompt: the pitch controls are live.
          expect(await says(f, 'Missing defensive positions')).equals(false)
          expect(await says(f, 'Assign a pitcher')).equals(false)
          expect(await ballDisabled(f)).equals(false)
          // Every empty position still has its plate to fill.
          for (const position of ['C', '1B', 'SS', 'RF'])
            expect(
              await present(f, labelled(`Assign ${position}`)),
              position
            ).equals(true)
        },
        [{ id: 'Assign C' }]
      )
      await tap(f, 'Ball')
      await shown(f, '[aria-label*="1 ball"]', 30000)

      await tap(f, 'Swing in Play')
      await tap(f, 'Batter Out')
      await shown(f, `${labelled('Ground Out')}, ${labelled('Throw Out')}`)
      await tap(
        f,
        (await present(f, labelled('Ground Out'))) ? 'Ground Out' : 'Throw Out'
      )
      await shown(
        f,
        '[aria-label^="Tap or drag a player to where the ball was fielded"]'
      )
      // The empty shortstop's spot fields it.
      await f.page.evaluate(TWO_FRAMES)
      await placeFielder(f.field, 'SS')
      await shown(f, '[aria-label^="Drag up and down for ball trajectory."]')
      // While the play is open the shortstop's spot is a fielder, with no
      // name and no plate. The plates follow the field's next drawn frame.
      await gone(f, labelled('Assign SS'), 2000)
      await checkpoint(f, 'stand-in-at-short', async () => {
        expect(await present(f, labelled('Assign SS'))).equals(false)
        expect(await present(f, labelled('Assign 1B'))).equals(true)
      })
      // The angle the control starts at will do for a ground ball.
      await f.page.evaluate(TWO_FRAMES)
      await setTrajectory(f.field)
      await shown(f, '[aria-label^="Tap or drag the next defender"]', 30000)
      await picture(f, 'stand-in-fielder')
      // The stand-in at short throws to the stand-in at first.
      await placeFielder(f.field, '1B')
      await tapEither(f, 'Finish defensive play')
      await shown(f, '[aria-label*=" 1 outs"], [aria-label*=" 1 out"]', 30000)
      // With nobody on, the play closes once its correction time is up: a
      // press that finds it already closed has nothing left to do.
      if (await present(f, labelled('Finish at-bat')))
        await tap(f, 'Finish at-bat').catch(async (error: unknown) => {
          if (await present(f, labelled('Finish at-bat'))) throw error
        })
      await shown(f, '[aria-label*="Batter Player 2"]', 30000)
      // The play over, short is an empty plate again.
      await shown(f, labelled('Assign SS'), 30000)
      await shown(f, labelled('Assign 1B'), 30000)
      await checkpoint(
        f,
        'plates-back-after-the-play',
        async () => {
          expect(await present(f, labelled('Assign SS'))).equals(true)
          expect(await present(f, labelled('Assign 1B'))).equals(true)
          expect(await says(f, 'Assign a pitcher')).equals(false)
        },
        [{ id: 'Assign SS' }]
      )
    },

    'waits-for-a-pitcher-once-the-mound-is-empty': async ctx => {
      const f = await openField(ctx, { size: PHONE, touch: true })
      await fieldReady(f)
      await fieldOnly(f, [])
      await f.page.waitForFunction(
        `document.body.innerText.includes('Assign a pitcher')`,
        { timeout: 30000 }
      )
      await checkpoint(
        f,
        'asks-for-a-pitcher',
        async () => {
          expect(await ballDisabled(f)).equals(true)
          expect(await present(f, labelled('Assign P'))).equals(true)
        },
        [{ id: 'Assign P' }]
      )
    }
  }
})
