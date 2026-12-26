import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import {
  find,
  mount,
  preferMotion,
  press,
  redraw,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { endModalAnimations } from '../../test/heldSheets'
import { motionSettled } from '../../test/motionTesting'
import { HeldSheet } from '../scoring/useHeldSheet'
import { tsBallpark } from '../theme/tsBallpark'
import { BreakParentSheet } from './BreakParentSheet'
import { createModalPresence, ModalPresenceProvider } from './modalPresence'
import { EXIT_MS } from './stateMotion'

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
  it('opens a refusal in the sheet, and closes it at the next try', async () => {
    const draw = (error?: string): React.ReactElement => (
      <BreakParentSheet
        preview={preview}
        error={error}
        onKeep={() => {}}
        onBreak={() => {}}
      />
    )
    await mount(draw())
    expect(document.querySelector('[role="alert"]')).equals(null)
    await redraw(draw('The relationship could not be removed. Retry.'))
    expect(document.querySelector('[role="alert"]')?.textContent).equals(
      'The relationship could not be removed. Retry.'
    )
    await redraw(draw(''))
    // Drawn as it was while it closes.
    expect(text()).includes('could not be removed')
    await motionSettled()
    expect(text()).not.includes('could not be removed')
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
  it('opens its error line with its height, and closes it as it is tried again', async () => {
    const restore = preferMotion(false)
    try {
      const draw = (error?: string): React.ReactElement => (
        <BreakParentSheet
          preview={preview}
          error={error}
          onKeep={() => {}}
          onBreak={() => {}}
        />
      )
      const line = (): Element | null =>
        document.querySelector('[data-testid="break-parent-error"]')
      await mount(draw())
      expect(line()).equals(null)
      await redraw(draw('Relationship changed. Retry.'))
      expect(line()?.textContent).equals('Relationship changed. Retry.')
      await redraw(draw(''))
      // Still drawn, with its words, while it closes.
      expect(line()?.textContent).equals('Relationship changed. Retry.')
      await settle(EXIT_MS + 150)
      expect(line()).equals(null)
    } finally {
      restore()
    }
  })
  it('is drawn until it has left', async () => {
    const restore = preferMotion(false)
    const presence = createModalPresence(1000)
    try {
      const draw = (shown: boolean): React.ReactElement => (
        <ModalPresenceProvider presence={presence}>
          <HeldSheet>
            {shown && (
              <BreakParentSheet
                preview={preview}
                onKeep={() => {}}
                onBreak={() => {}}
              />
            )}
          </HeldSheet>
        </ModalPresenceProvider>
      )
      await mount(draw(true))
      expect(text()).includes('Break relationship')
      await redraw(draw(false))
      expect(text()).includes('Break relationship')
      await act(async () => {
        endModalAnimations()
      })
      expect(text()).equals('')
    } finally {
      restore()
    }
  })
})
