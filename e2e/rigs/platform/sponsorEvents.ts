import { appendFileSync, writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { makeId } from '../../../src/common/ids'
import { eventually } from '../../core/readback'
import type { HarnessContext } from '../../core/spec'
import { toolPath } from '../../core/tools'
import { makeRunTool, type RunTool } from '../../core/video'
import type { SponsorSetup } from './sponsorGame'
import { still } from './sponsorMedia'

/**
 * What the sponsor-event scenarios share (#220): the American League's
 * sponsored row on the Yankees Schedule, and the stored sponsor events they
 * check, read from the stack's `analytics.events` through its control route.
 */

export const ROW = {
  title: 'Bayside Bakery',
  message: 'Fresh bread after every game.',
  url: 'https://example.test/bread'
}

const HOUR = 3_600_000

/**
 * The AL admin's row two hours after Dodgers @ Yankees, and twenty more
 * Yankees games a day apart after that, so the Schedule is long enough to
 * scroll the row out of sight. The row is after the next game, where a
 * signed-in Schedule opens, so it is in the first page the Schedule reads.
 * Its pictures are the stack's generated stills. Answers the row's id.
 */
export async function placeRow(
  ctx: HarnessContext,
  setup: SponsorSetup
): Promise<string> {
  const { world, control } = setup
  // The stills first: until the stack makes them the scenario is blocked.
  const logo = await still(ctx, {
    width: 128,
    height: 128,
    source: 'color=c=orange',
    name: 'row-logo.png'
  })
  const background = await still(ctx, {
    width: 1920,
    height: 224,
    source: 'testsrc2',
    name: 'row-background.png'
  })
  const { rows } = await control.sql(
    'select start_at from games where id = $1',
    [world.ids.dodgersAtYankees]
  )
  const homeAt = new Date(String(rows[0].start_at)).getTime()
  for (let i = 1; i <= 20; i++) {
    await control.sql(
      `insert into games (id, division_id, home_team_id, away_team_id, start_at, venue, status)
       values ($1, $2, $3, $4, $5, 'Sponsor Field', 'scheduled')`,
      [
        makeId('game'),
        world.ids.division,
        world.ids.yankees,
        world.ids.redSox,
        new Date(homeAt + i * 24 * HOUR).toISOString()
      ]
    )
  }
  const league = world.ids.americanLeague
  const upload = async (
    purpose: 'rowLogo' | 'rowBackground',
    bytes: Uint8Array
  ): Promise<string> =>
    (await setup.admin.uploadSponsorMedia(league, purpose, 'image/png', bytes))
      .mediaId
  const state = await setup.admin.addSponsorRow(league, {
    logoMediaId: await upload('rowLogo', logo),
    backgroundMediaId: await upload('rowBackground', background),
    ...ROW,
    textColor: 'white',
    startsAt: new Date(homeAt + 2 * HOUR).toISOString()
  })
  const placed = state.placements.find(one => one.title === ROW.title)
  expect(placed, 'the placed row').not.equals(undefined)
  return placed!.id
}

/**
 * Keeps `picture` as `name` and checks that the row's title can be read off
 * it: the proof of a stay too short to read an iPhone's tree in, which can
 * take the five seconds of a view.
 */
export function rowPictured(
  ctx: Pick<HarnessContext, 'artifact'>,
  picture: Uint8Array,
  name: string,
  run: RunTool = makeRunTool()
): void {
  const file = ctx.artifact(name)
  writeFileSync(file, picture)
  const read = run(toolPath('tesseract'), [file, 'stdout', '--psm', '11'])
  if (read.status !== 0)
    throw new Error(`tesseract could not read the screen: ${read.stderr}`)
  if (!read.stdout.includes(ROW.title))
    throw new Error(`no ${ROW.title} in ${name}`)
}

export interface StoredEvent {
  event_name: string
  user_id: string | null
  properties: Record<string, unknown>
}

const EVENTS_SQL = `select event_name, user_id, properties from analytics.events
  where event_name like 'sponsor_%' and (properties->>'gm' = $1 or properties->>'er' = $2)
  order by occurred_at`

/** Waits until a read finds exactly `count` views of the game's reels stored. */
export async function reelViewsStored(
  setup: SponsorSetup,
  count: number,
  timeoutMs = 60_000
): Promise<void> {
  await eventually(async () => {
    const { rows } = await setup.control.sql(
      `select event_id from analytics.events
        where event_name = 'sponsor_reel_viewed' and properties->>'gm' = $1`,
      [setup.gameId]
    )
    expect(rows, 'reel views stored').length(count)
  }, timeoutMs)
}

/** Waits until at least `count` taps of the row `row` are stored. */
export async function rowTapsStored(
  setup: { control: Pick<SponsorSetup['control'], 'sql'> },
  row: string,
  count: number,
  timeoutMs = 30_000
): Promise<void> {
  await eventually(async () => {
    const { rows } = await setup.control.sql(
      `select event_id from analytics.events
        where event_name = 'sponsor_row_tapped' and properties->>'er' = $1`,
      [row]
    )
    expect(rows.length, 'row taps stored').at.least(count)
  }, timeoutMs)
}

/**
 * Waits for the sponsor events to be stored — two reel views by the
 * player, three row views (two the player's, one a signed-out device's) and
 * two taps (the player's and the device's) — checks them, and appends them
 * to the run's `analytics-events.log`.
 */
export async function expectStored(
  ctx: HarnessContext,
  setup: SponsorSetup,
  ids: { player: string; row: string; reel: { id: string; reelId: string } }
): Promise<StoredEvent[]> {
  let rows: StoredEvent[] = []
  const named = (name: string): StoredEvent[] =>
    rows.filter(row => row.event_name === name)
  await eventually(async () => {
    rows = (await setup.control.sql(EVENTS_SQL, [setup.gameId, ids.row]))
      .rows as unknown as StoredEvent[]
    expect(named('sponsor_reel_viewed'), 'two reel views').length(2)
    expect(named('sponsor_row_viewed'), 'three row views').length(3)
    expect(named('sponsor_row_tapped'), 'two taps').length(2)
  }, 120_000)
  for (const view of named('sponsor_reel_viewed')) {
    expect(view.user_id).equals(ids.player)
    expect(view.properties).to.include({
      rp: ids.reel.id,
      rr: ids.reel.reelId,
      gm: setup.gameId,
      lg: setup.league,
      lv: false
    })
    expect(view.properties.at).a('number')
    expect(view.properties).not.to.have.property('dv')
  }
  // Who, not when: the surfaces order the signed-out part differently.
  const who = (list: Array<string | null>): string[] =>
    list.map(user => user ?? 'signed out').sort((a, b) => a.localeCompare(b))
  const rowViews = named('sponsor_row_viewed')
  expect(who(rowViews.map(view => view.user_id))).deep.equals(
    who([ids.player, ids.player, null])
  )
  const taps = named('sponsor_row_tapped')
  expect(who(taps.map(tap => tap.user_id))).deep.equals(who([ids.player, null]))
  for (const event of [...rowViews, ...taps]) {
    expect(event.properties).to.include({ er: ids.row, lg: setup.league })
    if (event.user_id == null) expect(event.properties.dv).a('string')
    else expect(event.properties).not.to.have.property('dv')
  }
  appendFileSync(
    ctx.artifact('analytics-events.log'),
    `## ${ctx.scenarioId} (${new Date().toISOString()})\n${rows
      .map(
        row =>
          `${row.event_name} ${row.user_id ?? '-'} ${JSON.stringify(row.properties)}`
      )
      .join('\n')}\n`
  )
  return rows
}
