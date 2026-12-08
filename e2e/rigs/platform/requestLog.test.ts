import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  between,
  gameWrites,
  type LoggedRequest,
  merged,
  otherScheduleRead,
  quietFor,
  requestRows,
  rosterAdds,
  teamGameReads,
  underPrefix,
  writeOrder
} from './requestLog'

const get = (at: number, path: string, query?: string): LoggedRequest => ({
  at,
  method: 'GET',
  path,
  ...(query == null ? {} : { query })
})

describe('requestLog', function () {
  describe('requestRows', function () {
    it('reads the control route’s rows, splitting a query off the path', function () {
      expect(
        requestRows({
          requests: [
            { at: 1, method: 'GET', path: '/api/v1/events?when=past' },
            { at: 2, method: 'GET', path: '/api/v1/teams/t1' },
            { at: 3, method: 'GET', path: '/api/v1/events', query: 'when=all' }
          ]
        })
      ).deep.equals([
        get(1, '/api/v1/events', 'when=past'),
        get(2, '/api/v1/teams/t1'),
        get(3, '/api/v1/events', 'when=all')
      ])
    })

    it('refuses a reply with no rows, or a row that is not one', function () {
      expect(() => requestRows({})).to.throw('has no requests')
      expect(() => requestRows(null)).to.throw('has no requests')
      expect(() => requestRows({ requests: [{ at: 'x' }] })).to.throw(
        'is not one'
      )
    })
  })

  describe('the window and the prefix', function () {
    const rows = [
      get(30, '/api/v1/games/g1'),
      get(10, '/api/v1/teams/t1/games'),
      get(20, '/api/v1/events')
    ]

    it('keeps the rows inside the window, its edges included, in entry order', function () {
      expect(between(rows, 10, 20).map(row => row.at)).deep.equals([10, 20])
      expect(between(rows, 15).map(row => row.at)).deep.equals([20, 30])
    })

    it('leaves a row outside it out', function () {
      expect(between(rows, 31)).deep.equals([])
    })

    it('keeps the rows under a path prefix, in entry order', function () {
      expect(underPrefix(rows, '/api/v1/teams').map(row => row.at)).deep.equals(
        [10]
      )
      expect(underPrefix(rows, '/api/v1/').map(row => row.at)).deep.equals([
        30, 10, 20
      ])
    })

    it('measures how long the log has been quiet', function () {
      expect(quietFor(rows, 100)).equals(70)
      expect(quietFor([], 100)).equals(Infinity)
    })
  })

  describe('otherScheduleRead', function () {
    it('takes a team’s games or videos, and a videos read, as another schedule read', function () {
      expect(otherScheduleRead(get(1, '/api/v1/teams/t1/games'))).equals(true)
      expect(otherScheduleRead(get(1, '/api/v1/teams/t1/videos'))).equals(true)
      expect(otherScheduleRead(get(1, '/api/v1/videos'))).equals(true)
      expect(otherScheduleRead(get(1, '/api/v1/videos/v1'))).equals(true)
    })

    it('leaves out a still, a write, and Upcoming’s own events read', function () {
      expect(
        otherScheduleRead(get(1, '/api/v1/videos/v1/stills/150.jpg'))
      ).equals(false)
      expect(
        otherScheduleRead({
          at: 1,
          method: 'POST',
          path: '/api/v1/teams/t1/games'
        })
      ).equals(false)
      expect(
        otherScheduleRead(get(1, '/api/v1/events', 'when=upcoming'))
      ).equals(false)
      expect(otherScheduleRead(get(1, '/api/v1/teams/t1'))).equals(false)
    })

    it('judges an events read by its query only when the log carries one', function () {
      expect(otherScheduleRead(get(1, '/api/v1/events', 'when=past'))).equals(
        true
      )
      expect(otherScheduleRead(get(1, '/api/v1/events', ''))).equals(true)
      expect(
        otherScheduleRead(get(1, '/api/v1/events', 'when=upcoming&hasVideo=1'))
      ).equals(true)
      expect(otherScheduleRead(get(1, '/api/v1/events', 'division=s1'))).equals(
        false
      )
      expect(otherScheduleRead(get(1, '/api/v1/events'))).equals(false)
    })
  })

  describe('teamGameReads', function () {
    it('finds the reads of one team’s games or schedule', function () {
      const rows = [
        get(1, '/api/v1/teams/t2/games'),
        get(2, '/api/v1/teams/t1/games'),
        get(3, '/api/v1/teams/t2'),
        { at: 4, method: 'POST', path: '/api/v1/teams/t2/schedule' }
      ]
      expect(teamGameReads(rows, 't2').map(row => row.at)).deep.equals([1])
    })
  })

  describe('the order of the queued writes', function () {
    const rows: LoggedRequest[] = [
      { at: 5, method: 'POST', path: '/api/v1/games/g1/swap-sides' },
      { at: 1, method: 'POST', path: '/api/v1/games/g1/events' },
      { at: 9, method: 'PUT', path: '/api/v1/games/g1/events' },
      { at: 7, method: 'POST', path: '/api/v1/games/g1/lineups' },
      { at: 2, method: 'POST', path: '/api/v1/games/g2/events' },
      get(3, '/api/v1/games/g1/events'),
      { at: 8, method: 'POST', path: '/api/v1/teams/t1/roster-players' }
    ]

    it('lists the game’s writes in arrival order, each a pitch, a swap or other', function () {
      expect(gameWrites(rows, 'g1').map(row => [row.at, row.kind])).deep.equals(
        [
          [1, 'pitch'],
          [5, 'swap'],
          [7, 'other'],
          [9, 'pitch']
        ]
      )
    })

    it('merges repeats', function () {
      expect(merged(['pitch', 'pitch', 'swap', 'swap', 'pitch'])).deep.equals([
        'pitch',
        'swap',
        'pitch'
      ])
    })

    it('passes arrivals in the order entered, with pitches after the last swap', function () {
      const order = writeOrder(
        ['pitch', 'swap', 'pitch', 'swap', 'pitch'],
        ['pitch', 'pitch', 'swap', 'pitch', 'swap', 'pitch', 'pitch']
      )
      expect(order.ok).equals(true)
      expect(order.detail).includes('after it: pitch')
    })

    it('fails arrivals out of order, a swap missing, or nothing entered', function () {
      expect(
        writeOrder(
          ['pitch', 'swap', 'pitch', 'swap'],
          ['swap', 'pitch', 'swap']
        ).ok
      ).equals(false)
      expect(writeOrder(['pitch', 'swap'], ['pitch']).ok).equals(false)
      expect(writeOrder(['pitch'], ['pitch']).ok).equals(false)
      expect(writeOrder(['pitch', 'swap'], ['pitch', 'swap']).detail).includes(
        'after it: nothing'
      )
    })

    it('finds the roster adds to a team', function () {
      expect(rosterAdds(rows, 't1').map(row => row.at)).deep.equals([8])
      expect(rosterAdds(rows, 't2')).deep.equals([])
    })
  })
})
