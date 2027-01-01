import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Text } from 'react-native'

import { click, mountAssessment } from '../../test/assessmentUiHarness'
import { propsAbove, propsOf } from '../../test/fiberProps'
import { mount, preferMotion, settle, unmount } from '../../test/gameFormDom'
import { endModalAnimations } from '../../test/heldSheets'
import { HeldSheet } from '../scoring/useHeldSheet'
import { InPlaceFade } from './InPlaceFade'
import { type AppModalProps, Modal } from './Modal'
import { createModalPresence, ModalPresenceProvider } from './modalPresence'
import { EXIT_MS } from './stateMotion'
import { type ConfirmedAction, useConfirmedAction } from './useConfirmedAction'

let close: (() => Promise<void>) | undefined
const page = (): string => document.body.textContent ?? ''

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
    it(`shows a refusal and closes after a write${keepDrawn === true ? ', sliding by itself' : ', slid by its modal'}`, async function () {
      // The modal's own slide ends as the browser says, the sheet's in its time.
      const gone = async (): Promise<void> => {
        if (keepDrawn === true) await leave()
        else
          await act(async () => {
            endModalAnimations()
          })
      }
      let attempt = 0
      close = await mountAssessment(
        <ModalPresenceProvider presence={createModalPresence(1000)}>
          <Confirming
            keepDrawn={keepDrawn}
            run={async () => {
              attempt++
              if (attempt === 1) throw Error('The draft changed.')
            }}
          />
        </ModalPresenceProvider>
      )
      await click('Ask')
      expect(page()).contains('Remove Owls?')
      // Reduce Motion is asked for as the first sheet mounts.
      await settle(0)
      const modal = propsAbove<AppModalProps>(leaf('Remove Owls?'), Modal)[0]
        .animationType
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
      // Still drawn while it slides down, over a backdrop that fades.
      expect(backdrop()).not.eq(null)
      await gone()
      expect(backdrop()).eq(null)
      expect(page()).not.contains('Remove Owls?')
    })

  for (const keepDrawn of [false, true])
    it(`eases its button to the spinner and back, and Cancel to faint and back${keepDrawn ? ', sliding by itself' : ', slid by its modal'}`, async () => {
      let refuse: (failure: Error) => void = () => undefined
      close = await mountAssessment(
        <ModalPresenceProvider presence={createModalPresence(1000)}>
          <Confirming
            keepDrawn={keepDrawn}
            run={async () => {
              await new Promise<void>((resolve, reject) => {
                refuse = reject
              })
            }}
          />
        </ModalPresenceProvider>
      )
      await click('Ask')
      await settle(300)
      const button = (): unknown[] =>
        propsOf<{ id: string }>(InPlaceFade).map(({ id }) => id)
      const cancel = (): number =>
        Number(
          getComputedStyle(leaf('Cancel').closest('[role="button"]')!).opacity
        )
      expect(button()).deep.equals(['ready'])
      expect(cancel()).equals(1)
      await click('Remove')
      expect(button()).deep.equals(['busy'])
      await settle(50)
      expect(cancel()).within(0.51, 0.99)
      await settle(250)
      expect(cancel()).closeTo(0.5, 0.001)
      await act(async () => {
        refuse(new Error('The draft changed.'))
      })
      expect(button()).deep.equals(['ready'])
      await settle(250)
      expect(cancel()).closeTo(1, 0.001)
    })

  for (const keepDrawn of [false, true])
    it(`gives a refused button the focus the pressed one had, and never another asking's${keepDrawn ? ', sliding by itself' : ', slid by its modal'}`, async () => {
      let answer: { refuse: (failure: Error) => void; accept: () => void }
      close = await mountAssessment(
        <ModalPresenceProvider presence={createModalPresence(1000)}>
          <Confirming
            keepDrawn={keepDrawn}
            run={async () => {
              await new Promise<void>((resolve, reject) => {
                answer = { refuse: reject, accept: resolve }
              })
            }}
          />
        </ModalPresenceProvider>
      )
      const shown = (): HTMLElement =>
        [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
          node => node.textContent === 'Remove'
        )!
      const pressed = async (focused: boolean): Promise<HTMLElement> => {
        const button = shown()
        if (focused) button.focus()
        else (document.activeElement as HTMLElement).blur()
        expect(document.activeElement === button).equals(focused)
        await click('Remove')
        await settle(300)
        // It has faded out, and the focus went with it.
        expect(document.contains(button)).equals(false)
        expect(document.activeElement).equals(document.body)
        return button
      }
      await click('Ask')
      await settle(300)
      for (const focused of [false, true]) {
        const button = await pressed(focused)
        await act(async () => {
          answer.refuse(new Error('The draft changed.'))
        })
        const again = shown()
        expect(again).not.equals(button)
        expect(document.activeElement === again).equals(focused)
        await settle(300)
      }
      // Refused at once, the button pressed comes back before it has gone, and
      // the busy one leaves. A browser has let go of the focus by then.
      const back = shown()
      back.focus()
      await click('Remove')
      back.blur()
      await act(async () => {
        answer.refuse(new Error('The draft changed.'))
      })
      expect(shown()).equals(back)
      expect(document.activeElement).equals(back)
      await settle(300)
      // Once it is accepted, the next asking's button is not given the focus.
      await pressed(true)
      await act(async () => {
        answer.accept()
      })
      await click('Ask')
      await settle(300)
      expect(page()).contains('Remove Owls?')
      expect(document.activeElement).not.equals(shown())
    })
})

let open: (run: () => void | Promise<void>) => void
const owner = {}

function Screen(): React.ReactElement {
  const confirming = useConfirmedAction(owner, 'plan', { held: true })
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

  it('leaves as it came and acts once', async function () {
    restore = preferMotion(false)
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
