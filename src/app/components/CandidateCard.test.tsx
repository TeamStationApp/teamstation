import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { candidate } from '../../test/fakeCandidateClient'
import { find, mount, press, text, unmount } from '../../test/gameFormDom'
import { tsBallpark } from '../theme/tsBallpark'
import { CandidateCard } from './CandidateCard'

describe('a search result’s card', function () {
  afterEach(unmount)

  it('is chosen, with a chevron, unless it is to add', async function () {
    const pressed: string[] = []
    const betts = candidate('Mookie Betts', { affiliations: 'Demo Hawks' })
    await mount(
      <CandidateCard candidate={betts} onPress={() => pressed.push('choose')} />
    )
    expect(text()).includes('Demo Hawks')
    expect(find('Add Mookie B to this season')).equals(undefined)
    await press('Choose Mookie B')
    await unmount()

    await mount(
      <CandidateCard
        candidate={betts}
        action="add"
        onPress={() => pressed.push('add')}
      />
    )
    expect(find('Choose Mookie B')).equals(undefined)
    const card = find('Add Mookie B to this season')!
    const words = [...card.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
      node => node.textContent === 'Add'
    )!
    // Green, as the plan has it, and read on the card.
    const probe = document.createElement('i')
    probe.style.color = tsBallpark.successColor
    expect(words.style.color).equals(probe.style.color)
    await press('Add Mookie B to this season')
    expect(pressed).deep.equals(['choose', 'add'])
  })
})
