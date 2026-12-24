import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  editRosterLabel,
  type EditRosterRow
} from '../../../src/app/scoring/scoringRosterEdit'
import { OfflinePhone } from './offlineScreens'
import { BATTER, heldStill, PLAYER_CARD, tapForOtherTeam } from './rosterSwitch'

type Side = 'Away' | 'Home'

const at = (text: string, y: number): object => ({
  text,
  bounds: { x: 16, y, width: 180, height: 40 }
})

/** Set Team Rosters on a phone that takes no notice of the taps in `lost`. */
function sheet(options: {
  side: Side
  lost?: Side[]
  cards: Record<Side, readonly string[]>
  /** Hierarchy reads that fail, by their number from 0. */
  failing?: (read: number) => boolean
}): OfflinePhone {
  let side = options.side
  let reads = 0
  const m = {
    hierarchy: async () => {
      if (options.failing?.(reads++) === true) throw new Error('no hierarchy')
      return {
        bounds: { x: 0, y: 0, width: 393, height: 852 },
        children: [
          at('Away Team', 60),
          at('Home Team', 110),
          ...options.cards[side].map((card, i) => at(card, 200 + 50 * i))
        ]
      }
    },
    tapOnPoint: async (tap: unknown) => {
      const y = Number(
        /(\d+)\D*$/.exec(
          String((tap as { point?: string }).point ?? (tap as { y?: number }).y)
        )?.[1]
      )
      const to: Side = y < 105 ? 'Away' : 'Home'
      if (options.lost?.includes(to) !== true) side = to
    }
  }
  return new OfflinePhone({} as any, m, 'app', 'ios', {} as any)
}

describe('the roster switch rig', function () {
  this.timeout(10000)
  // The app's own labels: the other team's cards, though off, say "edit
  // settings" too.
  const card = (name: string, jersey: string): string =>
    editRosterLabel({
      name,
      jersey,
      bats: 'right',
      throws: 'right',
      positions: ['SS'],
      userId: 'usr_1'
    } as unknown as EditRosterRow)
  const roster = {
    Away: [card('Ozzie S', '11'), card('Lou B', '')],
    Home: [card('Buster Posey', '1'), card('Will Clark', '2')]
  }
  const orders = {
    Away: ['Reorder Ozzie Smith', 'Reorder Lou Brock'],
    Home: ['Reorder Barry Bonds']
  }

  it('names the player on a card, whatever his number', function () {
    expect(PLAYER_CARD.exec(roster.Away[0])?.[1]).equals('Ozzie S')
    expect(PLAYER_CARD.exec(roster.Away[1])?.[1]).equals('Lou B')
    expect(PLAYER_CARD.test('Share Team Lineup')).equals(false)
  })

  for (const [tab, cards, shape] of [
    ['Roster', roster, PLAYER_CARD],
    ['Lineup', orders, BATTER]
  ] as const) {
    it(`sees the other team come on ${tab}, either way`, async function () {
      const phone = sheet({ side: 'Home', cards })
      for (const side of [/^Away Team$/, /^Home Team$/])
        expect(
          await tapForOtherTeam(phone, side, shape, 300),
          String(side)
        ).equals(true)
    })

    it(`fails a lost tap on ${tab}, either way`, async function () {
      for (const [side, lost] of [
        ['Home', 'Away'],
        ['Away', 'Home']
      ] as const) {
        const phone = sheet({ side, lost: [lost], cards })
        expect(
          await tapForOtherTeam(
            phone,
            new RegExp(`^${lost} Team$`),
            shape,
            300
          ),
          lost
        ).equals(false)
      }
    })

    it(`fails a ${tab} that keeps a player, or shows none`, async function () {
      for (const Home of [[...cards.Home, cards.Away[0]], []]) {
        const phone = sheet({ side: 'Away', cards: { Away: cards.Away, Home } })
        expect(await tapForOtherTeam(phone, /^Home Team$/, shape, 300)).equals(
          false
        )
      }
    })
  }

  it('reads again after a read that fails, and fails when all do', async function () {
    const flaky = sheet({
      side: 'Home',
      cards: roster,
      failing: read => read % 2 === 0
    })
    expect(
      await tapForOtherTeam(flaky, /^Away Team$/, PLAYER_CARD, 2000)
    ).equals(true)
    await heldStill(flaky, PLAYER_CARD, 2000, 5).then(
      () => expect.fail('every second read fails: never two alike in a row'),
      (error: unknown) => {
        expect(String(error)).includes('never held still')
      }
    )
    const once = sheet({ side: 'Home', cards: roster, failing: n => n === 1 })
    await heldStill(once, PLAYER_CARD, 2000, 5)
    const dead = sheet({ side: 'Home', cards: roster, failing: () => true })
    expect(await tapForOtherTeam(dead, /^Away Team$/, PLAYER_CARD, 300)).equals(
      false
    )
  })

  it('waits for a node to rest, and fails one that is absent or never does', async function () {
    const phoneAt = (ys: () => number | undefined): OfflinePhone => {
      const m = {
        hierarchy: async () => {
          const y = ys()
          return {
            bounds: { x: 0, y: 0, width: 393, height: 852 },
            children: y == null ? [] : [at('Save Rosters', y)]
          }
        }
      }
      return new OfflinePhone({} as any, m, 'app', 'ios', {} as any)
    }
    const failure = async (phone: OfflinePhone): Promise<string> =>
      await heldStill(phone, /^Save Rosters$/, 200, 5).then(
        () => 'rested',
        (error: unknown) => String(error)
      )
    let y = 300
    expect(await failure(phoneAt(() => Math.min(320, (y += 5))))).equals(
      'rested'
    )
    expect(await failure(phoneAt(() => undefined))).includes('never held still')
    let on = 0
    expect(await failure(phoneAt(() => 300 + (on++ % 2)))).includes(
      'never held still'
    )
  })
})
