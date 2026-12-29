import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import Animated from 'react-native-reanimated'

import { propsAbove, propsOf } from '../../test/fiberProps'
import {
  find,
  layOutAll,
  mount,
  preferMotion,
  press,
  redraw,
  settle,
  unmount
} from '../../test/gameFormDom'
import { tsBallpark } from '../theme/tsBallpark'
import { BreakParentSheet } from './BreakParentSheet'
import { InPlaceFade } from './InPlaceFade'
import { type AppModalProps, Modal } from './Modal'
import { Reveal, type RevealProps } from './Reveal'

const preview = { effects: [], expected: {}, explanation: [], actions: [] }
describe('parent review cancellation', () => {
  afterEach(unmount)
  it('centers its blue Cancel and keeps dismissal separate from confirmation', async () => {
    let kept = 0
    let broken = 0
    await mount(
      <BreakParentSheet
        preview={preview}
        cancelLabel="Cancel"
        onKeep={() => {
          kept++
        }}
        onBreak={() => {
          broken++
        }}
      />
    )
    const cancel = find('Cancel')!
    expect(getComputedStyle(cancel).alignSelf).equals('center')
    expect(getComputedStyle(cancel.firstElementChild!).color).equals(
      'rgb(21, 101, 192)'
    )
    expect(tsBallpark.linkTextColor).equals('#1565C0')
    await press('Cancel')
    expect(kept).equals(1)
    expect(broken).equals(0)
  })
  it('keeps the relationship on Back or Escape, but not while it is busy', async () => {
    let kept = 0
    const draw = async (busy: boolean): Promise<void> => {
      await redraw(
        <BreakParentSheet
          preview={preview}
          busy={busy}
          onKeep={() => {
            kept++
          }}
          onBreak={() => {}}
        />
      )
    }
    const back = async (): Promise<void> => {
      await act(async () => {
        propsOf<{ onRequestClose: () => void }>(Modal)[0].onRequestClose()
      })
    }
    await draw(true)
    await back()
    expect(kept).equals(0)
    await draw(false)
    await back()
    expect(kept).equals(1)
  })
  for (const { reduced, comes } of [
    { reduced: false, comes: 'slide' },
    { reduced: true, comes: 'fade' }
  ])
    it(`comes by a ${comes} with Reduce Motion ${reduced ? 'on' : 'off'}`, async () => {
      const putBack = preferMotion(reduced)
      try {
        await mount(
          <BreakParentSheet
            preview={preview}
            onKeep={() => {}}
            onBreak={() => {}}
          />
        )
        expect(propsOf<AppModalProps>(Modal)[0].animationType).equals(comes)
      } finally {
        putBack()
      }
    })
  it('eases its refusal in and out, and its button to the spinner and back', async () => {
    const putBack = preferMotion(false)
    try {
      const draw = async (busy: boolean, error = ''): Promise<void> => {
        await redraw(
          <BreakParentSheet
            preview={preview}
            busy={busy}
            error={error}
            onKeep={() => {}}
            onBreak={() => {}}
          />
        )
      }
      const line = (): Element | null =>
        document.querySelector('[role="alert"]')
      const ids = (): unknown[] =>
        propsOf<{ id: string }>(InPlaceFade).map(({ id }) => id)
      await draw(false)
      expect(line()).equals(null)
      expect(ids()).deep.equals(['ready'])
      await draw(true)
      expect(ids()).deep.equals(['busy'])
      await draw(false, 'Relationship changed. Retry.')
      const words = line()!
      expect(words.textContent).equals('Relationship changed. Retry.')
      const held = (): RevealProps => propsAbove<RevealProps>(words, Reveal)[0]
      expect(held().shown).equals(true)
      await layOutAll()
      await draw(true)
      // Asked again, it leaves with the words it had.
      expect(held().shown).equals(false)
      expect(words.textContent).equals('Relationship changed. Retry.')
      await settle(500)
      expect(line()).equals(null)
    } finally {
      putBack()
    }
  })
  it('gives a refused button the focus the pressed one had, without a scroll, and takes none otherwise', async () => {
    const draw = async (busy: boolean, error = ''): Promise<void> => {
      await redraw(
        <BreakParentSheet
          preview={preview}
          busy={busy}
          error={error}
          onKeep={() => {}}
          onBreak={() => {}}
        />
      )
    }
    const given: unknown[] = []
    const { prototype } = window.HTMLElement
    const own = Object.getOwnPropertyDescriptor(prototype, 'focus')!
    Object.defineProperty(prototype, 'focus', {
      ...own,
      value: function (this: HTMLElement, options?: FocusOptions) {
        given.push(options)
        own.value.call(this, options)
      }
    })
    try {
      for (const focused of [true, false]) {
        await draw(false)
        await settle(500)
        const pressed = find('Break relationship')!
        if (focused) pressed.focus()
        else (document.activeElement as HTMLElement).blur()
        expect(document.activeElement === pressed).equals(focused)
        await press('Break relationship')
        await draw(true)
        await settle(500)
        // The one pressed has faded out, and the focus went with it.
        expect(document.contains(pressed)).equals(false)
        expect(document.activeElement).equals(document.body)
        given.length = 0
        await draw(false, 'Relationship changed. Retry.')
        const again = find('Break relationship')!
        expect(again).not.equals(pressed)
        expect(document.activeElement === again).equals(focused)
        expect(given).deep.equals(focused ? [{ preventScroll: true }] : [])
      }
    } finally {
      Object.defineProperty(prototype, 'focus', own)
    }
  })
  it('with Reduce Motion, fades its words to their new place and its panel to its new height', async () => {
    const putBack = preferMotion(true)
    try {
      const draw = async (error: string): Promise<void> => {
        await redraw(
          <BreakParentSheet
            preview={preview}
            title="Leave Harbor league?"
            error={error}
            onKeep={() => {}}
            onBreak={() => {}}
          />
        )
      }
      const panel = (name = ''): CSSStyleDeclaration =>
        getComputedStyle(
          document.querySelector(`[data-testid="confirm-panel${name}"]`)!
        )
      const moves = (): unknown[] => {
        const title = [...document.querySelectorAll('*')].find(
          node =>
            node.childElementCount === 0 &&
            node.textContent === 'Leave Harbor league?'
        )!
        return propsAbove<{ layout?: unknown }>(title, Animated.View)
          .map(({ layout }) => layout)
          .filter(layout => layout != null)
      }
      await draw('')
      await layOutAll(250)
      expect(moves()).deep.equals([])
      await draw('Relationship changed. Retry.')
      expect(moves()).lengthOf(1)
      // As tall as it was, under one as tall as it is.
      expect(panel().height).equals('250px')
      expect(panel('-raised').top).equals('0px')
      expect(Number(panel('-raised').opacity)).lessThan(0.1)
      await settle(50)
      expect(Number(panel('-raised').opacity)).within(0.01, 0.99)
      await settle(250)
      expect(Number(panel('-raised').opacity)).closeTo(1, 0.001)
    } finally {
      putBack()
    }
  })
  it('eases Cancel to faint and back while its write is out', async () => {
    const draw = async (busy: boolean): Promise<void> => {
      await redraw(
        <BreakParentSheet
          preview={preview}
          cancelLabel="Cancel"
          busy={busy}
          onKeep={() => {}}
          onBreak={() => {}}
        />
      )
    }
    const opacity = (): number =>
      Number(getComputedStyle(find('Cancel')!).opacity)
    await draw(false)
    await draw(true)
    expect(find('Cancel')!.getAttribute('aria-disabled')).equals('true')
    await settle(50)
    expect(opacity()).within(0.51, 0.99)
    await settle(250)
    expect(opacity()).closeTo(0.5, 0.001)
    await draw(false)
    expect(opacity()).lessThan(0.6)
    await settle(250)
    expect(opacity()).closeTo(1, 0.001)
  })
  it('disables cancellation and dismissal during a write', async () => {
    let kept = 0
    await mount(
      <BreakParentSheet
        preview={preview}
        cancelLabel="Cancel"
        busy
        onKeep={() => {
          kept++
        }}
        onBreak={() => {}}
      />
    )
    await press('Cancel')
    expect(
      document
        .querySelector('[aria-label="Keep relationship"]')
        ?.getAttribute('aria-disabled')
    ).equals('true')
    expect(kept).equals(0)
  })
})
