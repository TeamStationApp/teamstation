import { expect } from 'chai'
import { describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

import { userIdOfGumbo } from '../../common/userId'
import type { Route } from './routes'
import {
  backFromScoringPlayer,
  savedScoringOrigin,
  scoringOriginHistory,
  showRoute,
  stepBackTo,
  useBrowserBack
} from './useAddressBar'

const settings = {
  name: 'player',
  userId: userIdOfGumbo(100),
  onTeam: 'tem_demo',
  tab: 'settings'
} as const
const stats = { ...settings, tab: 'stats' } as const
const chat = { name: 'conversation', conversationId: 'cnv_demo' } as const

/** Long enough for every queued step of jsdom's history to land. */
async function drained(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 50))
}

/** A game page, the scoring screen over it; answers the scoring entry's index. */
function openScoring(): number {
  showRoute({ name: 'home' })
  showRoute({ name: 'game', gameId: 'gam_demo' })
  showRoute({ name: 'scoreGame', gameId: 'gam_demo' })
  return scoringOriginHistory()
}

function indexNow(): unknown {
  return window.history.state?.tsRouteIndex
}

/** Runs `check` with the shell's own Back and Forward listener mounted. */
async function withBrowserBack(check: () => Promise<void>): Promise<void> {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const onRoute = (_route: Route): void => undefined
  function Host(): null {
    useBrowserBack(onRoute)
    return null
  }
  await act(async () => {
    root.render(React.createElement(Host))
  })
  try {
    await check()
  } finally {
    await act(async () => {
      root.unmount()
    })
    host.remove()
  }
}

/**
 * Runs `check` with a browser that drops every step: `steps` holds what was
 * asked of it, and `timers` the waits still running, by id.
 */
function withDroppedSteps(
  check: (
    steps: Array<number | undefined>,
    timers: Map<number, () => void>
  ) => void
): void {
  const realSet = window.setTimeout.bind(window)
  const realClear = window.clearTimeout.bind(window)
  const steps: Array<number | undefined> = []
  const timers = new Map<number, () => void>()
  let lastId = 0
  window.history.go = delta => {
    steps.push(delta)
  }
  window.setTimeout = ((run: () => void) => {
    timers.set(++lastId, run)
    return lastId
  }) as unknown as typeof window.setTimeout
  window.clearTimeout = ((id: number) => {
    timers.delete(id)
  }) as typeof window.clearTimeout
  try {
    check(steps, timers)
  } finally {
    // Ends a wait the check left running.
    window.dispatchEvent(new window.PopStateEvent('popstate'))
    window.setTimeout = realSet
    window.clearTimeout = realClear
    Reflect.deleteProperty(window.history, 'go')
  }
}

function showPage(persisted: boolean): void {
  window.dispatchEvent(
    new window.PageTransitionEvent('pageshow', { persisted })
  )
}

describe('the way back to scoring in the address bar', function () {
  beforeEach(function () {
    window.history.replaceState(null, '', '/')
  })

  it("keeps the scoring screen's index in the player's entry", function () {
    const origin = openScoring()
    showRoute(settings, false, origin)
    expect(window.history.state).deep.equals({
      tsRouteIndex: origin + 1,
      tsScoringOrigin: origin
    })
    expect(savedScoringOrigin(settings)).equals(origin)
    expect(savedScoringOrigin(stats)).equals(origin)
    expect(
      savedScoringOrigin({ ...settings, userId: userIdOfGumbo(200) })
    ).equals(undefined)
  })

  it("keeps it when the player's tab or filter corrects the entry", function () {
    const origin = openScoring()
    showRoute(settings, false, origin)
    showRoute(stats, true)
    expect(savedScoringOrigin(stats)).equals(origin)
    showRoute({ ...stats, year: 2026 }, true)
    expect(window.location.search).includes('year=2026')
    expect(savedScoringOrigin(stats)).equals(origin)
    expect(indexNow()).equals(origin + 1)
  })

  it('drops it when another page takes the entry, and never copies it to a new one', function () {
    const origin = openScoring()
    showRoute(settings, false, origin)
    showRoute({ ...settings, onTeam: 'tem_other' }, true)
    expect(window.history.state).deep.equals({ tsRouteIndex: origin + 1 })
    showRoute(settings, true, origin)
    expect(savedScoringOrigin(settings)).equals(origin)
    showRoute({ name: 'team', teamId: 'tem_demo' }, true)
    expect(window.history.state).deep.equals({ tsRouteIndex: origin + 1 })
    showRoute(settings, true, origin)
    showRoute(stats)
    expect(window.history.state).deep.equals({ tsRouteIndex: origin + 2 })
    expect(savedScoringOrigin(stats)).equals(undefined)
  })

  it('returns in one call through tabs that are entries of their own', async function () {
    const origin = openScoring()
    showRoute(settings)
    showRoute(stats)
    showRoute({ ...settings, tab: 'teams' })
    expect(indexNow()).equals(origin + 3)
    backFromScoringPlayer(origin)
    await drained()
    expect(indexNow()).equals(origin)
    expect(window.location.pathname).equals('/games/gam_demo/score')
  })

  it('finds no origin for a player opened by a link, and Back takes one step', async function () {
    openScoring()
    showRoute(settings)
    const player = scoringOriginHistory()
    expect(savedScoringOrigin(settings)).equals(undefined)
    backFromScoringPlayer(savedScoringOrigin(settings))
    await drained()
    expect(indexNow()).equals(player - 1)
  })

  it('takes one step when Back is pressed again while the first is landing', async function () {
    const origin = openScoring()
    showRoute(settings)
    backFromScoringPlayer(origin)
    // A turn later the first step has its target but has not moved yet, so
    // the second would pick a target of its own.
    window.setTimeout(() => {
      backFromScoringPlayer(origin)
    }, 0)
    await drained()
    expect(indexNow()).equals(origin)
    expect(window.location.pathname).equals('/games/gam_demo/score')
  })

  it('takes a step again once the last one has landed', async function () {
    const origin = openScoring()
    for (let visit = 0; visit < 2; visit++) {
      showRoute(settings, false, origin)
      expect(indexNow()).equals(origin + 1)
      backFromScoringPlayer(origin)
      await drained()
      expect(indexNow()).equals(origin)
    }
  })

  it('takes a step again on a page restored with no move to come', function () {
    const origin = openScoring()
    showRoute(settings, false, origin)
    withDroppedSteps((steps, timers) => {
      backFromScoringPlayer(origin)
      backFromScoringPlayer(origin)
      expect(steps).deep.equals([-1])
      showPage(true)
      expect(timers.size).equals(0)
      backFromScoringPlayer(origin)
      expect(steps).deep.equals([-1, -1])
    })
  })

  it('still waits for the step when an ordinary load shows the page', function () {
    const origin = openScoring()
    showRoute(settings, false, origin)
    withDroppedSteps((steps, timers) => {
      backFromScoringPlayer(origin)
      showPage(false)
      expect(timers.size).equals(1)
      backFromScoringPlayer(origin)
      expect(steps).deep.equals([-1])
    })
  })

  it('takes a step again after one the browser dropped', function () {
    const origin = openScoring()
    showRoute(settings, false, origin)
    withDroppedSteps((steps, timers) => {
      backFromScoringPlayer(origin)
      backFromScoringPlayer(origin)
      expect(steps).deep.equals([-1])
      expect(timers.size).equals(1)
      for (const run of [...timers.values()]) run()
      backFromScoringPlayer(origin)
      expect(steps).deep.equals([-1, -1])
    })
  })

  it('stops the wait when the step lands', function () {
    const origin = openScoring()
    showRoute(settings, false, origin)
    withDroppedSteps((_steps, timers) => {
      backFromScoringPlayer(origin)
      expect(timers.size).equals(1)
      window.dispatchEvent(new window.PopStateEvent('popstate'))
      expect(timers.size).equals(0)
    })
  })

  it('keeps it under a chat closed back to the player', async function () {
    await withBrowserBack(async () => {
      const origin = openScoring()
      showRoute(settings, false, origin)
      showRoute(chat)
      stepBackTo(settings)
      await drained()
      expect(indexNow()).equals(origin + 1)
      expect(savedScoringOrigin(settings)).equals(origin)
      backFromScoringPlayer(savedScoringOrigin(settings))
      await drained()
      expect(indexNow()).equals(origin)
      expect(window.location.pathname).equals('/games/gam_demo/score')
    })
  })

  it('drops it when a step back lands a different page on the entry', async function () {
    await withBrowserBack(async () => {
      const origin = openScoring()
      showRoute(settings, false, origin)
      showRoute(chat)
      stepBackTo({ name: 'team', teamId: 'tem_demo' })
      await drained()
      expect(window.location.pathname).equals('/teams/tem_demo')
      expect(window.history.state).deep.equals({ tsRouteIndex: origin + 1 })
    })
  })
})
