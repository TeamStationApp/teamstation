import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { HarnessError } from '../../core/result'
import type { PageRequests, SentRequest } from '../requestWatch'
import { GameWrites, miscounted, movedFields, SAVED_PLAY } from './gameWrites'
import { stubGlobal } from './port/stubGlobal'

const ORIGIN = 'https://stack.example.test'
const EVENTS = '/api/v1/games/G/events'
const SAVE: SentRequest = { method: 'POST', url: `${ORIGIN}${EVENTS}` }
const IDS = { game: 'G', awayTeam: 'A', homeTeam: 'H' }

async function failure(work: Promise<unknown>): Promise<Error> {
  try {
    await work
  } catch (error) {
    return error as Error
  }
  throw new Error('It did not fail')
}

/** A game whose page's requests and stored state the test sets by hand. */
function game(options: { bodies?: boolean; timeout?: number } = {}): {
  writes: GameWrites
  page: PageRequests
  screen: { saving: boolean }
  stored: Record<string, any>
  /** Another document: the watch starts anew. */
  load: () => Promise<void>
} {
  const page: PageRequests = {
    open: [],
    started: 0,
    writes: 0,
    sent: [],
    unseen: []
  }
  const screen = { saving: false }
  const stored: Record<string, any> = {
    '/games/G/events': { plays: [], currentPlay: null },
    '/games/G/lineups': {
      digest: 'd',
      away: { start: null, current: null },
      home: { start: null, current: null }
    },
    '/games/G': { homeTeamId: 'H', status: 'scheduled' },
    '/teams/A/roster': [{ userId: '1' }],
    '/teams/H/roster': []
  }
  const web: any = {
    evaluate: async (fn: () => unknown) =>
      fn.toString().includes('__requestWatch')
        ? structuredClone(page)
        : screen.saving
  }
  const writes = new GameWrites({
    ctx: {} as any,
    world: { ids: IDS } as any,
    web,
    read: async path => structuredClone(stored[path]),
    ...options
  })
  return {
    writes,
    page,
    screen,
    stored,
    load: async () => {
      await writes.leaving()
      page.sent = []
      await writes.loaded()
    }
  }
}

describe('gameWrites', function () {
  this.timeout(20000)
  let restore = (): void => undefined

  afterEach(function () {
    restore()
    restore = () => undefined
  })

  it('names every field that moved, came or went', function () {
    expect(
      movedFields(
        { a: 1, b: { c: [1, 2], d: null }, e: [1] },
        { a: 1, b: { c: [1, 3, 4], d: {} }, e: { 0: 1 }, f: 0 }
      )
    ).deep.equals([
      { path: 'b.c.1', before: 2, after: 3 },
      { path: 'b.c.2', before: undefined, after: 4 },
      { path: 'b.d', before: null, after: {} },
      { path: 'e', before: [1], after: { 0: 1 } },
      { path: 'f', before: undefined, after: 0 }
    ])
  })

  it('holds what a saved play moves to what the server makes of it', async function () {
    const g = game()
    const { stored } = g
    await g.load()
    g.page.sent = [SAVE]
    Object.assign(stored['/games/G/events'], {
      playsDigest: 'p',
      namesDigest: 'n',
      lineupsDigest: 'l',
      swap: 'reset',
      scoringAuthorship: {},
      scoringMutation: {},
      readerNames: {}
    })
    const sides = { start: null, current: { batters: [1] } }
    stored['/games/G/lineups'] = { digest: 'l', away: sides, home: sides }
    Object.assign(stored['/games/G'], {
      scoringOwner: 'teamstation',
      ingestStatus: 'ok',
      replayable: true,
      hasScoringEvents: true,
      isGameLive: true,
      status: 'inProgress',
      linescore: {}
    })
    const settle = async (): Promise<unknown> =>
      await g.writes.settle({
        writes: [g.writes.saves(1)],
        changes: SAVED_PLAY
      })
    await settle()
    // A lineup made is not moved again by a play.
    await g.load()
    g.page.sent = [SAVE]
    await settle()
    stored['/games/G/lineups'].away = { ...sides, current: { batters: [2] } }
    expect((await failure(settle())).name).equals('AssertionError')
    stored['/games/G/lineups'].away = sides
    stored['/games/G'].status = 'final'
    expect((await failure(settle())).name).equals('AssertionError')
  })

  it('tells one write too many, one too few and one never expected', function () {
    const save = { method: 'POST', path: EVENTS }
    const expected = (count: number): any => [{ ...save, count }]
    expect(miscounted([save, save], expected(2))).deep.equals([])
    expect(miscounted([save, save], expected(1))).deep.equals([
      `POST ${EVENTS}: 2 sent, 1 expected`
    ])
    expect(miscounted([save], expected(2))).deep.equals([
      `POST ${EVENTS}: 1 sent, 2 expected`
    ])
    expect(miscounted([{ method: 'HEAD', path: EVENTS }], [])).deep.equals([
      `HEAD ${EVENTS}: 1 sent, 0 expected`
    ])
  })

  it('settles a page that wrote what it was expected to, and moved only what was named', async function () {
    const g = game()
    await g.load()
    g.page.sent = [SAVE, { ...SAVE, url: `${SAVE.url}?a=1` }]
    g.stored['/games/G/events'].plays = [{ id: 'p' }]
    const seen: unknown[] = []
    const settle = async (changes?: any): Promise<unknown> =>
      await g.writes.settle({ writes: [g.writes.saves(2)], changes })
    expect((await failure(settle())).message)
      .includes('moved since before the page loaded')
      .and.includes('events.plays.0')
    expect(
      await settle({
        'events.plays': (after: unknown, before: unknown) => {
          seen.push(before, after)
        }
      })
    ).deep.equals([
      { method: 'POST', path: EVENTS },
      { method: 'POST', path: EVENTS }
    ])
    expect(seen).deep.equals([[], [{ id: 'p' }]])
    await g.writes.finished()
    // What is said of a named field is held to, and no other field may move.
    expect(
      (
        await failure(
          settle({
            'events.plays': (after: unknown[]) => {
              expect(after).length(2)
            }
          })
        )
      ).name
    ).equals('AssertionError')
    g.stored['/games/G'].status = 'final'
    expect((await failure(settle({ 'events.plays': () => {} }))).message)
      .includes('game.status')
      .and.not.includes('events.plays')
  })

  it('fails a page that wrote more, fewer or other than expected', async function () {
    const g = game()
    await g.load()
    g.page.sent = [SAVE]
    for (const count of [0, 2])
      expect(
        (await failure(g.writes.settle({ writes: [g.writes.saves(count)] })))
          .message
      ).includes('requests sent since the page loaded')
  })

  it('fails when stored state moved while the page loaded', async function () {
    const g = game()
    await g.writes.leaving()
    g.stored['/teams/A/roster'].push({ userId: '2' })
    const error = await failure(g.writes.loaded())
    expect(error.name).equals('AssertionError')
    expect(error.message)
      .includes('moved while the page loaded')
      .and.includes('awayRoster.1')
  })

  it('fails on a request the watch missed, or a body it could not read', async function () {
    const g = game({ bodies: true })
    await g.load()
    g.page.sent = [{ ...SAVE, body: '{}' }]
    expect(await g.writes.settle({ writes: [g.writes.saves(1)] })).deep.equals([
      { method: 'POST', path: EVENTS, body: '{}' }
    ])
    g.page.sent = [{ ...SAVE, unread: 'Blob' }]
    const unread = await failure(g.writes.settle({ writes: [] }))
    expect(unread).instanceOf(HarnessError)
    expect(unread.message).includes(`the Blob body of POST ${EVENTS}`)
    g.page.sent = []
    g.page.unseen = [SAVE.url]
    const missed = await failure(g.writes.settle({ writes: [] }))
    expect(missed).instanceOf(HarnessError)
    expect(missed.message).includes(`missed ${SAVE.url}`)
  })

  it('waits for open writes and the save status, and gives up in time', async function () {
    const g = game({ timeout: 900 })
    await g.load()
    g.page.open = [{ ...SAVE, write: true, age: 0 }]
    expect((await failure(g.writes.settle({ writes: [] }))).message).includes(
      `writes open: POST ${ORIGIN}${EVENTS}`
    )
    g.page.open = []
    g.screen.saving = true
    expect((await failure(g.writes.settle({ writes: [] }))).message).includes(
      'it shows a save'
    )
    restore = stubGlobal('document', { querySelector: () => null })
    setTimeout(() => {
      g.screen.saving = false
    }, 200)
    await g.writes.settle({ writes: [] })
  })

  it('will not load another page, or end, with writes not settled', async function () {
    const g = game()
    await g.writes.finished()
    expect((await failure(g.writes.settle({ writes: [] }))).message).includes(
      'No page of the game was loaded'
    )
    await g.load()
    for (const work of [g.writes.finished(), g.writes.leaving()])
      expect((await failure(work)).message).includes('never settled')
    await g.writes.settle({ writes: [] })
    g.page.sent = [SAVE]
    for (const work of [g.writes.finished(), g.writes.leaving()])
      expect((await failure(work)).message).includes(
        `1 request(s) went out after the writes were settled: POST ${EVENTS}`
      )
    await g.writes.settle({ writes: [g.writes.saves(1)] })
    // Something else wrote between this page and the next.
    g.stored['/games/G'].status = 'final'
    expect((await failure(g.writes.leaving())).message).includes(
      'moved after the writes were settled'
    )
    g.stored['/games/G'].status = 'scheduled'
    // The next page has a list of its own.
    await g.load()
    await g.writes.settle({ writes: [] })
    await g.writes.finished()
  })
})
