import { expect } from 'chai'

import type { GameSponsors } from '../../../../src/common/sponsors/types'
import { eventually } from '../../../core/readback'
import { readInto, rows, type Sponsored } from './sponsorGame'

/**
 * What the sponsor logo scenarios (#220) share across their surfaces: the
 * reads of the game's placements and the logo's credits through the
 * stack's `sql` control route, appended to `logo-credits.log`, and the
 * 30-minute charge of a live game.
 */

/** The stack sweeps every minute; a settle is seen inside two. */
export const SETTLE_MS = 150_000
/** How long a live game publishes: through the charge and a second playback. */
export const LIVE_SECONDS = 600

/**
 * The placements and the logo's games as the stack's database has them,
 * appended to `logo-credits.log` under `step`.
 */
export async function readCredits(
  setup: Sponsored,
  step: string,
  gameIds: string[]
): Promise<void> {
  await readInto(
    setup,
    setup.ctx.artifact('logo-credits.log'),
    `${setup.ctx.scenarioId}: ${step}`,
    [
      {
        text: "select game_id, title, status, to_char(now() - start_at, 'HH24:MI:SS') as recorded from videos where game_id = any($1::text[]) and status = 'live' order by game_id, title",
        values: [gameIds]
      },
      {
        text: 'select game_id, league_id, logo_id, settled_at is not null as settled, charged from game_sponsor_logos where game_id = any($1::text[]) order by game_id, league_id',
        values: [gameIds]
      },
      {
        text: 'select id, name, allocation, used, active from sponsor_logos where league_id = $1 order by position',
        values: [setup.league]
      }
    ]
  )
}

/** The game's placement for the American League, or undefined. */
export async function placement(
  setup: Sponsored,
  gameId: string
): Promise<
  | { logo_id: string | null; settled_at: string | null; charged: boolean }
  | undefined
> {
  const [row] = await rows(
    setup,
    'select logo_id, settled_at, charged from game_sponsor_logos where game_id = $1 and league_id = $2',
    [gameId, setup.league]
  )
  return row as
    | { logo_id: string | null; settled_at: string | null; charged: boolean }
    | undefined
}

export async function usedOf(
  setup: Sponsored,
  logoId: string
): Promise<number> {
  const [row] = await rows(
    setup,
    'select used from sponsor_logos where id = $1',
    [logoId]
  )
  expect(row, 'the logo’s row').not.equals(undefined)
  return Number(row.used)
}

/** The game's sponsorship as its player reads it, once it has a logo. */
export async function sponsoredRead(
  setup: Sponsored,
  gameId: string
): Promise<GameSponsors> {
  let answer: GameSponsors | undefined
  await eventually(async () => {
    answer = await setup.player.gameSponsors(gameId)
    expect(answer.logo, 'the game has its logo').not.equals(null)
  }, 60_000)
  return answer!
}

/**
 * Moves the game's live recordings' start 31 minutes back, so the next
 * minute's settle finds it recorded for more than 30, and waits for the
 * charge.
 */
export async function chargeAfterThirty(
  setup: Sponsored,
  gameId: string,
  logoId: string
): Promise<void> {
  const { LOGO_SETTLE_MS } =
    await import('../../../../src/server/sponsors/logos')
  await readCredits(setup, 'live, before 30 minutes', [gameId])
  const held = await placement(setup, gameId)
  expect(held).deep.include({ logo_id: logoId, settled_at: null })
  expect(held?.charged).equals(false)
  expect(await usedOf(setup, logoId)).equals(0)
  const recordedFor = async (interval: string): Promise<void> => {
    await setup.control.sql(
      "update videos set start_at = now() - $1::interval where game_id = $2 and status = 'live'",
      [interval, gameId]
    )
  }
  // Recorded 28:30 and on for longer than a sweep's minute: every sweep in
  // that time saw it short of 30:00, the last at most 29:40 in.
  await recordedFor('28 minutes 30 seconds')
  await new Promise(resolve => setTimeout(resolve, LOGO_SETTLE_MS + 10_000))
  expect((await placement(setup, gameId))?.charged, 'charged').equals(false)
  expect(await usedOf(setup, logoId)).equals(0)
  await readCredits(setup, 'swept short of 30:00, not charged', [gameId])
  // Past 30:00: the next sweep charges it once.
  await recordedFor('30 minutes')
  await eventually(async () => {
    expect((await placement(setup, gameId))?.charged, 'charged').equals(true)
  }, SETTLE_MS)
  expect(await usedOf(setup, logoId)).equals(1)
  await readCredits(setup, 'swept past 30:00, charged once', [gameId])
}
