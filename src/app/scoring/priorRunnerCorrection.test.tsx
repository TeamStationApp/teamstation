import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import { expectCrosses, pass } from '../../test/easedIn'
import { mount, preferMotion, settle, unmount } from '../../test/gameFormDom'
import { endModalAnimations } from '../../test/heldSheets'
import { steadily } from '../../test/steadyClock'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { useMotionPreference } from '../components/useMotionPreference'
import { GameRosterHeader } from './GameRosterHeader'
import { PriorRunnerOverlay } from './priorRunnerCorrection'

let show: (next: { notice?: string; asks?: boolean }) => void
const did: string[] = []

function Field(): React.ReactElement {
  const [{ notice, asks = false }, set] = React.useState<{
    notice?: string
    asks?: boolean
  }>({})
  show = set
  useMotionPreference()
  return (
    <ModalPresenceProvider presence={presence}>
      <PriorRunnerOverlay
        notice={notice ?? null}
        dismiss={() => did.push('dismiss')}
        confirm={asks ? () => did.push('confirm') : undefined}
        cancel={() => did.push('cancel')}
      />
    </ModalPresenceProvider>
  )
}
const presence = createModalPresence(1000)

const to = async (next: { notice?: string; asks?: boolean }): Promise<void> => {
  await act(async () => {
    show(next)
  })
}
const text = (): string => document.body.textContent ?? ''
const alerts = (): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>('[role="alert"]')].filter(
    node => node.closest('[aria-hidden="true"]') == null
  )

describe('the prior-play runner’s notice and question', function () {
  let restore: () => void
  afterEach(async function () {
    await unmount()
    restore()
    did.length = 0
  })

  for (const reduced of [false, true])
    it(`fades the notice in and out in its place, drawn as it last was${reduced ? ', with Reduce Motion too' : ''}`, async function () {
      restore = preferMotion(reduced)
      await mount(<Field />)
      expect(alerts()).deep.equals([])
      await to({ notice: 'Sent back to 1st.' })
      expect(alerts()[0].getAttribute('aria-label')).equals('Sent back to 1st.')
      await settle(250)
      await act(async () => {
        alerts()[0].click()
      })
      expect(did).deep.equals(['dismiss'])
      await to({ notice: 'Sent back to 2nd.' })
      expect(text(), 'the old words over the new').includes('to 1st.')
      expect(alerts()[0].getAttribute('aria-label')).equals('Sent back to 2nd.')
      await settle(250)
      expect(text()).equals('Sent back to 2nd.')
      await to({})
      expect(alerts(), 'takes no more taps').deep.equals([])
      await settle(400)
      expect(text()).equals('')
    })

  it('slides the question down after its answer', async function () {
    restore = preferMotion(false)
    await mount(<Field />)
    await to({ asks: true })
    expect(text()).includes('Yes, send back runner')
    await to({ notice: 'Sent back to 1st.' })
    expect(text(), 'both are drawn').includes('Yes, send back runner')
    expect(text()).includes('Sent back to 1st.')
    await act(async () => {
      endModalAnimations()
    })
    expect(text()).not.includes('Yes, send back runner')
  })

  it(
    'eases the Game roster information button’s press both ways',
    steadily(async () => {
      restore = preferMotion(false)
      await mount(<GameRosterHeader information />)
      const button = document.querySelector<HTMLElement>(
        '[aria-label="Game roster information"]'
      )!
      const send =
        (type: string): (() => Promise<void>) =>
        async () => {
          await act(async () => {
            button.dispatchEvent(
              new window.MouseEvent(type, { bubbles: true, button: 0 })
            )
          })
          // A press shows once it is not the start of a scroll.
          if (type === 'mousedown') await pass(50)
        }
      const opacity = (): string => button.style.opacity
      await expectCrosses(opacity, send('mousedown'))
      expect(Number(opacity())).closeTo(0.6, 0.001)
      await expectCrosses(opacity, send('mouseup'))
      expect(opacity()).equals('1')
    })
  )

  it('slides the coach’s Game roster information down on Done', async function () {
    restore = preferMotion(false)
    await mount(
      <ModalPresenceProvider presence={createModalPresence(1000)}>
        <GameRosterHeader information />
      </ModalPresenceProvider>
    )
    const press = async (label: string): Promise<void> => {
      await act(async () => {
        document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click()
      })
    }
    await press('Game roster information')
    expect(text()).includes('Toggle a player off')
    await press('Done')
    expect(text()).includes('Toggle a player off')
    await act(async () => {
      endModalAnimations()
    })
    expect(text()).not.includes('Toggle a player off')
  })
})
