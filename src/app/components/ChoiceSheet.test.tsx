import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Platform } from 'react-native'

import { copyOf } from '../../test/fadingCopy'
import { propsAbove, propsOf } from '../../test/fiberProps'
import { click, render, rerender, unmount } from '../../test/tessTestKit'
import { getTheme } from '../theme/ThemeContext'
import { ChoiceSheet, type ChoiceSheetProps } from './ChoiceSheet'
import { type AppModalProps, Modal } from './Modal'
import { Reveal, type RevealProps } from './Reveal'

describe('ChoiceSheet', () => {
  afterEach(async () => {
    await unmount()
    document.body.replaceChildren()
  })

  it('waits on iOS for the sheet to have gone before a choice that opens a modal, and nowhere else', async () => {
    const os = Platform.OS
    const events: string[] = []
    /** Drawn again before each choice: one is made an opening. */
    const sheet = (): React.ReactElement => (
      <ChoiceSheet
        title="Add divisions"
        choices={[
          {
            label: 'Copy',
            opensModal: true,
            onPress: () => events.push('copy')
          },
          { label: 'Create', onPress: () => events.push('create') }
        ]}
        onClose={() => events.push('closed')}
      />
    )
    /** What the platform says once the sheet has finished leaving. */
    const gone = async (): Promise<void> => {
      await act(async () => {
        propsOf<AppModalProps>(Modal)[0].onDismiss?.()
      })
    }
    const choice = (label: string): HTMLElement =>
      document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
    try {
      Platform.OS = 'ios'
      await render(sheet())
      await click(choice('Copy'))
      expect(events).deep.equals(['closed'])
      await gone()
      expect(events).deep.equals(['closed', 'copy'])
      // Once: gone again with nothing chosen, it does nothing.
      await gone()
      expect(events).deep.equals(['closed', 'copy'])
      // A choice that opens none runs at once.
      await rerender(sheet())
      await click(choice('Create'))
      expect(events).deep.equals(['closed', 'copy', 'closed', 'create'])
      for (const elsewhere of ['android', 'web'] as const) {
        events.length = 0
        Platform.OS = elsewhere
        await rerender(sheet())
        await click(choice('Copy'))
        expect(events, elsewhere).deep.equals(['closed', 'copy'])
        await gone()
        expect(events, elsewhere).deep.equals(['closed', 'copy'])
      }
    } finally {
      Platform.OS = os
    }
  })

  it('ties a detail to its choice for a screen reader, keeping the label', async () => {
    const pressed: string[] = []
    let closed = 0
    await render(
      <ChoiceSheet
        title="Add existing division"
        choices={[
          {
            label: '10U',
            id: 'sea_a',
            detail: 'Spring 2027',
            onPress: () => pressed.push('sea_a')
          },
          {
            label: '10U',
            id: 'sea_b',
            detail: 'Spring 2026',
            onPress: () => pressed.push('sea_b')
          },
          { label: 'Plain', onPress: () => pressed.push('plain') }
        ]}
        onClose={() => {
          closed++
        }}
      />
    )
    const rows = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].filter(node =>
      ['10U', 'Plain'].includes(node.getAttribute('aria-label')!)
    )
    expect(rows.map(node => node.getAttribute('aria-label'))).deep.equals([
      '10U',
      '10U',
      'Plain'
    ])
    const described = rows.map(node => {
      const id = node.getAttribute('aria-describedby')
      return id == null ? null : document.getElementById(id)?.textContent
    })
    expect(described).deep.equals(['Spring 2027', 'Spring 2026', null])
    // Each its own: the rows tell apart what a label alone cannot.
    expect(rows[0].getAttribute('aria-describedby')).not.equals(
      rows[1].getAttribute('aria-describedby')
    )
    await click(rows[1])
    expect(pressed).deep.equals(['sea_b'])
    expect(closed).equals(1)
  })

  const sheet = (
    title: string,
    labels: string[],
    more: Partial<ChoiceSheetProps> = {}
  ): React.ReactElement => (
    <ChoiceSheet
      title={title}
      choices={labels.map(label => ({ label, onPress: () => undefined }))}
      onClose={() => undefined}
      {...more}
    />
  )
  const row = (label: string): HTMLElement | undefined =>
    [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
      node => node.getAttribute('aria-label') === label
    )
  const revealOf = (label: string): RevealProps =>
    propsAbove<RevealProps>(row(label)!, Reveal)[0]
  const titleNode = (text: string): HTMLElement =>
    [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
      node => node.textContent === text
    )!
  const wait = async (ms: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }

  it('stands the choices of its first draw, grows in one that arrives, and lets one that leaves go once gone', async () => {
    await render(sheet('Add to season', ['Spring 2027', 'Fall 2026']))
    expect(revealOf('Spring 2027').appear).equals(false)
    expect(revealOf('Fall 2026').appear).equals(false)
    await rerender(
      sheet('Add to season', ['Spring 2027', 'Fall 2026', 'Winter 2027'])
    )
    expect(revealOf('Winter 2027').appear).equals(true)
    expect(revealOf('Winter 2027').shown).equals(true)
    await rerender(sheet('Add to season', ['Spring 2027', 'Winter 2027']))
    // Taken away, it collapses in its place, and leaves once it has gone.
    if (row('Fall 2026') != null)
      expect(revealOf('Fall 2026').shown).equals(false)
    await wait(600)
    expect(row('Fall 2026')).equals(undefined)
    expect(row('Spring 2027')).not.equals(undefined)
  })

  it('keeps its choices as it closes, one of them taken away meanwhile, and opens again with those there are', async () => {
    const up = { visible: true }
    await render(sheet('Claim for', ['Games League', 'Practice League'], up))
    await rerender(sheet('Claim for', ['Practice League'], { visible: false }))
    // Sliding away, it is drawn as it last was.
    expect(revealOf('Games League').shown).equals(true)
    expect(revealOf('Practice League').shown).equals(true)
    await rerender(sheet('Claim for', ['Practice League'], up))
    await wait(600)
    expect(row('Games League')).equals(undefined)
    expect(revealOf('Practice League').shown).equals(true)
  })

  it('keeps the sheet’s spacing: each choice’s gap is spaceSmRem, none before the first in the scroller', async () => {
    const small = getTheme().rem(getTheme().spaceSmRem)
    await render(sheet('Add to season', ['A', 'B', 'C']))
    expect(['A', 'B', 'C'].map(label => revealOf(label).gapBefore)).deep.equals(
      [small, small, small]
    )
    await unmount()
    document.body.replaceChildren()
    await render(sheet('Add to season', ['A', 'B', 'C'], { scrollable: true }))
    expect(['A', 'B', 'C'].map(label => revealOf(label).gapBefore)).deep.equals(
      [0, small, small]
    )
  })

  it('stands its first title, and fades a new one in as the old fades out', async () => {
    await render(sheet('Loading seasons…', []))
    expect(copyOf(titleNode('Loading seasons…')).opacity).equals(1)
    await rerender(sheet('Add to season', ['Spring 2027']))
    expect(copyOf(titleNode('Add to season')).opacity).lessThan(0.5)
    expect(copyOf(titleNode('Loading seasons…')).leaving).equals(true)
  })

  it('takes one choice an opening: none as it closes, and one for two presses at once', async () => {
    const pressed: string[] = []
    let closed = 0
    const asking = (visible: boolean): React.ReactElement => (
      <ChoiceSheet
        title="Claim for"
        visible={visible}
        choices={['Games League', 'Practice League'].map(label => ({
          label,
          onPress: () => pressed.push(label)
        }))}
        onClose={() => {
          closed++
        }}
      />
    )
    await render(asking(true))
    await act(async () => {
      row('Games League')!.click()
      row('Games League')!.click()
      row('Practice League')!.click()
    })
    expect([pressed, closed]).deep.equals([['Games League'], 1])
    // On its way out, still drawn and still holding the focus.
    await rerender(asking(false))
    await click(row('Games League')!)
    await click(row('Practice League')!)
    expect([pressed, closed]).deep.equals([['Games League'], 1])
    // Up again, it takes another.
    await rerender(asking(true))
    await click(row('Practice League')!)
    expect([pressed, closed]).deep.equals([
      ['Games League', 'Practice League'],
      2
    ])
    // Closed with nothing chosen, a choice pressed as it goes does nothing.
    await rerender(asking(false))
    await rerender(asking(true))
    await rerender(asking(false))
    await click(row('Games League')!)
    expect([pressed.length, closed]).deep.equals([2, 2])
  })
})
