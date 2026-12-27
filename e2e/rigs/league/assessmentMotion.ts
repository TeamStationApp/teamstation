import { expect } from 'chai'

import { mintUserId } from '../../../src/server/users/mintUserId'
import type { FixtureManifest } from '../../core/fixtures'
import { pageFor, REQUEST_HOLD_GAP } from '../../core/masonGap'
import type { HarnessContext, WebSession } from '../../core/spec'
import { insert, newId, stackSql } from '../umpires/seed'
import { until } from '../umpires/web'
import { programSeason } from './programSeason'

/**
 * An open tryout for the assessment motion specs, on the `umpire-league`
 * world: `players` invented players, numbered from 1, every name holding an
 * "a" so a search for it keeps every row; four 0 to 10 ratings, so the
 * results table is wide enough to pan at 390 px; Uma Lee and the league's
 * administrator Ada as its assessors. Uma has rated every rating of the
 * first third of the players and Hitting alone of the next third, so the
 * coverage filter and My ratings each change what the table shows.
 */
export interface MotionRoster {
  id: string
  path: string
  /** Each player, `name` as the entry page shows it ("Aaron B"). */
  players: Array<{ id: string; name: string; number: number }>
}

export const RATINGS = [
  ['hit', 'Hitting'],
  ['arm', 'Throwing'],
  ['run', 'Running'],
  ['glove', 'Fielding']
] as const

const FIRST = [
  'Aaron',
  'Adam',
  'Alan',
  'Andre',
  'Barry',
  'Carl',
  'Dave',
  'Frank',
  'Grady',
  'Hank',
  'Ivan',
  'Jake',
  'Karl',
  'Lance',
  'Mark',
  'Nate',
  'Oscar',
  'Paul',
  'Rafael',
  'Sam',
  'Tad',
  'Walt',
  'Yasiel',
  'Zack'
]
const LAST = ['Banks', 'Carew', 'Dawson', 'Hamilton', 'Jackson', 'Mays']

export async function motionRoster(
  ctx: HarnessContext,
  world: FixtureManifest,
  name: string,
  count: number,
  rated = true
): Promise<MotionRoster> {
  const sql = stackSql(ctx)
  const id = newId('assessment')
  await insert(sql, 'league_assessments', {
    id,
    league_id: world.ids.league,
    season_id: await programSeason(ctx, world),
    name,
    state: 'open',
    rubric: JSON.stringify(
      RATINGS.map(([rating, label], index) => ({
        id: rating,
        letter: String.fromCharCode(65 + index),
        name: label,
        description: label + ' at the tryout',
        type: 'integer',
        minimum: 0,
        maximum: 10
      }))
    )
  })
  const uma = world.accounts.uma.userId
  for (const assessor of [uma, world.accounts.ada.userId])
    await insert(sql, 'assessment_assessors', {
      assessment_id: id,
      user_id: assessor
    })
  const players: MotionRoster['players'] = []
  for (let at = 0; at < count; at++) {
    const user = mintUserId()
    const first = FIRST[at % FIRST.length]
    const last = LAST[Math.floor(at / FIRST.length) % LAST.length]
    await insert(sql, 'users', {
      id: user,
      first_name: first,
      last_name: last,
      display_name: first + ' ' + last,
      login_enabled: false
    })
    await insert(sql, 'assessment_players', {
      assessment_id: id,
      user_id: user,
      number: at + 1
    })
    // The entry page names a player as an assessor may read them: the first
    // name and the last name's initial.
    players.push({
      id: user,
      name: first + ' ' + last.charAt(0),
      number: at + 1
    })
  }
  if (rated)
    for (const [at, player] of players.entries()) {
      const third = Math.floor((at * 3) / players.length)
      if (third === 2) continue
      for (const [rating] of third === 0 ? RATINGS : RATINGS.slice(0, 1))
        await insert(sql, 'assessment_entries', {
          assessment_id: id,
          player_id: player.id,
          assessor_id: uma,
          rating_id: rating,
          reading: (at * 3 + rating.length) % 11,
          version: 1
        })
    }
  return {
    id,
    path: '/groups/league/' + world.ids.league + '/assessments/' + id,
    players
  }
}

/** A scroller's offsets, by its testID. */
export async function offsetsOf(
  web: WebSession,
  testID: string
): Promise<{ left: number; top: number; maxLeft: number; maxTop: number }> {
  return await web.web.evaluate((id: string) => {
    const node = document.querySelector(`[data-testid="${id}"]`)
    if (node === null) throw new Error('No scroller ' + id)
    return {
      left: node.scrollLeft,
      top: node.scrollTop,
      maxLeft: node.scrollWidth - node.clientWidth,
      maxTop: node.scrollHeight - node.clientHeight
    }
  }, testID)
}

/**
 * Scrolls the scroller `testID` to `left` and `top` (clamped by the page),
 * as a user's pan does, and waits two frames for its listeners.
 */
export async function scrollOf(
  web: WebSession,
  testID: string,
  to: { left?: number; top?: number }
): Promise<void> {
  await web.web.evaluate(
    async (id: string, left: number | null, top: number | null) => {
      const node = document.querySelector(`[data-testid="${id}"]`)
      if (node === null) throw new Error('No scroller ' + id)
      if (left !== null) node.scrollLeft = left
      if (top !== null) node.scrollTop = top
      node.dispatchEvent(new Event('scroll'))
      await new Promise<void>(resolve =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            resolve()
          })
        )
      )
    },
    testID,
    to.left ?? null,
    to.top ?? null
  )
}

/** Waits until the scroller's offsets have held still for three checks. */
export async function scrollStill(
  web: WebSession,
  testID: string
): Promise<void> {
  await until(
    web,
    (id: string) => {
      const w = window as unknown as Record<string, unknown>
      const node = document.querySelector(`[data-testid="${id}"]`)
      if (node === null) return false
      const now = `${node.scrollLeft},${node.scrollTop}`
      const count = w.__e2eScrollAt === now ? Number(w.__e2eScrollN) + 1 : 0
      w.__e2eScrollAt = now
      w.__e2eScrollN = count
      return count >= 3
    },
    testID
  )
}

/** The box of the first element `css` names, or null. */
export async function boxOf(
  web: WebSession,
  css: string
): Promise<{
  left: number
  top: number
  right: number
  height: number
} | null> {
  return await web.web.evaluate((selector: string) => {
    const node = document.querySelector(selector)
    if (node === null) return null
    const box = node.getBoundingClientRect()
    return {
      left: box.left,
      top: box.top,
      right: box.right,
      height: box.height
    }
  }, css)
}

/**
 * Holds every request whose URL `pattern` matches (a CDP Fetch pattern)
 * until `release` lets them go on, `answer` answers them with a 200, or `fail`
 * with a 500. With `method`, only requests of it: a write shares its URL with
 * the page's poll.
 */
export async function holdRequests(
  web: WebSession,
  pattern: string,
  method?: string
): Promise<{
  /** Waits until at least one request is held. */
  caught: () => Promise<void>
  release: () => Promise<void>
  answer: (body: unknown) => Promise<void>
  fail: (message: string) => Promise<void>
  stop: () => Promise<void>
}> {
  const cdp = await pageFor(web, REQUEST_HOLD_GAP).createCDPSession()
  const held: string[] = []
  cdp.on('Fetch.requestPaused', event => {
    if (method === undefined || event.request.method === method) {
      held.push(event.requestId)
      return
    }
    // A page that closes takes its requests with it.
    cdp
      .send('Fetch.continueRequest', { requestId: event.requestId })
      .catch(() => undefined)
  })
  await cdp.send('Fetch.enable', {
    patterns: [{ urlPattern: pattern, requestStage: 'Request' }]
  })
  const fulfil = async (responseCode: number, body: unknown): Promise<void> => {
    for (const requestId of held.splice(0))
      await cdp.send('Fetch.fulfillRequest', {
        requestId,
        responseCode,
        responseHeaders: [{ name: 'content-type', value: 'application/json' }],
        body: Buffer.from(JSON.stringify(body)).toString('base64')
      })
  }
  return {
    caught: async () => {
      for (let wait = 0; held.length === 0; wait++) {
        expect(wait, 'a request for ' + pattern).lt(100)
        await new Promise(resolve => setTimeout(resolve, 100))
      }
    },
    release: async () => {
      for (const requestId of held.splice(0))
        await cdp.send('Fetch.continueRequest', { requestId })
    },
    answer: async (body: unknown) => {
      await fulfil(200, body)
    },
    fail: async (message: string) => {
      await fulfil(500, { error: { code: 'internal', message } })
    },
    stop: async () => {
      for (const requestId of held.splice(0))
        await cdp
          .send('Fetch.continueRequest', { requestId })
          .catch(() => undefined)
      await cdp.send('Fetch.disable').catch(() => undefined)
    }
  }
}
