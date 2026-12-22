import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import {
  byTestId,
  click,
  fadeOf,
  type MotionStage,
  motionStage,
  partWay,
  render,
  rerender,
  revealOf,
  stands,
  unmount
} from '../../test/tessTestKit'
import { QueuedMessages } from './QueuedMessages'
import type { QueuedMessage } from './tessQueue'

afterEach(unmount)

const QUEUED: QueuedMessage[] = [
  { id: 'q1', text: 'Who brings the snacks?', attachments: [], seq: 1 },
  {
    id: 'q2',
    text: '',
    attachments: [
      { id: 'a1', name: 'runs.csv', kind: 'csv', described: false }
    ],
    seq: 2,
    error: 'Tess is still answering another message.'
  }
]

function bubbles(): HTMLElement[] {
  return [
    ...document.body.querySelectorAll<HTMLElement>(
      '[data-testid="Tess queued"]'
    )
  ]
}

function button(bubble: HTMLElement, label: string): HTMLElement {
  const found = bubble.querySelector<HTMLElement>(`[aria-label="${label}"]`)
  if (found == null) throw new Error(`No ${label}`)
  return found
}

describe('the queued messages', function () {
  it('draws nothing while none waits', async function () {
    await render(
      <QueuedMessages
        queued={[]}
        onSendNow={() => undefined}
        onRemove={() => undefined}
        onEdit={() => undefined}
      />
    )
    expect(byTestId('Tess queue')).equals(null)
  })

  it('stacks each in order with "queued", an arrow, an X and why one failed', async function () {
    const pressed: string[] = []
    await render(
      <QueuedMessages
        queued={QUEUED}
        onSendNow={id => pressed.push(`now ${id}`)}
        onRemove={id => pressed.push(`remove ${id}`)}
        onEdit={id => pressed.push(`edit ${id}`)}
      />
    )
    const [first, second] = bubbles()
    expect(bubbles()).length(2)
    expect(first.textContent).equals(
      'Who brings the snacks?queuedclosearrow_upward'
    )
    // Files by name, and the failure in words.
    expect(second.textContent).includes('runs.csv')
    expect(
      second.querySelector('[data-testid="Tess queued error"]')!.textContent
    ).equals('Tess is still answering another message.')
    expect(first.querySelector('[data-testid="Tess queued error"]')).equals(
      null
    )
    for (const bubble of bubbles())
      for (const label of ['Send now', 'Remove from queue'])
        expect(button(bubble, label).getAttribute('role')).equals('button')

    await click(button(first, 'Send now'))
    await click(button(second, 'Remove from queue'))
    await click(button(first, 'Edit queued message: Who brings the snacks?'))
    // One of files only is named by them.
    await click(button(second, 'Edit queued message: runs.csv'))
    expect(pressed).deep.equals(['now q1', 'remove q2', 'edit q1', 'edit q2'])
  })
})

describe('the queue, as it changes', function () {
  let stage: MotionStage | undefined

  afterEach(async () => {
    await unmount()
    stage?.restore()
    stage = undefined
  })

  const waiting = (id: string, seq: number): QueuedMessage => ({
    id,
    text: `Question ${id}`,
    attachments: [],
    seq
  })
  const [first, second, third] = [
    waiting('q1', 1),
    waiting('q2', 2),
    waiting('q3', 3)
  ]
  const queue = (queued: QueuedMessage[]): React.ReactElement => (
    <QueuedMessages
      queued={queued}
      onSendNow={() => undefined}
      onRemove={() => undefined}
      onEdit={() => undefined}
    />
  )
  const bubble = (id: string): HTMLElement =>
    revealOf(
      bubbles().find(
        node => node.textContent?.includes(`Question ${id}`) === true
      )!
    )
  const list = (): HTMLElement => revealOf(byTestId('Tess queue'))

  it('stands at once as the chat opens, then grows each bubble in and shrinks it away, taking no press', async function () {
    stage = await motionStage()
    await render(queue([first, second]))
    stands(list())
    stands(bubble('q1'))
    await rerender(queue([second, third]))
    await stage.advance(48)
    // One went out as another joined.
    partWay(bubble('q1'))
    partWay(bubble('q3'))
    stands(bubble('q2'))
    expect(bubble('q1').style.pointerEvents).equals('none')
    expect(bubble('q1').getAttribute('aria-hidden')).equals('true')
    await stage.advance(300)
    expect(bubbles()).length(2)
    stands(bubble('q3'))
  })

  it('comes with its first bubble and goes with its last', async function () {
    stage = await motionStage()
    await render(queue([]))
    await rerender(queue([first]))
    await stage.advance(48)
    partWay(list())
    // The bubble comes as part of the list, not on its own as well.
    stands(bubble('q1'))
    await stage.advance(300)
    stands(list())
    await rerender(queue([]))
    await stage.advance(48)
    partWay(list())
    expect(bubbles()).length(1)
    await stage.advance(300)
    expect(byTestId('Tess queue')).equals(null)
    // The next one finds nothing of the last.
    await rerender(queue([second]))
    await stage.advance(300)
    expect(bubbles().map(node => node.textContent)).deep.equals([
      'Question q2queuedclosearrow_upward'
    ])
  })

  it('grows in why one failed under its words, where it stands', async function () {
    stage = await motionStage()
    await render(queue([first, second]))
    await rerender(
      queue([{ ...first, error: 'It may not have been sent.' }, second])
    )
    await stage.advance(48)
    const why = (): HTMLElement => revealOf(byTestId('Tess queued error'))
    partWay(why())
    expect(bubbles()).length(2)
    await stage.advance(300)
    stands(why())
  })

  it('only fades with Reduce Motion on', async function () {
    stage = await motionStage({ reduced: true })
    await render(queue([first]))
    await rerender(queue([second]))
    await stage.advance(16)
    expect(fadeOf(bubble('q1').firstElementChild!)).equals('out')
    expect(fadeOf(bubble('q2').firstElementChild!)).equals('in')
    expect(bubble('q2').style.height).equals('')
  })
})
