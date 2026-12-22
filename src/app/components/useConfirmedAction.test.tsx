import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Text } from 'react-native'

import { click, mountAssessment } from '../../test/assessmentUiHarness'
import { mount, preferMotion, settle, unmount } from '../../test/gameFormDom'
import { endModalAnimations } from '../../test/heldSheets'
import { HeldSheet } from '../scoring/useHeldSheet'
import { createModalPresence, ModalPresenceProvider } from './modalPresence'
import { EXIT_MS } from './stateMotion'
import { type ConfirmedAction, useConfirmedAction } from './useConfirmedAction'

let close: (() => Promise<void>) | undefined
const page = (): string => document.body.textContent ?? ''

/** The props React gave the nearest component above `node` with `name`. */
function propOf<T>(node: Element, name: string): T {
  const at = Object.keys(node).find(k => k.startsWith('__reactFiber'))!
  let fiber = (node as unknown as Record<string, any>)[at]
  while (fiber != null && fiber.memoizedProps?.[name] === undefined)
    fiber = fiber.return
  if (fiber == null) throw Error('Missing ' + name)
  return fiber.memoizedProps[name] as T
}

const leaf = (text: string): Element =>
  [...document.querySelectorAll('*')].find(
    n => n.childElementCount === 0 && n.textContent === text
  )!

/** Opens one confirmation, whose write fails first and then succeeds. */
function Confirming({
  keepDrawn,
  run
}: {
  keepDrawn?: boolean
  run: ConfirmedAction['run']
}): React.ReactElement {
  const confirm = useConfirmedAction(
    'owner',
    'visit',
    keepDrawn == null ? undefined : { keepDrawn }
  )
  return (
    <>
      <Text
        accessibilityRole="button"
        onPress={() => {
          confirm.open({
            title: 'Remove Owls?',
            detail: 'They leave the draft.',
            label: 'Remove',
            run
          })
        }}
      >
        Ask
      </Text>
      {confirm.sheet}
    </>
  )
}

async function leave(): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, EXIT_MS + 120))
  })
}

describe('a confirmed action', function () {
  let restore: () => void
  beforeEach(() => {
    // The modal's own slide, which Reduce Motion makes a fade.
    restore = preferMotion(false)
  })
  afterEach(async () => {
    await close?.()
    close = undefined
    restore()
  })

  for (const keepDrawn of [undefined, false, true])
    it(`shows a refusal and closes after a write${keepDrawn === true ? ', kept drawn while it slides away' : ', until its modal has slid away'}`, async function () {
      let attempt = 0
      const gone = async (): Promise<void> => {
        if (keepDrawn === true) await leave()
        else
          await act(async () => {
            endModalAnimations()
          })
      }
      close = await mountAssessment(
        <Confirming
          keepDrawn={keepDrawn}
          run={async () => {
            attempt++
            if (attempt === 1) throw Error('The draft changed.')
          }}
        />
      )
      await click('Ask')
      expect(page()).contains('Remove Owls?')
      const modal = propOf<string>(leaf('Remove Owls?'), 'animationType')
      // Left out, the modal slides the sheet itself, as it always did.
      expect(modal).eq(keepDrawn === true ? 'none' : 'slide')
      await click('Remove')
      await leave()
      expect(page()).contains('The draft changed.')
      // Kept drawn, its error line grows in and collapses (`Expanding`).
      expect(
        document.querySelector('[data-testid="confirmed-action-error"]') != null
      ).eq(keepDrawn === true)
      await click('Remove')
      await leave()
      await gone()
      expect(page()).not.contains('Remove Owls?')
      // A tap outside closes it as well.
      await click('Ask')
      expect(page()).contains('Remove Owls?')
      await click('Cancel confirmation')
      const backdrop = (): Element | null =>
        document.querySelector('[aria-label="Cancel confirmation"]')
      // Still drawn while it slides down.
      expect(backdrop()).not.eq(null)
      await gone()
      expect(backdrop()).eq(null)
      expect(page()).not.contains('Remove Owls?')
    })
})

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
