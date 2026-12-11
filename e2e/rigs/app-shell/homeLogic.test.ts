import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  aboutAtBat,
  type Box,
  contentInsets,
  currentAtBat,
  homeRunAtBat,
  insetProblems,
  nextAtBat,
  pitchEvents,
  readsBetween,
  readTiming,
  scoringPlay,
  showsInOrder
} from './homeLogic'

const box = (
  top: number,
  left: number,
  bottom: number,
  right: number
): Box => ({
  top,
  left,
  bottom,
  right
})

describe('Home card spacing', function () {
  it('measures from the padding edge to the children’s union', function () {
    expect(
      contentInsets({
        label: 'row',
        box: box(0, 0, 100, 300),
        children: [box(16, 16, 50, 100), box(20, 120, 84, 284)]
      })
    ).deep.equals([16, 16, 16, 16])
  })

  it('measures a bordered card inside its border, and skips empty children', function () {
    expect(
      contentInsets({
        label: 'card',
        box: box(0, 0, 102, 302),
        border: box(1, 1, 1, 1),
        children: [box(17, 17, 85, 285), box(40, 40, 40, 40)]
      })
    ).deep.equals([16, 16, 16, 16])
    expect(
      contentInsets({
        label: 'empty',
        box: box(0, 0, 10, 10),
        children: [box(5, 5, 5, 5)]
      })
    ).equals(undefined)
  })

  it('names each region that is off, padded or empty', function () {
    expect(
      insetProblems([
        {
          label: 'good',
          box: box(0, 0, 100, 100),
          children: [box(16.4, 16, 84, 84)],
          parentPadding: { top: 0, bottom: 0 }
        }
      ])
    ).deep.equals([])
    expect(
      insetProblems([
        {
          label: 'tight',
          box: box(0, 0, 100, 100),
          children: [box(12, 16, 84, 84)]
        },
        {
          label: 'padded',
          box: box(0, 0, 100, 100),
          children: [box(16, 16, 84, 84)],
          parentPadding: { top: 0, bottom: 8 }
        },
        { label: 'blank', box: box(0, 0, 100, 100), children: [] }
      ])
    ).deep.equals([
      'tight: 12.0/16.0/16.0/16.0',
      'padded: the list card adds outer padding',
      'blank: nothing inside to measure'
    ])
    expect(
      insetProblems(
        [
          {
            label: 'large',
            box: box(0, 0, 100, 100),
            children: [box(24, 24, 76, 76)]
          }
        ],
        24
      )
    ).deep.equals([])
  })
})

describe('Home list order', function () {
  it('passes names in order and fails one out of order or missing', function () {
    showsInOrder('North East South', ['North', 'East', 'South'])
    expect(() => {
      showsInOrder('North East South', ['East', 'North'])
    }).to.throw('North')
    expect(() => {
      showsInOrder('North East', ['North', 'Valley'])
    }).to.throw('Valley')
  })
})

describe('Home coalescing', function () {
  it('finds the next at-bat and the score the stored plays leave', function () {
    expect(nextAtBat([])).deep.equals({ count: 0, index: 0, away: 0, home: 0 })
    expect(
      nextAtBat([
        { gumbo: { about: { atBatIndex: 0 }, result: { awayScore: 1 } } },
        { gumbo: { about: { atBatIndex: 1 }, result: { homeScore: 2 } } },
        // A play of an earlier at-bat, sent again, changes nothing.
        { gumbo: { about: { atBatIndex: 0 }, result: { awayScore: 9 } } },
        { gumbo: {} }
      ])
    ).deep.equals({ count: 4, index: 2, away: 1, home: 2 })
  })

  it('times the reads after the first notice', function () {
    const reads = [
      { at: 9, path: '/live' },
      { at: 10.1, path: '/live' },
      { at: 10.2, path: '/other' },
      { at: 13.2, path: '/live' }
    ]
    const timed = readTiming(reads, '/live', 10)
    expect(timed.times).deep.equals([10.1, 13.2])
    expect(timed.lead).closeTo(100, 0.001)
    expect(timed.gaps[0]).closeTo(3100, 0.001)
    expect(readTiming(reads, '/live', undefined)).deep.equals({
      times: [],
      lead: undefined,
      gaps: []
    })
    expect(readTiming(reads, '/none', 10).lead).equals(undefined)
    expect(readsBetween(reads, 1, 4, '/live')).equals(2)
    expect(readsBetween(reads, 0, 1, '/other')).equals(0)
  })

  it('pitches a count, a foul at two strikes leaving it as it was', function () {
    const pitched = pitchEvents(['B', 'C', 'B', 'F', 'F', 'F'])
    expect([pitched.balls, pitched.strikes]).deep.equals([2, 2])
    expect(pitched.events).has.length(6)
    expect(pitched.events[5]).to.deep.include({
      index: 5,
      pitchNumber: 6,
      count: { balls: 2, strikes: 2, outs: 0 }
    })
    const hit = pitchEvents(['X'])
    expect([hit.balls, hit.strikes]).deep.equals([0, 0])
    expect((hit.events[0].details as { isInPlay: boolean }).isInPlay).equals(
      true
    )
  })

  it('builds the at-bat in progress, the home run and the scoring play', function () {
    const pitched = pitchEvents(['B'])
    expect(aboutAtBat(3)).deep.equals({
      atBatIndex: 3,
      inning: 1,
      halfInning: 'top',
      isTopInning: true,
      isComplete: false
    })
    expect(currentAtBat(3, pitched)).deep.equals({
      about: aboutAtBat(3),
      count: { balls: 1, strikes: 0, outs: 0 },
      playEvents: pitched.events
    })
    const run = homeRunAtBat(3, pitched, 4, 1)
    expect(run.about).deep.include({ isComplete: true, isScoringPlay: true })
    expect(run.result).deep.include({
      eventType: 'home_run',
      awayScore: 4,
      homeScore: 1
    })
    expect(scoringPlay(7, 2, 0)).deep.equals({
      about: {
        atBatIndex: 7,
        inning: 1,
        halfInning: 'top',
        isScoringPlay: true
      },
      count: { outs: 0 },
      result: {
        eventType: 'home_run',
        awayScore: 2,
        homeScore: 0,
        rbi: 1,
        description: 'Home run'
      }
    })
  })
})
