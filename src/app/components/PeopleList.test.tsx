import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { nativeProp } from '../../test/assessmentUiHarness'
import { find, mount, press, text, unmount } from '../../test/gameFormDom'
import { getTheme } from '../theme/ThemeContext'
import { PeopleList } from './PeopleList'

afterEach(async () => {
  await unmount()
})

describe('a people list’s empty section', function () {
  it('offers its add as the blue Add Game pill under the header, with no card', async function () {
    let pressed = 0
    await mount(
      <PeopleList
        people={[]}
        kept={['staff']}
        adds={{
          staff: {
            label: 'Add Staff',
            accessibilityLabel: 'Add Staff to Demo Playoffs',
            onPress: () => {
              pressed += 1
            }
          }
        }}
      />
    )
    expect(text()).includes('Add Staff')
    const add = find('Add Staff to Demo Playoffs')!
    expect(add.closest('[data-testid="people-add-staff"]')).not.equals(null)
    expect(nativeProp<string>(add, 'color')).equals(getTheme().scoreActionColor)
    await press('Add Staff to Demo Playoffs')
    expect(pressed).equals(1)
  })

  it('draws nothing under an empty kept section with no add', async function () {
    await mount(<PeopleList people={[]} kept={['spectator']} />)
    expect(
      document.querySelector('[data-testid="people-add-spectator"]')
    ).equals(null)
  })
})
