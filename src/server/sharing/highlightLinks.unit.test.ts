import { expect } from 'chai'
import type { CompiledQuery } from 'kysely'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { HttpError } from '../../common/errors'
import { withQueryReplies } from '../../test/queryReplies'
import type { Actor } from '../auth/sessions'
import type { MediaContext } from '../media/mediaContext'
import { PlaylistCache } from '../media/spacesHls'
import { forgetSettings } from '../settings'
import {
  makeHighlightLink,
  readHighlightLink,
  viewHighlightLink
} from './highlightLinks'

const DAY_MS = 24 * 60 * 60 * 1000
const START = new Date('2026-05-02T18:00:00Z')
const KEY = '1aB3xYz7KmN4pQr8StU2vW'

const media: MediaContext = {
  mediaRoot: '/nowhere',
  ffmpegPath: 'ffmpeg',
  mediaSecret: 'secret',
  publicUrl: 'https://app.example.test/',
  space: {
    endpoint: '',
    region: '',
    bucket: '',
    accessKeyId: '',
    secretAccessKey: '',
    pathStyle: true
  }
}
const playlists = new PlaylistCache({ space: media.space, expiresSec: 60 })
// A site administrator, whose roles are one read.
const sharer: Actor = { userId: 'usr_sharer', isAdmin: true, scopes: [] }
const viewer: Actor = { userId: 'usr_viewer', isAdmin: false, scopes: [] }

/** What is stored: a game, its video, one play a minute in, and a link. */
interface World {
  game: object[]
  video: object[]
  play: object[]
  credit: object[]
  teams: object[]
  mayShare: boolean
  days: unknown
}
const video = {
  id: 'vid_one',
  gameId: 'gam_one',
  storage: 'local',
  kind: 'program',
  spaceSecret: null,
  codecs: 'avc1',
  startAt: START,
  syncOffsetSec: 0,
  durationSec: 300,
  ingestStatus: 'ok',
  atBatIndex: 4,
  expiresAt: new Date('2027-01-08T00:00:00Z')
}
const play = {
  id: 'evt_one',
  atBatIndex: 4,
  startTime: new Date(START.getTime() + 60_000),
  endTime: null,
  eventType: 'single',
  inning: 1,
  halfInning: 'top',
  awayScore: 0,
  homeScore: 0,
  titleOverride: null,
  timeNudgeSec: 0,
  hidden: false,
  isScoringPlay: false,
  gumbo: null
}
const credit = {
  eventId: 'evt_one',
  eventType: 'single',
  head: 'Single',
  suffix: null,
  assists: [],
  assistWord: null,
  teamId: 'tem_away',
  creditUserId: 7,
  typedName: null,
  role: 'batter',
  position: null,
  positionShown: true
}
const world = (changed: Partial<World> = {}): World => ({
  game: [{ homeTeamId: 'tem_home', awayTeamId: 'tem_away' }],
  video: [video],
  play: [play],
  credit: [credit],
  teams: [{ id: 'tem_away', kind: 'full', owners: 0 }],
  mayShare: true,
  days: 3,
  ...changed
})

/** Runs `work` on this world, and answers what it sent. */
async function on<T>(
  stored: World,
  work: (db: Parameters<typeof readHighlightLink>[0]) => Promise<T>
): Promise<{ result: T; queries: CompiledQuery[] }> {
  const queries: CompiledQuery[] = []
  let result: T | undefined
  const reply = ({ sql }: CompiledQuery): unknown[] => {
    if (sql.startsWith('insert into "game_access"')) return [{ id: 'gac_one' }]
    if (sql.includes('join "games"')) return stored.video
    if (sql.includes('from "games"')) return stored.game
    // Merged into nobody.
    if (sql.includes('survivor'))
      return [
        { start: sharer.userId, survivor: sharer.userId, id: sharer.userId }
      ]
    if (sql.includes('from "users"'))
      return [
        {
          id: sharer.userId,
          is_admin: stored.mayShare,
          disabled_at: null,
          merged_into: null
        }
      ]
    if (sql.includes('"creditsLookedAt"'))
      return stored.play.map(() => ({ id: play.id, creditsLookedAt: true }))
    if (sql.includes('from "events"')) return stored.play
    if (sql.includes('from "eventCredits"')) return stored.credit
    if (sql.includes('from "teams"')) return stored.teams
    if (sql.includes('from "system_settings"') && sql.includes('like'))
      return [{ key: 'highlights.shareDays', value: stored.days }]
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
  work: Parameters<typeof on<unknown>>[1]
): Promise<{ code: string; message: string }> => {
  try {
    await on(stored, work)
  } catch (error) {
    expect(error).instanceOf(HttpError)
    const { code, message } = error as HttpError
    return { code, message }
  }
  throw new Error('Nothing was refused')
}

describe('links that play one highlight', () => {
  beforeEach(forgetSettings)
  afterEach(forgetSettings)

  const make = async (
    db: Parameters<typeof readHighlightLink>[0]
  ): ReturnType<typeof makeHighlightLink> =>
    await makeHighlightLink(db, media.publicUrl, sharer, 'gam_one', {
      videoId: 'vid_one',
      atBatIndex: 4
    })
  const read = async (
    db: Parameters<typeof readHighlightLink>[0]
  ): ReturnType<typeof readHighlightLink> =>
    await readHighlightLink(db, media, playlists, KEY)
  const view = async (
    db: Parameters<typeof readHighlightLink>[0]
  ): ReturnType<typeof viewHighlightLink> =>
    await viewHighlightLink(db, viewer, KEY)

  it('makes a key of its own each time, for the node’s days', async () => {
    const before = Date.now()
    const { result: made, queries } = await on(world(), make)
    expect(made.key).matches(/^[1-9A-HJ-NP-Za-km-z]{22}$/)
    expect(made.url).equals(`https://app.example.test/h/${made.key}`)
    expect(Date.parse(made.expiresAt)).within(
      before + 3 * DAY_MS,
      Date.now() + 3 * DAY_MS
    )
    const insert = queries.at(-1)!
    expect(insert.sql).includes('insert into "highlight_links"')
    expect(insert.parameters).deep.equals([
      made.key,
      'gam_one',
      'vid_one',
      4,
      sharer.userId,
      new Date(made.expiresAt)
    ])
    // The days are the row's now, not the copy the highlight was timed with.
    expect(queries.filter(({ sql }) => sql.includes('like')).length).equals(2)
    expect((await on(world(), make)).result.key).not.equals(made.key)
  })

  it('refuses a game there is none of, somebody who may not share, and a play not on show', async () => {
    expect((await refusal(world({ game: [] }), make)).code).equals('notFound')
    expect((await refusal(world({ mayShare: false }), make)).code).equals(
      'forbidden'
    )
    for (const stored of [
      { video: [] },
      { play: [] },
      { play: [{ ...play, hidden: true }] },
      { credit: [] },
      { video: [{ ...video, ingestStatus: 'scoreMismatch' }] },
      { teams: [{ id: 'tem_away', kind: 'external', owners: 0 }] }
    ])
      expect((await refusal(world(stored), make)).code).equals('notFound')
  })

  it('reads the moment and nothing of whose it is, with one play and no name', async () => {
    const { result, queries } = await on(world(), read)
    const { answer } = result
    // The play is 8 s before its tap, and starts 30 s before that.
    expect(answer.startOffsetSec).equals(22)
    expect(answer.endOffsetSec).equals(57)
    expect(answer.expiresAt).equals('2027-01-08T00:00:00.000Z')
    expect(answer.stillUrl).includes('/videos/vid_one/stills/52.jpg?t=')
    expect(answer.playback).deep.include({
      videoId: 'vid_one',
      unavailable: true
    })
    expect(Object.keys(answer).sort()).deep.equals([
      'endOffsetSec',
      'expiresAt',
      'playback',
      'startOffsetSec',
      'stillUrl'
    ])
    expect(result.video.id).equals('vid_one')
    expect(result.highlight.playOffsetSec).equals(52)
    const plays = queries.find(({ sql }) => sql.includes('"events"."gumbo"'))!
    expect(plays.sql).includes('"atBatIndex" = $2')
    expect(plays.parameters).deep.equals(['gam_one', 4])
    const teams = queries.find(({ sql }) => sql.includes('from "teams"'))!
    expect(teams.parameters).deep.include(['tem_away'])
    for (const { sql } of queries) expect(sql).not.includes('gumbo_ids')
  })

  it('says one thing of every link that plays nothing', async () => {
    const refused = {
      code: 'notFound',
      message: 'This highlight link has expired or is not valid.'
    }
    for (const stored of [
      { video: [] },
      { play: [{ ...play, hidden: true }] },
      { video: [{ ...video, ingestStatus: 'scoreMismatch' }] }
    ])
      for (const open of [read, view])
        expect(await refusal(world(stored), open)).deep.equals(refused)
    // Expired, hidden and moved ones are left out by the read itself.
    const { queries } = await on(world(), read)
    expect(queries[0].sql).includes('"highlight_links"."expires_at" > ')
    expect(queries[0].sql).includes('"videos"."hidden" = ')
    expect(queries[0].sql).includes(
      '"games"."id" = "highlight_links"."game_id"'
    )
  })

  it('lets the viewer into the game, and says where to start', async () => {
    const { result, queries } = await on(world(), view)
    expect(result).deep.equals({
      gameId: 'gam_one',
      videoId: 'vid_one',
      startOffsetSec: 22
    })
    const insert = queries.find(({ sql }) =>
      sql.startsWith('insert into "game_access"')
    )!
    expect(insert.parameters.slice(1)).deep.equals(['gam_one', 'usr_viewer'])
  })
})
