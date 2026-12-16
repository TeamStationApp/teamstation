import { mock } from 'node:test'

import { expect } from 'chai'
import type { Request, Response, Router } from 'express'
import { afterEach, describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import * as events from '../events/eventInfo'
import type { MediaContext } from '../media/mediaContext'
import * as fields from '../venues/fieldWarnings'
import { eventInfoRoutes } from './eventInfo'

const media: MediaContext = {
  ffmpegPath: 'ffmpeg',
  mediaRoot: '/tmp',
  mediaSecret: 'test',
  publicUrl: 'https://example.test',
  space: {
    endpoint: '',
    region: '',
    bucket: '',
    accessKeyId: '',
    secretAccessKey: '',
    pathStyle: false
  }
}

async function info(router: Router): Promise<Record<string, unknown>> {
  return await new Promise((resolve, reject) => {
    const res = {
      set() {
        return res
      },
      json: resolve
    }
    router(
      {
        method: 'GET',
        url: '/events/game/info',
        query: {},
        actor: { userId: 'staff', scopes: [], isAdmin: false }
      } as unknown as Request,
      res as unknown as Response,
      e => {
        reject(e ?? new Error('The info route did not answer'))
      }
    )
  })
}
describe('Event Info practice warning compatibility', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('returns legacy field warnings and practice warnings in separate lists, including both kinds together', async () => {
    mock.method(events, 'readEventInfo', async () => ({
      id: 'game',
      eventKind: 'game'
    }))
    const ordinary = {
      kind: 'conflict',
      otherRef: 'otherGame',
      message: 'Another game is scheduled'
    }
    const practice = {
      kind: 'practiceConflict',
      otherRef: 'event',
      message: 'A practice is booked on Diamond from 5:30 PM to 7:00 PM'
    }
    const warnings = mock.method(fields, 'gameFieldWarnings', async () => [
      ordinary,
      practice
    ])
    await withQueryReplies([], async db => {
      const router = eventInfoRoutes(db, media)
      expect(await info(router)).deep.equals({
        id: 'game',
        eventKind: 'game',
        fieldWarnings: [{ kind: 'conflict', message: ordinary.message }],
        practiceWarnings: [{ eventId: 'event', message: practice.message }]
      })
      warnings.mock.mockImplementation(async () => [])
      expect(await info(router)).deep.includes({
        fieldWarnings: [],
        practiceWarnings: []
      })
    })
  })
  it('sends a game booked over another league’s, or outside the owners’ times, as the kinds an installed app reads, with their own messages', async () => {
    mock.method(events, 'readEventInfo', async () => ({
      id: 'game',
      eventKind: 'game'
    }))
    const bookedOver = {
      kind: 'bookedOver',
      otherRef: 'otherGame',
      message: 'Booked over Demo League A’s game: no free time was left.'
    }
    const outside = {
      kind: 'outsideOwnerTimes',
      otherRef: '',
      message: 'Outside Demo League A’s times for Diamond at Example Park.'
    }
    mock.method(fields, 'gameFieldWarnings', async () => [bookedOver, outside])
    await withQueryReplies([], async db => {
      expect(await info(eventInfoRoutes(db, media))).deep.includes({
        fieldWarnings: [
          { kind: 'conflict', message: bookedOver.message },
          { kind: 'outsideAvailability', message: outside.message }
        ],
        practiceWarnings: []
      })
    })
  })
  it('preserves team event info without querying game warnings', async () => {
    mock.method(events, 'readEventInfo', async () => ({
      id: 'event',
      eventKind: 'event',
      title: 'Practice'
    }))
    const warnings = mock.method(fields, 'gameFieldWarnings', async () => [])
    await withQueryReplies([], async db => {
      expect(await info(eventInfoRoutes(db, media))).deep.equals({
        id: 'event',
        eventKind: 'event',
        title: 'Practice'
      })
    })
    expect(warnings.mock.callCount()).equals(0)
  })
})
