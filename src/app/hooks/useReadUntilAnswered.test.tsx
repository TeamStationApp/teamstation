import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { HttpError } from '../../common/errors'
import { SceneShownProvider } from '../components/sceneShown'
import type { RejoinClock } from '../player/liveRejoin'
import {
  type AppStateNow,
  type UntilAnswered,
  useReadUntilAnswered
} from './useReadUntilAnswered'

let root: Root | undefined

/** Timers that run only when a test says. */
function heldClock(): RejoinClock & {
  pending: () => number
  run: () => Promise<void>
} {
  const held = new Map<unknown, () => void>()
  let next = 0
  return {
    setTimeout: run => {
      held.set(++next, run)
      return next
    },
    clearTimeout: id => {
      held.delete(id)
    },
    pending: () => held.size,
    run: async () => {
      const runs = [...held.values()]
      held.clear()
      await act(async () => {
        for (const run of runs) run()
      })
    }
  }
}

function fakeAppState(currentState?: string): AppStateNow & {
  turn: (state: string) => void
  listening: () => number
} {
  const listeners = new Set<(state: string) => void>()
  return {
    currentState,
    addEventListener: (_type, listener) => {
      listeners.add(listener)
      return {
        remove: () => {
          listeners.delete(listener)
        }
      }
    },
    turn: state => {
      for (const listener of listeners) listener(state)
    },
    listening: () => listeners.size
  }
}

interface Shown {
  read: () => Promise<void>
  clock: RejoinClock
  appState?: AppStateNow
}

let given: UntilAnswered

function Reader({ read, clock, appState }: Shown): null {
  given = useReadUntilAnswered(read, { clock, appState, random: () => 0 })
  return null
}

async function show({
  scene = true,
  ...props
}: Shown & { scene?: boolean }): Promise<void> {
  root ??= createRoot(document.createElement('div'))
  await act(async () => {
    root!.render(
      <SceneShownProvider value={scene}>
        <Reader {...props} />
      </SceneShownProvider>
    )
  })
}

async function leave(): Promise<void> {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
}

const offline = async (): Promise<void> => {
  throw new HttpError('offline', 'Cannot reach TeamStation.')
}

describe('a screen’s read made again until one is answered', function () {
  afterEach(leave)

  it('U7 retries the latest read, hands back a new function only for a new read, and clears its timer as it goes', async function () {
    const clock = heldClock()
    const appState = fakeAppState('active')
    await show({ read: offline, clock, appState })
    const first = given
    await show({ read: offline, clock, appState })
    expect(given.read).equals(first.read)
    expect(given.failed).equals(first.failed)

    await given.read()
    expect(clock.pending()).equals(1)
    let reads = 0
    const later = async (): Promise<void> => {
      reads++
      if (reads === 1) await offline()
    }
    await show({ read: later, clock, appState })
    expect(given.read).not.equals(first.read)
    expect(given.failed).equals(first.failed)
    await clock.run()
    expect(reads).equals(1)
    await clock.run()
    expect(reads).equals(2)
    expect(clock.pending()).equals(0)

    given.failed(new HttpError('offline', 'Cannot reach TeamStation.'))
    expect(clock.pending()).equals(1)
    await leave()
    expect(clock.pending()).equals(0)
    expect(appState.listening()).equals(0)
  })

  it('U8 asks nothing while covered or in the background, and goes on once both are back', async function () {
    const clock = heldClock()
    const appState = fakeAppState()
    const props = { read: offline, clock, appState }
    // One that does not say what it is now counts as in front.
    await show(props)
    await given.read()
    expect(clock.pending()).equals(1)

    appState.turn('inactive')
    expect(clock.pending(), 'inactive stops nothing').equals(1)
    appState.turn('background')
    expect(clock.pending()).equals(0)
    await show({ ...props, scene: false })
    appState.turn('active')
    expect(clock.pending(), 'still covered').equals(0)
    appState.turn('background')
    await show({ ...props, scene: true })
    expect(clock.pending(), 'still in the background').equals(0)
    appState.turn('active')
    expect(clock.pending()).equals(1)
  })

  it('U8 waits when it opens in the background', async function () {
    const clock = heldClock()
    const appState = fakeAppState('background')
    await show({ read: offline, clock, appState })
    await given.read()
    expect(clock.pending()).equals(0)
    appState.turn('active')
    expect(clock.pending()).equals(1)
  })
})
