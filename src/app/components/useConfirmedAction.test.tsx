import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Text } from 'react-native'

import { click, mountAssessment } from '../../test/assessmentUiHarness'
import { EXIT_MS } from './stateMotion'
import { type ConfirmedAction, useConfirmedAction } from './useConfirmedAction'

let close: (() => Promise<void>) | undefined
afterEach(async () => {
  await close?.()
  close = undefined
})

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

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, EXIT_MS + 120))
  })
}

describe('a confirmed action', function () {
  for (const keepDrawn of [undefined, false, true])
    it(`shows a refusal and closes after a write${keepDrawn === true ? ', kept drawn while it slides away' : ', drawn while open'}`, async function () {
      let attempt = 0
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
      await settle()
      expect(page()).contains('The draft changed.')
      // Kept drawn, its error line grows in and collapses (`Expanding`).
      expect(
        document.querySelector('[data-testid="confirmed-action-error"]') != null
      ).eq(keepDrawn === true)
      await click('Remove')
      await settle()
      if (keepDrawn === true) await settle()
      expect(page()).not.contains('Remove Owls?')
      // A tap outside closes it as well.
      await click('Ask')
      expect(page()).contains('Remove Owls?')
      await click('Cancel confirmation')
      const backdrop = (): Element | null =>
        document.querySelector('[aria-label="Cancel confirmation"]')
      if (keepDrawn === true) {
        // Still drawn while it slides down, over a backdrop that fades.
        expect(backdrop()).not.eq(null)
        await settle()
      }
      expect(backdrop()).eq(null)
      expect(page()).not.contains('Remove Owls?')
    })
})
