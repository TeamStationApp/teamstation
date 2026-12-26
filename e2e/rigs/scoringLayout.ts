import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import {
  GAME_SOCKET_PROTOCOL,
  PROTOCOL_HEADER
} from '../../src/common/gameSocket'
import { makeId } from '../../src/common/ids'
import { asStoredDefaultLineup } from '../../src/common/scoring/lineupHistory'
import { signInTestAccount } from '../../src/test/passwordFixtures'
import type { FixtureManifest } from '../core/fixtures'
import { eventually, readJson } from '../core/readback'
import type { E2eContext, WebSession } from '../core/spec'
import { stackSql } from './coach/coachApp'
import { withReader } from './readerSession'
import type { LineupWorld } from './scoringBrowser'

/**
 * What the scoring layout's scenarios share: a second scorer on the same
 * game, the fixture games they edit on the stack's own database
 * (`stackSql`), and the independent read that a swap landed.
 */

/** The game (`''`) or its events (`'/events'`) as the coach reads them, through the API. */
async function gameReader(
  ctx: E2eContext,
  world: FixtureManifest
): Promise<(suffix: '' | '/events') => Promise<string>> {
  const api = ctx.stack.origin + '/api/v1'
  const token = await signInTestAccount(api, world.accounts.coach)
  return async suffix => {
    // The protocol this checkout's app names: a read of the game's plays
    // without it is refused as an older app's.
    const res = await fetch(`${api}/games/${world.ids.game}${suffix}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL)
      }
    })
    expect(res.ok).equals(true)
    return JSON.stringify(await res.json())
  }
}

/** The game's events as the coach reads them, through the API. */
async function eventsReader(
  ctx: E2eContext,
  world: FixtureManifest
): Promise<() => Promise<string>> {
  const read = await gameReader(ctx, world)
  return async () => await read('/events')
}

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** What a reset confirms losing, as `GET /games/:gameId/events` answers it. */
function confirmedOf(events: string): string {
  const { playsDigest, generation } = JSON.parse(events) as {
    playsDigest?: unknown
    generation?: unknown
  }
  return `generation ${String(generation)}, plays digest ${String(playsDigest)}`
}

/** Waits until `read` shows a Ball that was not in `before`. */
async function confirmedBall(
  read: () => Promise<string>,
  before: string
): Promise<void> {
  for (let n = 0; n < 80; n++) {
    const after = await read()
    if (after !== before && after.includes('"code":"B"')) return
    await sleep(250)
  }
  throw new Error('Peer pitch was not confirmed by the server')
}

/** Score on a second client, then wait until an independent API read confirms it. */
export async function remotePitch(
  ctx: E2eContext,
  world: FixtureManifest
): Promise<{
  pitch: () => Promise<void>
  swap: () => Promise<void>
  /** The peer's screen and page text, kept with a failed run. */
  evidence: (name: string) => Promise<void>
  close: WebSession['close']
}> {
  const peer = withReader(await ctx.browser({ width: 390, height: 844 }))
  try {
    const peerToken = await signInTestAccount(
      ctx.stack.origin + '/api/v1',
      world.accounts.peer
    )
    // Signed in as the web keeps a session, through maestro-d, on the
    // stack's own page.
    await peer.m.openLink({ link: ctx.stack.origin })
    await peer.m.setCookies({
      cookies: [
        {
          name: 'ts_session',
          value: encodeURIComponent(peerToken),
          domain: new URL(ctx.stack.origin).hostname,
          path: '/'
        }
      ]
    })
    await peer.m.openLink({
      link: `${ctx.stack.origin}/games/${world.ids.game}/score`
    })
    const server = await gameReader(ctx, world)
    const read = async (): Promise<string> => await server('/events')
    const sides = async (): Promise<string> => {
      const game = JSON.parse(await server('')) as { homeTeamId?: unknown }
      return String(game.homeTeamId)
    }
    /**
     * The game's plays once the server has held them still for two seconds,
     * read after the last change: a reset confirms the plays and generation
     * of the peer's last answer from the server, so a write that lands after
     * it (the screen under test answering the peer's Ball, or opening again
     * after the last swap) gets the reset refused as "This game's plays
     * changed" (resetSwap.ts PLAYS_CHANGED). The quiet lets such a write
     * land and reach the peer before it confirms.
     */
    const settled = async (): Promise<string> => {
      const end = Date.now() + 30000
      let last = await read()
      let since = Date.now()
      while (Date.now() - since < 2000) {
        if (Date.now() > end)
          throw new Error(
            "The game's plays on the server kept changing for 30 s before the peer's swap"
          )
        await sleep(250)
        const now = await read()
        if (now !== last) {
          last = now
          since = Date.now()
        }
      }
      return last
    }
    // The pitch count the peer's own screen reads out ("… · Pitches N").
    const pitchesShown = async (): Promise<number> => {
      await peer.page.waitForFunction(
        () => /Pitches \d+/.test(document.body.innerText),
        { timeout: 60000 }
      )
      return await peer.page.evaluate(() =>
        Number(/Pitches (\d+)/.exec(document.body.innerText)![1])
      )
    }
    return {
      close: peer.close,
      evidence: async name => {
        writeFileSync(ctx.artifact(name + '.png'), await peer.m.screenshot())
        writeFileSync(
          ctx.artifact(name + '.txt'),
          await peer.page.evaluate(() => document.body.innerText)
        )
      },
      swap: async () => {
        // The peer's own screen reopens after each swap: wait until it can
        // score again, and until its confirmation sheet has gone, so a tap
        // never lands on a screen that is still being replaced.
        await peer.page.waitForSelector('[aria-label="Ball"]', {
          visible: true,
          timeout: 60000
        })
        const before = await settled()
        const home = await sides()
        await peer.m.tapOn({ css: '[aria-label="Open scoring menu"]' })
        await peer.m.tapOn({ text: 'Swap Home and Away' })
        await peer.m.tapOn({ text: 'Reset and Swap' })
        await peer.page.waitForFunction(
          () => !document.body.innerText.includes('Reset and Swap'),
          { timeout: 15000 }
        )
        // The peer resets its own screen at once, refused or not ("Pitches
        // 0" below holds either way): the swap landed only once the server's
        // sides changed. A refusal is reported as itself, with the plays
        // the server held when the peer tapped and holds now, not 20 s later
        // as a team id the sides never took.
        for (let n = 0; n < 80 && (await sides()) === home; n++) {
          const refused = await peer.page.evaluate(() => {
            const notice = /Not sent: [^\n]*/.exec(document.body.innerText)
            return notice == null ? '' : notice[0]
          })
          if (refused !== '')
            throw new Error(
              `The peer's Reset and Swap was refused ("${refused}"): the server held ${confirmedOf(before)} when it tapped, and holds ${confirmedOf(await read())}`
            )
          await sleep(250)
        }
        // A reset empties the peer's own count: the next pitch counts from
        // there, not from the screen the reset replaced.
        await peer.page.waitForFunction(
          () => /Pitches 0\b/.test(document.body.innerText),
          { timeout: 15000 }
        )
      },
      pitch: async () => {
        const before = await read()
        const counted = await pitchesShown()
        await peer.m.tapOn({ css: '[aria-label="Ball"]', timeout: 60000 })
        await confirmedBall(read, before)
        // The peer's own screen counts its Ball too, so a swap it confirms
        // next confirms the plays the server holds, not the screen it had
        // before the last reset reopened it.
        await peer.page
          .waitForFunction(
            (old: number) => {
              const at = /Pitches (\d+)/.exec(document.body.innerText)
              return at != null && Number(at[1]) > old
            },
            { timeout: 20000 },
            counted
          )
          .catch(() => {
            throw new Error(
              `The server holds the peer's Ball, but the peer's own screen still counts ${counted} pitches`
            )
          })
      }
    }
  } catch (error) {
    await peer.close()
    throw error
  }
}

/**
 * The same second scorer through the API alone, for a run that has no
 * browser of its own (an app surface declares none): the peer's session
 * scores a Ball as the web's own session does (`ScoringStack.score`), and an
 * independent API read confirms it, as `remotePitch`'s does. The screen
 * under test sees the same remote play, by the same author.
 */
export async function apiPeer(
  ctx: E2eContext,
  world: FixtureManifest
): Promise<{ pitch: () => Promise<void>; close: () => Promise<void> }> {
  const { ScoringStack } = await import('./scoringBrowser')
  const stack = new ScoringStack(ctx, signInTestAccount)
  // `score` scores as the world's scorekeeper: here, that is the peer.
  const peer = {
    gameId: world.ids.game,
    users: { scorekeeper: world.accounts.peer }
  } as unknown as LineupWorld
  const read = await eventsReader(ctx, world)
  return {
    close: async () => undefined,
    pitch: async () => {
      const before = await read()
      await stack.score(peer, [{ type: 'pitch', call: 'B' }])
      await confirmedBall(read, before)
    }
  }
}

/** One statement on the stack's own database, its rows read back. */
async function sql(
  ctx: E2eContext,
  text: string,
  values: unknown[] = []
): Promise<{ rows: Array<Record<string, any>>; rowCount: number }> {
  return await stackSql(ctx, text, values)
}

/** Each case edits the default of its own fresh, unplayed fixture game. */
export async function catcherFixture(
  ctx: E2eContext,
  world: FixtureManifest,
  kind: 'long' | 'unnumbered' | 'empty'
): Promise<void> {
  const team = await sql(
    ctx,
    'select default_lineup from teams where id = $1',
    [world.ids.homeTeam]
  )
  if (team.rows.length !== 1) throw new Error('The home team is not stored')
  const saved = asStoredDefaultLineup(team.rows[0].default_lineup)
  const lineup = saved.lineup!
  const catcher = lineup.defense.C!
  const personOf = async (): Promise<string> => {
    const person = await sql(
      ctx,
      'select user_id from gumbo_ids where gumbo_id = $1',
      [catcher.gumboId]
    )
    if (person.rows.length !== 1)
      throw new Error(`No person has gumbo id ${catcher.gumboId}`)
    return String(person.rows[0].user_id)
  }
  if (kind === 'empty') lineup.defense.C = null
  else if (kind === 'unnumbered') {
    const cleared = await sql(
      ctx,
      'update memberships set jersey = null where team_id = $1 and user_id = $2',
      [world.ids.homeTeam, await personOf()]
    )
    if (cleared.rowCount === 0) throw new Error('The catcher has no membership')
    catcher.jersey = ''
    const batter = lineup.batters.find(p => p.gumboId === catcher.gumboId)
    if (batter != null) batter.jersey = ''
  } else {
    const first = 'Alexandriaverylongcatchername'
    await sql(
      ctx,
      'update users set first_name = $2, last_name = $3, display_name = $4 where id = $1',
      [await personOf(), first, 'Catcherson', first + ' Catcherson']
    )
  }
  await sql(ctx, 'update teams set default_lineup = $2::jsonb where id = $1', [
    world.ids.homeTeam,
    JSON.stringify(saved)
  ])
}

/** Match the base and head reset fixtures: either scorer may score for both sides. */
export async function scoringSwapFixture(
  ctx: E2eContext
): Promise<FixtureManifest> {
  const world = await ctx.fixture('coach-game')
  // As the world's own `joinTeam` makes a team's scorekeeper.
  for (const account of [world.accounts.peer, world.accounts.scorekeeper]) {
    await sql(
      ctx,
      "insert into memberships (id, user_id, team_id, role) values ($1, $2, $3, 'member')",
      [makeId('membership'), account.userId, world.ids.awayTeam]
    )
    await sql(
      ctx,
      "insert into scope_roles (id, user_id, scope_type, scope_id, role) values ($1, $2, 'team', $3, 'scorekeeper')",
      [makeId('scopeRole'), account.userId, world.ids.awayTeam]
    )
  }
  return world
}

export const RESET_AND_SWAP_REPORT =
  'Home and away were swapped and the game was reset.'

/** Verify both sides and the emptied score from an independent reader. */
export async function expectSwapped(
  ctx: E2eContext,
  world: FixtureManifest,
  observer?: string
): Promise<void> {
  const token =
    observer ??
    (await signInTestAccount(
      ctx.stack.origin + '/api/v1',
      world.accounts.coach
    ))
  const get = async (suffix: string): Promise<unknown> =>
    await readJson(
      ctx.stack.origin,
      '/api/v1/games/' + world.ids.game + suffix,
      { headers: { authorization: 'Bearer ' + token } }
    )
  await eventually(async () => {
    const game = (await get('')) as { homeTeamId: string; awayTeamId: string }
    expect(game.homeTeamId).equals(world.ids.awayTeam)
    expect(game.awayTeamId).equals(world.ids.homeTeam)
    expect(JSON.stringify(await get('/events'))).not.match(/"call":\{"code":/)
  }, 20000)
}
