import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  navTab,
  navTabCss,
  navTabId,
  navTabOpen,
  navTabSelected
} from './navTab'

/** A device that records each command, and fails `assertVisible` when `fails`. */
function device(fails = false): {
  m: Parameters<typeof navTab>[0]
  steps: unknown[]
} {
  const steps: unknown[] = []
  return {
    steps,
    m: {
      tapOn: async selector => steps.push(['tapOn', selector]),
      assertVisible: async selector => {
        steps.push(['assertVisible', selector])
        if (fails) throw new Error('not visible')
      }
    }
  }
}

describe('navTab', function () {
  it('selects a tab on the web by the test id the app gives it', function () {
    expect(navTabId('schedule')).equals('tab-schedule')
    expect(navTabCss('schedule')).equals('[data-testid="tab-schedule"]')
  })

  it('waits until the tab reads as selected', async function () {
    const { m, steps } = device()
    await navTabSelected(m, 'chat')
    expect(steps).deep.equals([
      ['assertVisible', { id: 'tab-chat', selected: true, timeout: 15000 }]
    ])
  })

  it('taps the tab, then waits until it reads as selected', async function () {
    const { m, steps } = device()
    await navTab(m, 'videos')
    expect(steps).deep.equals([
      ['tapOn', { id: 'tab-videos' }],
      ['assertVisible', { id: 'tab-videos', selected: true, timeout: 15000 }]
    ])
  })

  it('fails when the tapped tab never reads as selected', async function () {
    const { m } = device(true)
    const failed = await navTab(m, 'home').then(
      () => false,
      () => true
    )
    expect(failed).equals(true)
  })

  it('passes no surface and waits for selection, as before', async function () {
    const { m, steps } = device()
    await navTab(m, 'home')
    expect(steps).deep.equals([
      ['tapOn', { id: 'tab-home' }],
      ['assertVisible', { id: 'tab-home', selected: true, timeout: 15000 }]
    ])
  })
})

describe('navTabOpen', function () {
  it("on the iPhone app waits for the tab's root text", async function () {
    const { m, steps } = device()
    await navTabOpen(m, 'home', 'ios-app')
    await navTabOpen(m, 'schedule', 'ios-app')
    expect(steps).deep.equals([
      ['assertVisible', { text: '^Your Home$', timeout: 15000 }],
      ['assertVisible', { text: '^Upcoming$', timeout: 15000 }]
    ])
  })

  it('elsewhere waits until the tab reads as selected', async function () {
    const { m, steps } = device()
    await navTabOpen(m, 'home', 'android-app')
    await navTabOpen(m, 'schedule')
    expect(steps).deep.equals([
      ['assertVisible', { id: 'tab-home', selected: true, timeout: 15000 }],
      ['assertVisible', { id: 'tab-schedule', selected: true, timeout: 15000 }]
    ])
  })

  it('on the iPhone app falls back to selection for a tab with no root text', async function () {
    const { m, steps } = device()
    await navTabOpen(m, 'videos', 'ios-app')
    expect(steps).deep.equals([
      ['assertVisible', { id: 'tab-videos', selected: true, timeout: 15000 }]
    ])
  })

  it('taps, then waits by the surface', async function () {
    const { m, steps } = device()
    await navTab(m, 'schedule', 'ios-app')
    expect(steps).deep.equals([
      ['tapOn', { id: 'tab-schedule' }],
      ['assertVisible', { text: '^Upcoming$', timeout: 15000 }]
    ])
  })
})
