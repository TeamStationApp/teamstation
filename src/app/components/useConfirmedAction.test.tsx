import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import { mount, preferMotion, settle, unmount } from '../../test/gameFormDom'
import { endModalAnimations } from '../../test/heldSheets'
import { HeldSheet } from '../scoring/useHeldSheet'
import { createModalPresence, ModalPresenceProvider } from './modalPresence'
import { useConfirmedAction } from './useConfirmedAction'

let open: (run: () => void | Promise<void>) => void
const owner = {}

function Screen(): React.ReactElement {
  const confirming = useConfirmedAction(owner, 'plan')
  open = run => {
    confirming.open({
      title: 'Clear the plan?',
      detail: 'Every cell is emptied.',
      label: 'Clear',
      testID: 'Confirm',
      run
    })
  }
  return <HeldSheet>{confirming.sheet}</HeldSheet>
}

const text = (): string => document.body.textContent ?? ''
const draw = async (): Promise<void> => {
  await mount(
    <ModalPresenceProvider presence={createModalPresence(1000)}>
      <Screen />
    </ModalPresenceProvider>
  )
}
const ask = async (run: () => void | Promise<void>): Promise<void> => {
  await act(async () => {
    open(run)
  })
}
const press = async (label: string): Promise<void> => {
  await act(async () => {
    ;[...document.querySelectorAll<HTMLElement>('[role="button"]')]
      .find(node => node.textContent === label)!
      .click()
  })
}
/** The names of the animations the modal plays. */
const plays = (): number =>
  [...document.querySelectorAll<HTMLElement>('*')].filter(
    node => getComputedStyle(node).animationName !== ''
  ).length

describe('a held sheet of a confirmed action', function () {
  let restore: () => void
  afterEach(async function () {
    await unmount()
    restore()
  })

  for (const reduced of [false, true])
    it(`leaves as it came and acts once${reduced ? ', with Reduce Motion too' : ''}`, async function () {
      restore = preferMotion(reduced)
      await draw()
      let ran = 0
      await ask(async () => {
        ran++
      })
      expect(text()).includes('Clear the plan?')
      expect(plays()).greaterThan(0)
      await press('Clear')
      expect(ran).equals(1)
      expect(text(), 'drawn as it goes').includes('Clear the plan?')
      await act(async () => {
        for (const button of document.querySelectorAll<HTMLElement>(
          '[role="button"]'
        ))
          button.click()
      })
      expect(ran, 'answered once').equals(1)
      await act(async () => {
        endModalAnimations()
      })
      expect(text()).equals('')
      await ask(async () => undefined)
      await press('Cancel')
      await act(async () => {
        endModalAnimations()
      })
      expect(text()).equals('')
    })

  it('waits, busy, only for what takes time, and does either once however often it is pressed', async function () {
    restore = preferMotion(false)
    await draw()
    const button = (): HTMLElement =>
      document.querySelector<HTMLElement>('[data-testid="Confirm"]')!
    const twice = async (): Promise<void> => {
      await act(async () => {
        button().click()
        button().click()
      })
    }
    let ran = 0
    await ask(() => {
      ran++
    })
    await twice()
    expect(ran).equals(1)
    // On its way out, it says what it said.
    expect(button().textContent).equals('Clear')
    expect(button().getAttribute('aria-busy')).not.equals('true')
    expect(document.querySelector('[role="progressbar"]')).equals(null)
    await act(async () => {
      endModalAnimations()
    })
    expect(text()).equals('')
    let done: () => void = () => undefined
    await ask(async () => {
      ran++
      await new Promise<void>(resolve => {
        done = resolve
      })
    })
    await twice()
    expect(ran).equals(2)
    expect(button().getAttribute('aria-busy')).equals('true')
    expect(document.querySelector('[role="progressbar"]')).not.equals(null)
    await act(async () => {
      done()
    })
    await act(async () => {
      endModalAnimations()
    })
    expect(text()).equals('')
  })

  it('eases a refusal in, and out as it is tried again', async function () {
    restore = preferMotion(false)
    await draw()
    let refuse = true
    await ask(async () => {
      if (refuse) throw new Error('No signal')
      await new Promise(resolve => setTimeout(resolve, 1000))
    })
    await press('Clear')
    expect(text()).includes('No signal')
    refuse = false
    await press('Clear')
    await settle(300)
    expect(text()).not.includes('No signal')
  })
})
