import { expect } from 'chai'
import type { CompiledQuery, Kysely } from 'kysely'
import { describe, it } from 'mocha'

import { HttpError } from '../../common/errors'
import { isGameCode } from '../../common/shareLinks'
import { withQueryReplies } from '../../test/queryReplies'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { gameInviteDeadline, makeGameInvite, redeemCode } from './gameInvites'

const START = new Date('2026-05-02T18:00:00Z')
const NOW = new Date('2026-05-02T20:00:00Z')
const LATER = new Date('2026-05-05T21:00:00Z')
const CODE = 'aB3xYz'

// A site administrator, whose roles are one read.
const sharer: Actor = { userId: 'usr_sharer', isAdmin: true, scopes: [] }
const guest: Actor = { userId: 'usr_guest', isAdmin: false, scopes: [] }

/** What is stored: a game, who may share it, and what the code is. */
interface World {
  game: object[]
  mayShare: boolean
  /** How often a drawn code turns out to be a group's, then a game's. */
  takenByGroup: number
  takenByGame: number
  waitUntil: Date | null
  invite: object[]
  used: boolean
  group: object[]
  groupUsed: boolean
  incorrect: number
}
const world = (changed: Partial<World> = {}): World => ({
  game: [
    {
      homeTeamId: 'tem_home',
      awayTeamId: 'tem_away',
      startAt: START,
      endAt: null
    }
  ],
  mayShare: true,
  takenByGroup: 0,
  takenByGame: 0,
  waitUntil: null,
  invite: [],
  used: false,
  group: [],
  groupUsed: false,
  incorrect: 1,
  ...changed
})
const invite = {
  id: 'gam_one',
  expiresAt: LATER,
  away: 'Demo Hawks',
  home: 'Demo Eagles'
}
const group = {
  id: 'inv_one',
  code: CODE,
  scope_type: 'team',
  scope_id: 'tem_home',
  label: null,
  max_uses: null,
  uses: 0,
  expires_at: null,
  revoked_at: null,
  created_at: START,
  for_email: null,
  request_id: null,
  created_by: null,
  guardian_of_user_id: null,
  relative_kind: null
}

/** Runs `work` on this world, and answers what it sent. */
async function on<T>(
  stored: World,
  work: (db: Kysely<Database>) => Promise<T>
): Promise<{ result: T; queries: CompiledQuery[] }> {
  const queries: CompiledQuery[] = []
  let result: T | undefined
  let { takenByGroup, takenByGame } = stored
  const reply = ({ sql, parameters }: CompiledQuery): unknown[] => {
    if (sql.includes('survivor')) {
      const [id] = parameters[0] as string[]
      return [{ start: id, survivor: id, id }]
    }
    if (sql.includes('insert into invite_code_attempts'))
      return [{ waitUntil: stored.waitUntil }]
    if (sql.startsWith('insert into "game_invites"'))
      return takenByGame-- > 0 ? [] : [{ code: 'made' }]
    if (sql.startsWith('insert into "game_access"')) return [{ id: 'gac_one' }]
    if (sql.startsWith('insert into "invite_redemptions"'))
      return [{ id: 'ivr_one' }]
    if (sql.startsWith('insert into "incorrect_invite_codes"'))
      return [{ code: CODE }]
    if (sql.includes('as "incorrect"'))
      return [{ incorrect: String(stored.incorrect) }]
    if (sql.includes('from "game_invites"')) return stored.invite
    if (sql.includes('from "game_invite_redemptions"'))
      return stored.used ? [{ code: CODE }] : []
    if (sql.includes('from "invite_redemptions"'))
      return stored.groupUsed ? [{ id: 'ivr_old' }] : []
    if (sql.includes('from "invites"'))
      return takenByGroup-- > 0 ? [group] : stored.group
    if (sql.includes('from "games"')) return stored.game
    if (sql.includes('from "teams"')) return [{ name: 'Demo Eagles' }]
    if (sql.includes('from "users"'))
      return [
        {
          id: sharer.userId,
          is_admin: stored.mayShare,
          disabled_at: null,
          merged_into: null
        }
      ]
    return []
  }
  await withQueryReplies(
    query => {
      queries.push(query)
      return reply(query)
    },
    async db => {
      result = await work(db)
    }
  )
  return { result: result as T, queries }
}

const refusal = async (
  stored: World,
  work: (db: Kysely<Database>) => Promise<unknown>
): Promise<{ code: string; message: string; details: unknown }> => {
  try {
    await on(stored, work)
  } catch (error) {
    expect(error).instanceOf(HttpError)
    const { code, message, details } = error as HttpError
    return { code, message, details }
  }
  throw new Error('Nothing was refused')
}

const sent = (queries: CompiledQuery[], start: string): CompiledQuery[] =>
  queries.filter(({ sql }) => sql.startsWith(start))

describe('making an invite to one game', () => {
  const make = async (
    db: Kysely<Database>
  ): ReturnType<typeof makeGameInvite> =>
    await makeGameInvite(
      db,
      'https://app.example.test/',
      sharer,
      'gam_one',
      NOW
    )

  it('works until 72 hours after the end, or the start and three hours', () => {
    const endAt = new Date('2026-05-02T19:30:00Z')
    expect(gameInviteDeadline({ startAt: START, endAt })).deep.equals(
      new Date('2026-05-05T19:30:00Z')
    )
    expect(gameInviteDeadline({ startAt: START, endAt: null })).deep.equals(
      LATER
    )
    expect(gameInviteDeadline({ startAt: null, endAt: null })).equals(null)
  })

  it('stores six Base58 characters with the deadline, and answers its address', async () => {
    const { result, queries } = await on(world(), make)
    expect(isGameCode(result.code)).equals(true)
    expect(result.url).equals(`https://app.example.test/i/${result.code}`)
    expect(result.expiresAt).equals(LATER.toISOString())
    const [insert] = sent(queries, 'insert into "game_invites"')
    expect(insert.parameters).deep.equals([
      result.code,
      'gam_one',
      sharer.userId,
      LATER
    ])
  })

  it('draws again a code that is a group’s, in any case, or a game’s', async () => {
    const { result, queries } = await on(
      world({ takenByGroup: 1, takenByGame: 1 }),
      make
    )
    const looked = queries.filter(({ sql }) => sql.includes('from "invites"'))
    expect(looked).lengthOf(3)
    const inserted = sent(queries, 'insert into "game_invites"')
    expect(inserted).lengthOf(2)
    expect(inserted[1].parameters[0]).equals(result.code)
    expect(looked[2].sql).includes('lower("code")')
    expect(looked[2].parameters).deep.equals([result.code.toLowerCase()])
  })

  it('refuses no game, somebody who may not share, and a game with nothing left to invite to', async () => {
    expect((await refusal(world({ game: [] }), make)).code).equals('notFound')
    expect((await refusal(world({ mayShare: false }), make)).code).equals(
      'forbidden'
    )
    const [game] = world().game
    for (const changed of [
      { startAt: null },
      { startAt: new Date('2026-04-29T16:59:59Z') },
      { startAt: new Date('2026-04-29T17:00:00Z') }
    ])
      expect(
        (await refusal(world({ game: [{ ...game, ...changed }] }), make)).code
      ).equals('conflict')
  })
})

describe('redeeming a six-character code', () => {
  const redeem = async (db: Kysely<Database>): ReturnType<typeof redeemCode> =>
    await redeemCode(db, guest, CODE, NOW)
  const scope = {
    kind: 'game',
    id: 'gam_one',
    name: 'Demo Hawks at Demo Eagles'
  }
  const cleared = (queries: CompiledQuery[]): boolean =>
    sent(queries, 'delete from "incorrect_invite_codes"').length === 1

  it('lets the person into the game, writes that down and clears the count', async () => {
    const { result, queries } = await on(world({ invite: [invite] }), redeem)
    expect(result).deep.equals({ granted: true, scope })
    const [grant] = sent(queries, 'insert into "game_access"')
    expect(grant.parameters.slice(1)).deep.equals(['gam_one', guest.userId])
    const [used] = sent(queries, 'insert into "game_invite_redemptions"')
    expect(used.parameters).deep.equals([CODE, guest.userId])
    expect(cleared(queries)).equals(true)
  })

  it('answers as it did to somebody who used it, expired or not, and leaves the count', async () => {
    for (const expiresAt of [LATER, START]) {
      const { result, queries } = await on(
        world({ invite: [{ ...invite, expiresAt }], used: true }),
        redeem
      )
      expect(result).deep.equals({ granted: false, scope })
      expect(sent(queries, 'insert into "game_access"')).deep.equals([])
      expect(cleared(queries)).equals(false)
    }
  })

  it('says one thing of an unknown code, an expired one and a group’s that is over', async () => {
    const refused = {
      code: 'notFound',
      message: 'This invite code is not valid.',
      details: undefined
    }
    for (const stored of [
      {},
      { invite: [{ ...invite, expiresAt: NOW }] },
      { group: [{ ...group, revoked_at: START }] }
    ])
      expect(await refusal(world(stored), redeem)).deep.equals(refused)
    expect(await refusal(world({ incorrect: 3 }), redeem)).deep.equals({
      ...refused,
      details: { retryAfterSec: 600 }
    })
  })

  it('checks nothing during a wait, and says how long is left', async () => {
    const waiting = world({
      waitUntil: new Date(NOW.getTime() + 61_001),
      invite: [invite]
    })
    expect(await refusal(waiting, redeem)).deep.equals({
      code: 'rateLimited',
      message: 'Too many incorrect invite codes. Try again later.',
      details: { reason: 'inviteCodeWait', retryAfterSec: 62 }
    })
    // A wait that is over is none.
    const { result } = await on({ ...waiting, waitUntil: NOW }, redeem)
    expect(result.granted).equals(true)
  })

  it('takes up a group’s own code, and clears the count on its first use alone', async () => {
    for (const groupUsed of [false, true]) {
      const { result, queries } = await on(
        world({ group: [group], groupUsed }),
        redeem
      )
      expect(result).deep.include({
        scope: { kind: 'team', id: 'tem_home', name: 'Demo Eagles' },
        inviteId: 'inv_one'
      })
      expect(cleared(queries)).equals(!groupUsed)
    }
  })
})
