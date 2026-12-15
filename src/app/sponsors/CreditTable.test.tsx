import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import type { CreditRow } from '../../common/sponsors/sponsorRules'
import { nativeProp } from '../../test/assessmentUiHarness'
import {
  fill,
  find,
  mount,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { getTheme } from '../theme/ThemeContext'
import { CreditTable } from './CreditTable'

afterEach(async () => {
  await unmount()
})

const ROW: CreditRow = {
  id: 'logo_one',
  name: 'Corner Bakery',
  allocation: 40,
  used: 10,
  active: true
}

describe('a sponsor credit table row', function () {
  it('turns Deactivate into the blue Add Game Save while its remaining number is changed, and saves it', async function () {
    const saved: number[] = []
    await mount(
      <CreditTable
        headers={['Logo', 'Games used', 'Games remaining', 'Action']}
        rows={[ROW]}
        renderPicture={() => null}
        onSelect={() => undefined}
        emptyHint="No logos yet"
        allocationProblem={(_, allocation) =>
          allocation > 100 ? 'Too many.' : null
        }
        onSaveAllocation={async (_, allocation) => {
          saved.push(allocation)
        }}
        onDeactivate={() => undefined}
      />
    )
    expect(find('Save remaining, Corner Bakery')).equals(undefined)
    await press('Edit remaining, Corner Bakery')
    await fill('Remaining, Corner Bakery', '25')
    const save = find('Save remaining, Corner Bakery')!
    expect(save).not.equals(undefined)
    expect(nativeProp<string>(save, 'color')).equals(
      getTheme().scoreActionColor
    )
    await press('Save remaining, Corner Bakery')
    await settle(0)
    // 10 used and 25 left.
    expect(saved).deep.equals([35])
    expect(text()).not.includes('Too many.')
  })
})
