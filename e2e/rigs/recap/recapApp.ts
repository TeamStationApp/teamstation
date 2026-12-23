import { expect } from 'chai'

import type { FixtureManifest } from '../../core/fixtures'
import type { HarnessContext } from '../../core/spec'
import { scoringSession } from '../../tests/playback/scoreboard-server/boardSockets'
import { sql, tokenOf } from '../eventWeb'
import { stackControl } from '../media/stackSpace'
import type { PlaysApp } from '../plays/playsApp'

/**
 * What the Recap scenarios share: the `recap-game` world's games, the
 * stand-in model that writes their recaps, and the pills and sections read on
 * every frame.
 */

/** The world's game ids, by name, failing for a world without them. */
export function recapGames(world: FixtureManifest): {
  final: string
  live: string
  filming: string
  scoreOnly: string
  older: string
} {
  const { final, live, filming, scoreOnly, older } = world.ids
  const games = { final, live, filming, scoreOnly, older }
  for (const [name, id] of Object.entries(games))
    expect(id, `the world's ${name} game`).to.be.a('string')
  return games
}

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** Everything the scorer does to end the live game on its last strike. */
export const LAST_OUT = [
  { type: 'pitch', call: 'S' },
  { type: 'gameFlow', kind: 'closePlay' },
  { type: 'gameFlow', kind: 'endGame' }
]
/** Posts `actions` as the scorer, after `undone` of the last ones, in one go. */
export async function score(
  ctx: HarnessContext,
  world: FixtureManifest,
  gameId: string,
  undone: number,
  actions: unknown[]
): Promise<{ post: () => Promise<number> }> {
  const session = await scoringSession(
    ctx,
    await tokenOf(ctx, world.accounts.scorer),
    gameId
  )
  for (let step = 0; step < undone; step++) session.undo()
  for (const action of actions) session.apply(action as never)
  return {
    post: async () => {
      const at = Date.now()
      await session.flush()
      return Date.now() - at
    }
  }
}

/** Checks twice a second until `check` answers, or fails naming `what`. */
export async function waitFor<T>(
  what: string,
  check: () => Promise<T | undefined>,
  ms = 60_000
): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value !== undefined) return value
    if (Date.now() > end) expect.fail(`timed out waiting for ${what}`)
    await pause(500)
  }
}

/** A game as the stand-in was given it, to write its recap from. */
export type RecapInput = Record<string, any>

/** The stand-in model, as its recap requests go. */
export interface RecapModel {
  /** Holds every recap asked for until `release`. */
  hold: () => Promise<void>
  /** Fails every recap asked for with `status` until `release`. */
  fail: (status: number) => Promise<void>
  /** Answers what is held, and every one after it. */
  release: () => Promise<void>
  /** The recaps asked for since the world's own were written, oldest first. */
  asked: () => Promise<RecapInput[]>
}

/**
 * The stand-in, once the recaps the world asks for by itself (its final games
 * just played) are written: whatever is asked of it after that, the scenario
 * caused.
 */
export async function recapModel(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<RecapModel> {
  const { call } = stackControl(ctx)
  const everyCall = async (): Promise<RecapInput[]> => {
    const { calls } = (await call('GET', 'model/calls')) as {
      calls: Array<{ recap?: RecapInput }>
    }
    return calls.flatMap(one => (one.recap == null ? [] : [one.recap]))
  }
  const release = async (): Promise<void> => {
    await call('DELETE', 'model/recap')
  }
  await release()
  const { final, filming } = recapGames(world)
  await waitFor(
    "the world's own recaps",
    async () => {
      const rows = await recapRows(ctx, [final, filming])
      return rows.length === 2 && rows.every(row => row.status === 'ready')
        ? true
        : undefined
    },
    180_000
  )
  const before = (await everyCall()).length
  return {
    hold: async () => {
      await call('PUT', 'model/recap', { hold: true })
    },
    fail: async status => {
      await call('PUT', 'model/recap', { fail: status })
    },
    release,
    asked: async () => (await everyCall()).slice(before)
  }
}

/** The stored recaps of these games, read on the stack. */
export async function recapRows(
  ctx: HarnessContext,
  games: string[]
): Promise<Array<{ game_id: string; status: string; attempts: number }>> {
  return (await sql(
    ctx,
    'select game_id, status, attempts from game_recaps where game_id = any($1)',
    [games]
  )) as never
}

/**
 * Sets a video's status and announces the change of its game, as the server
 * does when a camera's recording is ready.
 */
export async function setVideoStatus(
  ctx: HarnessContext,
  videoId: string,
  status: 'live' | 'ready'
): Promise<void> {
  const told = await sql(
    ctx,
    `with changed as (
       update videos set status = $2 where id = $1 returning game_id
     )
     select pg_notify(
       'game_changes',
       json_build_object('game', game_id, 'kind', 'game')::text
     ) from changed`,
    [videoId, status]
  )
  expect(told, `video ${videoId}`).length(1)
}

/** Hides a video, or shows it again, and announces the change of its game. */
export async function setVideoHidden(
  ctx: HarnessContext,
  videoId: string,
  hidden: boolean
): Promise<void> {
  const told = await sql(
    ctx,
    `with changed as (
       update videos set hidden = $2 where id = $1 returning game_id
     )
     select pg_notify(
       'game_changes',
       json_build_object('game', game_id, 'kind', 'game')::text
     ) from changed`,
    [videoId, hidden]
  )
  expect(told, `video ${videoId}`).length(1)
}

/** One frame of the game's page, as `watchPills` reads it. */
export interface PillFrame {
  /** Whether a section's page is drawn, on screen and with something in it. */
  drawn: boolean
  /** The selected pill's words, its edges and the strip's own. */
  selected: string
  left: number
  right: number
  stripLeft: number
  stripRight: number
}

/**
 * What changes with a game's score or its end beside the recap, at once as it
 * always has: the card over the pills (its state, its names, records, totals
 * and button).
 */
export const GAME_CARD = [
  /^(FINAL|IN PROGRESS|Live|live|Live now|Replay)$/,
  /^(game-hero-replay|settings-pill-tab)$/,
  /^\d+$/,
  /^(Home|Away) · /,
  /^\d+ H · \d+ BB · /,
  /^(Cedar Creek Foxes|Pine Hollow Herons)( ★)?$/
]

/**
 * Boxes that draw nothing of their own: the section's, its wall's, and the
 * room under it.
 */
export const BOXES =
  /^(eventTabContent|game-recap|recap-members-only|statsMembershipAccess|pinnedSpacer)$/

/** Every text of an article, as a motion report names them. */
export const articleTexts = (document: {
  headline: string
  dateLine: string
  paragraphs: Array<Array<{ text: string }>>
}): RegExp[] =>
  [
    document.headline,
    document.dateLine,
    ...document.paragraphs.map(said => said.map(({ text }) => text).join(' ')),
    // A sentence that opens a clip is an element of its own.
    ...document.paragraphs.flat().map(({ text }) => text)
  ].map(
    text =>
      new RegExp(`^${text.slice(0, 40).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)
  )

/**
 * The pills whose label the page does not draw where it lies: cut off, or
 * under something else. For a strip wide enough for all of them.
 */
export async function unseenPills(app: PlaysApp): Promise<string[]> {
  return await app.web.page.evaluate(() =>
    Array.from(
      document.querySelectorAll(
        '[data-testid="gameSection"] [role="tablist"] [role="tab"]'
      )
    )
      .filter(tab => {
        const words = tab.querySelector('[data-testid="glass-tab-label"]')
        if (words == null) return true
        const box = words.getBoundingClientRect()
        const top = document.elementFromPoint(
          (box.left + box.right) / 2,
          (box.top + box.bottom) / 2
        )
        return top == null || !tab.contains(top)
      })
      .map(tab => String(tab.getAttribute('aria-label')))
  )
}

/** Starts reading the pills and the section under them on every frame. */
export async function watchPills(app: PlaysApp): Promise<void> {
  await app.web.page.evaluate(() => {
    const page = window as unknown as {
      pillFrames: PillFrame[]
      pillWatch: number
    }
    page.pillFrames = []
    const read = (): void => {
      const strip = document.querySelector(
        '[data-testid="gameSection"] [role="tablist"]'
      )
      const tab =
        strip == null
          ? null
          : strip.querySelector('[role="tab"][aria-selected="true"]')
      if (strip != null && tab != null) {
        const words = tab.querySelector('[data-testid="glass-tab-label"]')
        // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- Sucrase would compile `??` to a helper the page does not have.
        const at = (words == null ? tab : words).getBoundingClientRect()
        const around = strip.getBoundingClientRect()
        page.pillFrames.push({
          drawn: Array.from(document.querySelectorAll('[data-page]')).some(
            node => {
              const box = node.getBoundingClientRect()
              return (
                box.width > 0 &&
                box.height > 0 &&
                box.right > 0 &&
                box.left < window.innerWidth &&
                Number(getComputedStyle(node).opacity) > 0.02 &&
                String(node.textContent) !== ''
              )
            }
          ),
          selected: String(tab.textContent),
          left: at.left,
          right: at.right,
          stripLeft: around.left,
          stripRight: around.right
        })
      }
      page.pillWatch = requestAnimationFrame(read)
    }
    read()
  })
}

/** Stops `watchPills`, and answers the frames it read. */
export async function pillFrames(app: PlaysApp): Promise<PillFrame[]> {
  return await app.web.page.evaluate(() => {
    const page = window as unknown as {
      pillFrames: PillFrame[]
      pillWatch: number
    }
    cancelAnimationFrame(page.pillWatch)
    return page.pillFrames
  })
}
