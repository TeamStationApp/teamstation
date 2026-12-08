import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { click, render, unmount } from '../../test/tessTestKit'
import { ChoiceSheet } from './ChoiceSheet'

describe('ChoiceSheet', () => {
  afterEach(async () => {
    await unmount()
    document.body.replaceChildren()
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
})
