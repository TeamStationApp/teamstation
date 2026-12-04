import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  statsPhone,
  type StatsPhoneLayout
} from '../../../rigs/people/statsPhone'
import { heldLeft, underHead } from '../../../rigs/people/statsPhoneLogic'

const LAYOUT: StatsPhoneLayout = {
  clear: () => ({ top: 80, bottom: 40 }),
  scrollX: () => 0.1
}

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * The replay's line score on an iPhone, in the app and in Safari, as the
 * `stats-tables` world's reader opens the nine-inning game still in
 * progress: it opens at its end, on R, H and E, its team names level with
 * their figures and held at the left while the innings scroll; the deck
 * under the field ends its batting with Totals and, in the app, a key
 * explaining #P and S that scrolls clear of the playback controls; a name
 * in the deck opens the player, and the app's Exit leaves the replay. The
 * replay draws its field in 3D, so the phone needs a GPU, never a simulator.
 */
export default defineHarness({
  id: 'people/stats/replay-line-score',
  title:
    'The replay’s line score opens at its end with its team names held, and its deck totals the batting',
  kind: 'e2e',
  covers: [
    'src/app/replay/GameReplayScreen.tsx',
    'src/app/replay/ReplayBoxScore.tsx',
    'src/app/components/FrozenNameTable.tsx',
    'src/app/App.tsx'
  ],
  stack: 'isolated',
  fixtures: ['stats-tables'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [
        { role: 'phone', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    },
    'web-safari-ios': {
      devices: [
        { role: 'phone', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: ['api-500', 'api-hang', 'api-garbage', 'wrong-data', 'app-crash'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'replay-line-score': async ctx => {
      const world = await ctx.fixture('stats-tables')
      const phone = await statsPhone(ctx, 'reader', LAYOUT)
      const { m, native, screen } = phone
      const { width, height } = screen
      const replay = `/games/${world.ids.nineInnings}/replay`
      await phone.open(replay, 'R')
      // The field draws after the deck, and moves the line score as it does.
      await sleep(8000)
      // It opens on the inning being played and R, H and E.
      const atEnd = (await phone.find('E')) != null
      // The deck moves as the play card under the field changes, so the
      // line score's row is found again before every swipe.
      for (let i = 0; i < 6 && (await phone.find('E')) == null; i++) {
        const head = await phone.find('Harbor Hawks')
        expect(head?.bounds, 'line score on screen').not.equals(undefined)
        const y = head!.bounds!.y + head!.bounds!.height / 2
        await phone.swipeRowUntil(y, 'E', { tries: 1 })
      }
      const headRow = await phone.find('E')
      const firstName = await phone.find('Harbor Hawks')
      await ctx.checkpoint('replay-line-score', {
        expect: [{ text: 'E' }, { text: 'Harbor Hawks' }],
        readBack: async () => {
          expect(atEnd, 'the line score opens at its end').equals(true)
          // Under the head row, not a row high beside it.
          expect(
            underHead(firstName, headRow),
            'team names level with their figures'
          ).equals(true)
          expect(headRow, 'R/H/E scrolled into view').not.equals(undefined)
          expect(
            heldLeft(firstName, screen),
            'team names stay at the left'
          ).equals(true)
        }
      })

      // Down the deck to the batting's Totals, and back.
      const deckBottom = height - (native ? 70 : 150)
      const deckSwipe = async (up: boolean): Promise<void> => {
        await m.swipe({
          startX: Math.round(width * 0.5),
          startY: up ? deckBottom : deckBottom - 130,
          endX: Math.round(width * 0.5),
          endY: up ? deckBottom - 130 : deckBottom,
          duration: 400
        })
        await sleep(700)
      }
      let steps = 0
      while (steps < 10 && (await phone.find('Totals')) == null) {
        await deckSwipe(true)
        steps++
      }
      await ctx.checkpoint('replay-batting-totals', {
        expect: [{ text: 'Totals' }]
      })
      if (native) {
        for (
          let i = 0;
          i < 20 && (await phone.find('Number of pitches')) == null;
          i++
        ) {
          await deckSwipe(true)
          steps++
        }
        const explained = {
          pitches: (await phone.find('Number of pitches')) != null,
          strikes: (await phone.find('Strikes')) != null
        }
        // Clear the floating playback controls, not merely the screen edge.
        await deckSwipe(true)
        await deckSwipe(true)
        steps += 2
        const key = await phone.find('Number of pitches')
        await ctx.checkpoint('replay-counts-key', {
          expect: [{ text: 'Number of pitches' }],
          readBack: async () => {
            expect(explained.pitches, 'bottom key explains #P').equals(true)
            expect(explained.strikes, 'bottom key explains S').equals(true)
            expect(
              key?.bounds != null &&
                key.bounds.y + key.bounds.height < height - 120,
              'bottom key scrolls above the playback controls'
            ).equals(true)
          }
        })
      }
      for (; steps > 0; steps--) await deckSwipe(false)
      // A name in the deck opens the player.
      await phone.reach('Open Juan Soto')
      await m.tapOn({ text: 'Open Juan Soto' })
      await ctx.checkpoint('replay-name-opens-player', {
        expect: [{ text: '.*Filter.*', timeout: 10000 }]
      })
      if (native) {
        await phone.open(replay, 'Exit')
        await m.tapOn({ text: 'Exit' })
        await m.assertNotVisible({ text: 'Exit', timeout: 10000 })
        await ctx.checkpoint('replay-exited', {
          expect: [{ text: 'Exit', absent: true }]
        })
      }
    }
  }
})
