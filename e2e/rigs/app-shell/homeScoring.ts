import { expect } from 'chai'

import {
  GAME_SOCKET_PROTOCOL,
  PROTOCOL_HEADER
} from '../../../src/common/gameSocket'
import { SCORING_FEATURES } from '../../../src/common/scoring/actions'
import { SCORING_FEATURE_HEADER } from '../../../src/common/scoring/teamRecord'
import type { FixtureManifest } from '../../core/fixtures'
import { readJson } from '../../core/readback'
import type { HarnessContext } from '../../core/spec'
import { nextAtBat, type StoredPlay } from './homeLogic'

/** The `home-live-game` world's game, scored through the API under an open Home. */

/** The world's game and its scorer, signed in to the API. */
export interface Scoring {
  origin: string
  api: string
  token: string
  gameId: string
}

export async function scoringOf(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<Scoring> {
  const { signInTestAccount } =
    await import('../../../src/test/passwordFixtures')
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  const api = `${origin}/api/v1`
  const token = await signInTestAccount(api, world.accounts.scorer)
  return { origin, api, token, gameId: world.ids.game }
}

/** The game's stored plays, as the scorer reads them. */
export async function playsOf(
  scoring: Scoring
): Promise<ReturnType<typeof nextAtBat>> {
  const { plays } = (await readJson(
    scoring.origin,
    `/api/v1/games/${scoring.gameId}/events`,
    { headers: { authorization: `Bearer ${scoring.token}` } }
  )) as { plays: StoredPlay[] }
  return nextAtBat(plays)
}

/** A live post of `plays` (and the at-bat in progress), as a scorer sends it. */
export async function postLive(
  scoring: Scoring,
  body: { plays: unknown[]; currentPlay?: unknown }
): Promise<void> {
  const response = await fetch(
    `${scoring.api}/games/${scoring.gameId}/events`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${scoring.token}`,
        'content-type': 'application/json',
        [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL),
        [SCORING_FEATURE_HEADER]: SCORING_FEATURES
      },
      body: JSON.stringify({
        mode: 'live',
        source: { system: 'manual' },
        ...body
      })
    }
  )
  const text = await response.text()
  if (response.status !== 200)
    expect.fail(`a post answered ${response.status} ${text}`)
}
