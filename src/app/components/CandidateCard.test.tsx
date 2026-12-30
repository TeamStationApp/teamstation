import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'
import { ScrollView } from 'react-native'

import { candidate } from '../../test/fakeCandidateClient'
import { propsOf } from '../../test/fiberProps'
import { mount, press, text, unmount } from '../../test/gameFormDom'
import { CandidateCard } from './CandidateCard'

describe('a search result’s card', function () {
  afterEach(unmount)

  it('is chosen, with their affiliations', async function () {
    let pressed = 0
    await mount(
      <CandidateCard
        candidate={candidate('Mookie Betts', { affiliations: 'Demo Hawks' })}
        onPress={() => {
          pressed++
        }}
      />
    )
    expect(text()).includes('Demo Hawks')
    await press('Choose Mookie B')
    expect(pressed).equals(1)
  })

  it('leaves a tap on its second line to the card, with the keyboard up too', async function () {
    await mount(
      <CandidateCard
        candidate={candidate('Mookie Betts', { affiliations: 'Demo Hawks' })}
        onPress={() => undefined}
      />
    )
    expect(
      propsOf<{ keyboardShouldPersistTaps?: string }>(ScrollView).map(
        props => props.keyboardShouldPersistTaps
      )
    ).deep.equals(['always'])
  })
})
