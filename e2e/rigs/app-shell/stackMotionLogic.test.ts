import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  appInFront,
  darkAt,
  EDGE_OUT_AND_BACK,
  falling,
  flatten,
  heldCheckFailed,
  layoutProblems,
  longestMotion,
  of,
  pushProblems,
  rising,
  type Sample,
  stripDifference,
  stripTop,
  topOf
} from './stackMotionLogic'

const sample = (role: string, x: number, key = 'k', y = 0): Sample => ({
  t: 0,
  key,
  role,
  x,
  y
})

describe('stackMotionLogic', function () {
  it('picks samples by role and reads monotony', function () {
    const samples = [sample('incoming', 3), sample('outgoing', 1)]
    expect(of(samples, 'incoming')).deep.equals([samples[0]])
    expect(falling([5, 5, 2])).equals(true)
    expect(falling([1, 2])).equals(false)
    expect(rising([1, 1, 4])).equals(true)
    expect(rising([4, 1])).equals(false)
    expect(falling([])).equals(true)
  })

  it('reads a held check’s words', function () {
    expect(heldCheckFailed(undefined)).equals(false)
    expect(heldCheckFailed('wide nav on top=true')).equals(false)
    expect(heldCheckFailed('wide nav on top=false')).equals(true)
    expect(heldCheckFailed('wide nav missing')).equals(true)
  })

  it('passes a push from the right edge with its parallax', function () {
    const push = [
      sample('incoming', 380),
      sample('outgoing', -20),
      sample('incoming', 200),
      sample('outgoing', -80),
      sample('incoming', 0),
      sample('outgoing', -118)
    ]
    expect(pushProblems(push)).deep.equals([])
  })

  it('names what is wrong with a push', function () {
    const problems = pushProblems([
      sample('incoming', 100),
      sample('incoming', 200),
      sample('outgoing', -60)
    ])
    expect(problems).length(3)
    expect(problems[0]).includes('does not slide left')
    expect(problems[1]).equals('incoming starts at 100')
    expect(problems[2]).equals('outgoing reaches -60')
    expect(pushProblems([sample('outgoing', -140)])).length(3)
  })

  it('holds the layouts still while what is under the pills slides', function () {
    expect(
      layoutProblems([
        sample('', 0, 'watch'),
        sample('', 0, 'sections'),
        sample('incoming', 40, '')
      ])
    ).deep.equals([])
    expect(
      layoutProblems([sample('', 12, 'watch'), sample('incoming', 0, '')])
    ).deep.equals([
      'the layouts stay where they are',
      'what is under the pills slides'
    ])
    expect(layoutProblems([])).length(2)
  })

  it('reads a strip’s top', function () {
    expect(stripTop('0,312 402x44')).equals(312)
  })

  it('flattens a hierarchy and finds a text’s top', function () {
    const tree = {
      text: 'root',
      children: [
        { text: 'Stats' },
        {
          children: [
            { text: 'Stats', bounds: { x: 0, y: 220, width: 10, height: 5 } }
          ]
        }
      ]
    }
    const nodes = flatten(tree)
    expect(nodes).length(4)
    expect(topOf(nodes, 'Stats')).equals(220)
    expect(topOf(nodes, 'Videos')).equals(undefined)
  })

  it('tells the app in front by its ids or what only it shows', function () {
    const app = 'app.teamstation.develop'
    expect(appInFront([{ id: `${app}:id/root` }], app, 'Your Home')).equals(
      true
    )
    expect(appInFront([{ text: 'Your Home' }], app, 'Your Home')).equals(true)
    expect(
      appInFront(
        [{ id: 'com.android.launcher:id/workspace' }, { text: 'Clock' }],
        app,
        'Your Home'
      )
    ).equals(false)
  })

  it('draws the cancelled back gesture out and back to the edge', function () {
    const xs = EDGE_OUT_AND_BACK.map(point => parseFloat(point))
    expect(xs[0]).lessThan(1)
    expect(Math.max(...xs)).equals(33)
    expect(xs.at(-1)).lessThan(1)
    expect(EDGE_OUT_AND_BACK.every(point => point.endsWith('%, 50%'))).equals(
      true
    )
  })

  it('measures motion over frames', function () {
    const strip = (value: number): { data: Uint8Array } => ({
      data: new Uint8Array(4).fill(value)
    })
    expect(stripDifference(strip(10), strip(30))).equals(20)
    expect(stripDifference({ data: new Uint8Array() }, strip(1))).equals(0)
    // A cut: one change. A move: three running.
    expect(
      longestMotion(
        [strip(0), strip(0), strip(90), strip(90)],
        [0, 0.017, 0.033, 0.05]
      )
    ).equals(1)
    expect(
      longestMotion(
        [strip(0), strip(30), strip(60), strip(90), strip(90)],
        [0, 0.017, 0.033, 0.05, 0.067]
      )
    ).equals(3)
    expect(longestMotion([], [])).equals(0)
    expect(() => longestMotion([strip(0)], [])).throws(
      '1 frames read at 0 times'
    )
  })

  it('tells a move from changes the screen stood still between', function () {
    const film = [0, 30, 60, 90].map(value => ({
      data: new Uint8Array(4).fill(value)
    }))
    // A page cut in, then its data, then its pictures: no frame is filmed
    // while nothing changes.
    expect(longestMotion(film, [1, 3.2, 4.3, 6])).equals(1)
    // An Android phone's slide, after the page stood still for two seconds.
    expect(longestMotion(film, [1, 3.2, 3.267, 3.334])).equals(3)
    // A cut, and a move that begins well after it.
    expect(longestMotion(film, [1, 1.017, 2.5, 2.517])).equals(2)
  })

  it('finds a dark pixel by its share of the picture', function () {
    const width = 2
    const height = 2
    const rgb = new Uint8Array(width * height * 3).fill(255)
    // The bottom right pixel is dark.
    rgb.set([10, 10, 10], (1 * width + 1) * 3)
    expect(darkAt(rgb, width, height, 0.85, 0.925)).equals(true)
    expect(darkAt(rgb, width, height, 0, 0)).equals(false)
    expect(darkAt(rgb, width, height, 1, 1)).equals(true)
  })
})
