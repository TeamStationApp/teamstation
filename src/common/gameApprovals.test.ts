import { expect } from 'chai'
import { it } from 'mocha'

import { systemCancelled } from './gameApprovals'

it('recognizes a cleared game anywhere the game can be edited, replaced or withdrawn', () => {
  for (const reason of ['cleared', 'rescheduled', 'replacement', 'withdrawal'])
    expect(systemCancelled(reason)).equals(true)
  for (const reason of ['weather', '', null, undefined])
    expect(systemCancelled(reason)).equals(false)
})
