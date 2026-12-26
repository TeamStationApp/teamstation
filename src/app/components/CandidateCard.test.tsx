import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { candidate } from '../../test/fakeCandidateClient'
import { mount, press, text, unmount } from '../../test/gameFormDom'
import { CandidateCard } from './CandidateCard'

describe('a search result’s card', function () {
  afterEach(unmount)

  it('shows their affiliations, and is chosen by a press', async function () {
    const pressed: string[] = []
    const betts = candidate('Mookie Betts', { affiliations: 'Demo Hawks' })
    await mount(
      <CandidateCard candidate={betts} onPress={() => pressed.push('choose')} />
    )
    expect(text()).includes('Demo Hawks')
    await press('Choose Mookie B')
    expect(pressed).deep.equals(['choose'])
  })
})
