import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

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
