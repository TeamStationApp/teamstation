import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { TeamStationClient } from '../../common/api'
import type { GameClock } from '../../common/wallTimeline'
import type { Schedule } from '../scoreboard/scoreboardSocket'
import {
  forgetGameClocks,
  gameClockEntries,
  heldGameClock,
  useGameClock
} from './gameClock'
import { WALL_POLL_MS } from './scoreboardOverlay/useWallTimeline'

const ZERO = 1_791_800_000_000

let root: Root | undefined
let host: HTMLElement | undefined

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host?.remove()
  host = undefined
})

async function render(element: React.ReactElement): Promise<void> {
  if (root == null) {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root?.render(element)
  })
}

function live(throughMs: number): GameClock {
  return {
    zeroMs: ZERO,
    firstPictureMs: ZERO,
    angles: [
      {
        videoId: 'cam',
        label: 'cam',
        spans: [[ZERO, ZERO + throughMs]],
        source: 'sei',
        confidence: 'frame',
        live: true,
        throughMs,
        unplaceable: false
      }
    ],
    live: true
  }
}

describe('a covered screen’s game clock', function () {
  it('stops polling while it stands down, keeps the clock it had, and carries on from its cursors when shown', async function () {
    const asked: Array<string | null> = []
    const answers = [live(4000), live(9000)]
    const client = {
      gameClock: async (
        _gameId: string,
        after?: ReadonlyMap<string, number>
      ) => {
        asked.push(
          after == null
            ? null
            : [...after].map(([id, ms]) => `${id}:${ms}`).join(',')
        )
        const answer = answers.shift()
        if (answer == null) throw new Error('no more')
        return answer
      }
    } as unknown as TeamStationClient
    let queue: Array<{ run: () => void; ms: number }> = []
    const schedule: Schedule = (run, ms) => {
      const timer = { run, ms }
      queue.push(timer)
      return () => {
        queue = queue.filter(one => one !== timer)
      }
    }
    const fire = async (ms?: number): Promise<void> => {
      const due = queue.filter(one => ms == null || one.ms === ms)
      queue = queue.filter(one => !due.includes(one))
      await act(async () => {
        for (const one of due) one.run()
        for (let i = 0; i < 5; i += 1) await Promise.resolve()
      })
    }
    const settle = async (): Promise<void> => {
      await fire(Number.NaN)
    }
    const seen: Array<GameClock | null> = []
    function Probe(props: { standDown: boolean }): null {
      seen.push(
        useGameClock(client, 'g-cover', {
          standDown: props.standDown,
          schedule
        })
      )
      return null
    }

    await render(<Probe standDown={false} />)
    await settle()
    expect(asked).deep.equals([null])
    const first = seen.at(-1)
    expect(first?.angles[0].throughMs).equals(4000)

    // Covered: the poll that comes due asks nothing, and the clock stays.
    await render(<Probe standDown />)
    await fire(WALL_POLL_MS)
    expect(asked).deep.equals([null])
    expect(seen.at(-1)).equals(first)

    // Shown again: from the cursor it had, not a whole read.
    await render(<Probe standDown={false} />)
    await settle()
    expect(asked).deep.equals([null, 'cam:4000'])
    expect(seen.at(-1)?.angles[0].spans).deep.equals([[ZERO, ZERO + 9000]])
    // Never back to no clock on the way.
    expect(seen.slice(seen.indexOf(first ?? null)).includes(null)).equals(false)

    await act(async () => {
      root?.unmount()
    })
    root = undefined
    await fire()
    expect(heldGameClock('g-cover')).equals(null)
    expect(gameClockEntries()).equals(0)
  })

  it('renders the player that takes a kept clock over once, with no read', async function () {
    let calls = 0
    const recorded: GameClock = { ...live(4000), live: false }
    recorded.angles = [{ ...recorded.angles[0], live: false }]
    const client = {
      gameClock: async () => {
        calls += 1
        return recorded
      }
    } as unknown as TeamStationClient
    const schedule: Schedule = () => () => undefined
    const renders = { card: 0, grid: 0 }
    function Player(props: { name: 'card' | 'grid' }): null {
      renders[props.name] += 1
      useGameClock(client, 'g-hand', { schedule })
      return null
    }
    await render(<Player key="card" name="card" />)
    await act(async () => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve()
    })
    expect(calls).equals(1)
    // One commit: the card leaves and the grid takes the clock it kept.
    await render(<Player key="grid" name="grid" />)
    expect(renders.grid).equals(1)
    expect(calls).equals(1)
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    forgetGameClocks()
    expect(gameClockEntries()).equals(0)
  })
})
