import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import {
  find,
  layOutAll,
  mount,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { endModalAnimations } from '../../test/heldSheets'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import type { HeldControl } from '../sync/useOffline'
import {
  HELD_GAME_CONSEQUENCE,
  HELD_TEAM_CONSEQUENCE,
  HeldGameNotice,
  TRY_AGAIN,
  USE_SERVER_COPY
} from './HeldGameNotice'

const held = (calls: string[]): HeldControl => ({
  state: 'dead',
  text: 'Not sent: Only staff.',
  discard: async () => {
    calls.push('discard')
    return true
  },
  retry: async () => {
    calls.push('retry')
  }
})

describe('the held notice', () => {
  afterEach(async () => {
    await unmount()
  })

  it("says a game's cost by default, and carries the id it is given on its button", async () => {
    const calls: string[] = []
    const settled: boolean[] = []
    await mount(
      <HeldGameNotice
        held={held(calls)}
        testID="heldGameNotice"
        onSettled={arrived => settled.push(arrived)}
      >
        <span>Not sent: Only staff.</span>
      </HeldGameNotice>
    )
    const button = document.querySelector('[data-testid="heldGameNotice"]')!
    expect(button.getAttribute('aria-label')).equals('Unsent changes')
    await press('Unsent changes')
    expect(text()).includes(HELD_GAME_CONSEQUENCE)
    expect(find(TRY_AGAIN)).not.equals(undefined)
    await press(USE_SERVER_COPY)
    expect(calls).deep.equals(['discard'])
    expect(settled).deep.equals([true])
  })

  it('says the cost it is given: a team’s', async () => {
    const calls: string[] = []
    await mount(
      <HeldGameNotice
        held={held(calls)}
        consequence={HELD_TEAM_CONSEQUENCE}
        onSettled={() => undefined}
      >
        <span>held</span>
      </HeldGameNotice>
    )
    await press('Unsent changes')
    expect(text()).includes(HELD_TEAM_CONSEQUENCE)
    expect(text()).not.includes(HELD_GAME_CONSEQUENCE)
    await press(TRY_AGAIN)
    expect(calls).deep.equals(['retry'])
  })

  it('has its sheet slide down before it goes, saying when, and answer nothing meanwhile', async () => {
    const calls: string[] = []
    const drawn: boolean[] = []
    await mount(
      <ModalPresenceProvider presence={createModalPresence(1000)}>
        <HeldGameNotice
          held={held(calls)}
          onSettled={() => undefined}
          onSheetChange={now => drawn.push(now)}
        >
          <span>held</span>
        </HeldGameNotice>
      </ModalPresenceProvider>
    )
    await press('Unsent changes')
    expect(drawn).deep.equals([true])
    await press('Cancel')
    expect(text()).includes(HELD_GAME_CONSEQUENCE)
    expect(drawn).deep.equals([true])
    await press(USE_SERVER_COPY)
    expect(calls).deep.equals([])
    await act(async () => {
      endModalAnimations()
    })
    expect(text()).not.includes(HELD_GAME_CONSEQUENCE)
    expect(drawn).deep.equals([true, false])
  })

  it('eases a refusal in, swaps its words, and out as it is tried again', async () => {
    const restore = preferMotion(false)
    try {
      let refusal: string | undefined = 'No signal'
      await mount(
        <HeldGameNotice
          held={{
            state: 'dead',
            text: 'Not sent',
            discard: async () => true,
            retry: async () => {
              if (refusal != null) throw new Error(refusal)
              await new Promise(resolve => setTimeout(resolve, 1000))
            }
          }}
          onSettled={() => undefined}
        >
          <span>held</span>
        </HeldGameNotice>
      )
      await press('Unsent changes')
      const alerts = (): string[] =>
        [...document.querySelectorAll('[role="alert"]')]
          .filter(node => node.closest('[aria-hidden="true"]') == null)
          .map(node => node.textContent ?? '')
      await press(TRY_AGAIN)
      expect(alerts()).deep.equals(['No signal'])
      refusal = 'Only staff'
      await press(TRY_AGAIN)
      expect(alerts()).deep.equals(['Only staff'])
      await layOutAll()
      await settle(300)
      refusal = undefined
      await act(async () => {
        find(TRY_AGAIN)!.click()
      })
      expect(alerts(), 'hidden at once').deep.equals([])
      expect(text(), 'drawn as it goes').includes('Only staff')
      await settle(300)
      expect(text()).not.includes('Only staff')
    } finally {
      restore()
    }
  })
})
