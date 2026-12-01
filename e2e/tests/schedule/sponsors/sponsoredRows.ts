import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'

import { TeamStationClient } from '../../../../src/common/api'
import type { FixtureManifest } from '../../../../src/server/dev/fixtures/accounts'
import type { HarnessContext } from '../../../core/spec'
import { apiToken } from '../../../rigs/media/recordingSeek'
import { stackApi, stackControl } from '../../../rigs/media/stackSpace'
import { picture } from './sponsorMedia'

/**
 * The `sponsors` world's two sponsored rows, for the `schedule/sponsors/*`
 * row specs on the web and on the iPhone: the American League's "Bayside
 * Bakery" and the National League's "Pacific Diner", each placed by its
 * league's admin through the API between Yankees @ Red Sox and Dodgers @
 * Yankees.
 */

export const HOUR = 3_600_000

export const AL_ROW = {
  title: 'Bayside Bakery',
  message: 'Fresh bread after every game.',
  url: 'https://example.test/bread'
}
export const NL_ROW = {
  title: 'Pacific Diner',
  message: 'Breakfast all day for every team.',
  url: 'https://example.test/diner'
}

/** The rows' titles, as a checkpoint finds them on the page. */
export const AL_TITLE = AL_ROW.title
export const NL_TITLE = NL_ROW.title

export interface Rows {
  world: FixtureManifest
  /** A statement on the stack's own database, through its `sql` route. */
  sql: (text: string, values?: unknown[]) => Promise<unknown>
  /** When Yankees @ Red Sox starts, as the world seeded it. */
  firstGame: Date
}

/** One league's row, placed by its admin through the API at `startsAt`. */
async function placeRow(
  ctx: HarnessContext,
  world: FixtureManifest,
  role: 'alAdmin' | 'nlAdmin',
  row: typeof AL_ROW,
  textColor: 'dark' | 'white',
  startsAt: Date,
  color: string
): Promise<void> {
  const league =
    role === 'alAdmin' ? world.ids.americanLeague : world.ids.nationalLeague
  const api = new TeamStationClient({
    baseUrl: stackApi(ctx),
    token: await apiToken(stackApi(ctx), world.accounts[role])
  })
  const upload = async (
    purpose: 'rowLogo' | 'rowBackground',
    width: number,
    height: number,
    tint: string
  ): Promise<string> =>
    (
      await api.uploadSponsorMedia(
        league,
        purpose,
        'image/png',
        new Uint8Array(
          readFileSync(
            picture(
              join(ctx.runDir, `${role}-${purpose}.png`),
              width,
              height,
              tint
            )
          )
        )
      )
    ).mediaId
  await api.addSponsorRow(league, {
    logoMediaId: await upload('rowLogo', 128, 128, color),
    backgroundMediaId: await upload('rowBackground', 1920, 224, 'pattern'),
    ...row,
    textColor,
    startsAt: startsAt.toISOString()
  })
}

/**
 * The `sponsors` world with the AL row 6 hours after Yankees @ Red Sox and
 * the NL row 12 hours after it, both before Dodgers @ Yankees a day later.
 */
export async function sponsoredWorld(ctx: HarnessContext): Promise<Rows> {
  const world = await ctx.fixture('sponsors')
  const control = stackControl(ctx)
  const sql = async (text: string, values: unknown[] = []): Promise<unknown> =>
    await control.sql(text, values)
  const {
    rows: [first]
  } = await control.sql('select start_at from games where id = $1', [
    world.ids.yankeesAtRedSox
  ])
  expect(first, 'Yankees @ Red Sox in the world').not.equals(undefined)
  const firstGame = new Date(String(first.start_at))
  await placeRow(
    ctx,
    world,
    'alAdmin',
    AL_ROW,
    'white',
    new Date(firstGame.getTime() + 6 * HOUR),
    'orange'
  )
  await placeRow(
    ctx,
    world,
    'nlAdmin',
    NL_ROW,
    'white',
    new Date(firstGame.getTime() + 12 * HOUR),
    'teal'
  )
  return { world, sql, firstGame }
}
