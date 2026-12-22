import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { expectEases, layOutAll, pass } from '../../test/easedIn'
import {
  endModalAnimations,
  onPlatform,
  preferMotion,
  restoreMotion
} from '../../test/heldSheets'
import { onSteadyClock } from '../../test/steadyClock'
import { MODAL_ORIENTATIONS } from '../scoring/modalOrientations'
import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { createModalPresence, ModalPresenceProvider } from './modalPresence'
import { UnsavedChangesModal } from './UnsavedChangesModal'

/** A quarter of what the question takes to go, where no animation ends. */
const DISMISS_MS = 100

const node = (label: string): HTMLElement | null =>
  document.querySelector(`[aria-label="${label}"]`)
const asked = (): boolean =>
  document.body.textContent!.includes('Save or Discard Changes')
const card = (): HTMLElement =>
  document.querySelector<HTMLElement>('[data-testid="Unsaved changes"]')!
    .parentElement!
const written = (color: string): string => {
  const probe = document.createElement('div')
  probe.style.color = color
  return probe.style.color
}

describe('the unsaved changes modal', function () {
  onSteadyClock()
  let root: Root
  let answers: string[]
  let presence: ReturnType<typeof createModalPresence>
  const draw = async (
    props: Partial<React.ComponentProps<typeof UnsavedChangesModal>> = {}
  ): Promise<void> => {
    const answer = (name: string) => () => {
      answers.push(name)
    }
    await act(async () => {
      root.render(
        <ModalPresenceProvider presence={presence}>
          <ThemeProvider>
            <UnsavedChangesModal
              visible
              onSave={answer('save')}
              onDiscard={answer('discard')}
              onKeepEditing={answer('keep')}
              {...props}
            />
          </ThemeProvider>
        </ModalPresenceProvider>
      )
    })
  }
  const press = async (label: string): Promise<void> => {
    await act(async () => {
      node(label)!.click()
    })
  }
  beforeEach(function () {
    preferMotion(false)
    answers = []
    presence = createModalPresence(DISMISS_MS)
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(async function () {
    await act(async () => {
      root.unmount()
    })
    restoreMotion()
  })

  it('asks nothing until it is visible, and names its choices in order', async function () {
    await draw({ visible: false })
    expect(asked()).equals(false)
    await draw()
    expect(asked()).equals(true)
    expect(
      [...card().querySelectorAll('[role="button"]')].map(
        each => each.textContent
      )
    ).deep.equals(['Save', 'Discard', 'Keep editing'])
    const color = (label: string): string =>
      getComputedStyle(node(label)!.firstElementChild!).color
    const { scoringMenuActiveBackground, scoringSurface, dangerColor } =
      tsBallpark
    expect(getComputedStyle(node('Save')!).backgroundColor).equals(
      written(scoringMenuActiveBackground)
    )
    expect(color('Save')).equals(written('#ffffff'))
    expect(color('Discard')).equals(written(scoringSurface.danger))
    // The filled button, Save, destroys nothing: what stays is red.
    expect(color('Keep editing')).equals(written(dangerColor))
    expect(getComputedStyle(node('Keep editing')!).alignSelf).equals('center')
    expect(card().style.maxWidth).equals(`${tsBallpark.rem(28)}px`)
  })

  for (const [label, name] of [
    ['Save', 'save'],
    ['Discard', 'discard'],
    ['Keep editing', 'keep']
  ])
    it(`answers ${label} once, when it has gone, and takes no second choice`, async function () {
      await draw()
      await press(label)
      // Still drawn, on its way out, taking no taps.
      expect(asked()).equals(true)
      expect(presence.open()).equals(1)
      await press('Discard')
      await press('Save')
      await pass(DISMISS_MS)
      expect(answers).deep.equals([])
      await act(async () => {
        endModalAnimations()
      })
      expect(asked()).equals(false)
      expect(answers).deep.equals([name])
      await pass(DISMISS_MS * 5)
      expect(answers).deep.equals([name])
      // Its owner takes the answer, and may ask again.
      await draw({ visible: false })
      await draw()
      expect(asked()).equals(true)
      await press('Keep editing')
      await act(async () => {
        endModalAnimations()
      })
      expect(answers).deep.equals([name, 'keep'])
    })

  it('answers when no dismissal is ever reported', async function () {
    await draw()
    await press('Discard')
    await pass(DISMISS_MS * 4 - 20)
    expect(answers).deep.equals([])
    await pass(40)
    expect(answers).deep.equals(['discard'])
  })

  it('answers after the fade’s own time on Android, which reports nothing', async function () {
    const putBack = onPlatform('android')
    try {
      await draw()
      await press('Save')
      await pass(DISMISS_MS + 20)
      expect(answers).deep.equals(['save'])
    } finally {
      putBack()
    }
  })

  it('turns with the phone, as every modal over a game does', async function () {
    await draw()
    // The browser has no use for the prop: read it off the drawn tree.
    const key = Object.keys(card()).find(each =>
      each.startsWith('__reactFiber$')
    )!
    interface Fiber {
      memoizedProps: { supportedOrientations?: unknown } | null
      return: Fiber | null
    }
    let at: Fiber | null = (card() as unknown as Record<string, Fiber>)[key]
    while (at != null && at.memoizedProps?.supportedOrientations == null)
      at = at.return
    expect(at?.memoizedProps?.supportedOrientations).equals(MODAL_ORIENTATIONS)
  })

  it('keeps editing on Escape', async function () {
    await draw()
    // The browser hears Escape once the question has finished coming.
    await act(async () => {
      endModalAnimations()
    })
    await act(async () => {
      document.dispatchEvent(
        new window.KeyboardEvent('keyup', { key: 'Escape', bubbles: true })
      )
    })
    await act(async () => {
      endModalAnimations()
    })
    expect(answers).deep.equals(['keep'])
  })

  it('goes without answering when its owner takes it away, even with a choice made', async function () {
    await draw()
    await draw({ visible: false })
    expect(asked(), 'on its way out').equals(true)
    await pass(DISMISS_MS * 5)
    expect(asked()).equals(false)
    await draw()
    await press('Discard')
    await draw({ visible: false })
    await pass(DISMISS_MS * 5)
    expect(answers).deep.equals([])
  })

  it('grows a little as it comes and shrinks as it goes, and only fades with Reduce Motion', async function () {
    const scale = (): string => card().style.transform
    await draw({ visible: false })
    await draw()
    expect(scale()).not.equals('scale(1)')
    await pass(200)
    expect(scale()).equals('scale(1)')
    await press('Keep editing')
    await pass(140)
    expect(scale()).equals('scale(0.96)')
    await pass(DISMISS_MS * 4)
    await act(async () => {
      root.render(null)
    })
    preferMotion(true)
    await draw({ visible: false })
    await pass(20)
    await draw()
    await pass(40)
    expect(scale()).equals('scale(1)')
  })

  it('darkens Save with the reason above it, and eases it to lit as the reason goes', async function () {
    const putBack = layOutAll()
    try {
      const alert = (): Element | null =>
        document.querySelector('[role="alert"]')
      const lit = (): number =>
        Number(node('Save')!.parentElement!.style.opacity)
      await draw()
      await pass(200)
      expect(lit()).equals(1)
      await expectEases({
        find: alert,
        side: 'marginTop',
        gap: 12,
        reduced: false,
        show: async () => {
          await draw({ problem: 'Choose a pitcher', saveDisabled: true })
        },
        hide: async () => {
          expect(alert()!.textContent).equals('Choose a pitcher')
          expect(lit()).equals(0.5)
          expect(node('Save')!.getAttribute('aria-disabled')).equals('true')
          await press('Save')
          await draw()
          await pass(48)
          expect(lit()).greaterThan(0.5).and.lessThan(1)
        }
      })
      expect(lit()).equals(1)
      expect(answers).deep.equals([])
      expect(asked()).equals(true)
    } finally {
      putBack()
    }
  })
})
