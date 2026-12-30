import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { userIdOfGumbo } from '../../common/userId'
import { nativeProp } from '../../test/assessmentUiHarness'
import { find, mount, press, text, unmount } from '../../test/gameFormDom'
import { getTheme } from '../theme/ThemeContext'
import { PeopleList, PersonRow } from './PeopleList'

const BADGE = '[data-testid="settings-pill-badge"]'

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

describe('where a person’s badge stands', function () {
  type Person = React.ComponentProps<typeof PersonRow>['person']
  const row = async (person: Partial<Person>): Promise<Element> => {
    await mount(
      <PersonRow
        person={{
          userId: userIdOfGumbo(1),
          shortName: 'Babe Ruth',
          section: 'admin',
          staffRoles: [],
          isHeadCoach: false,
          positions: [],
          avatarUrl: null,
          jersey: null,
          inheritedFrom: { level: 'league', role: 'admin' },
          ...person
        }}
      />
    )
    return document.querySelector(BADGE)!
  }
  /** Whether the badge shares a wrapping box with the name. */
  const wraps = (badge: Element): boolean =>
    getComputedStyle(badge.parentElement!).flexWrap === 'wrap'

  it('may go under the name when nothing else is there', async function () {
    for (const affiliations of [undefined, '']) {
      const badge = await row({ affiliations })
      expect(badge.textContent).equals('League admin')
      expect(wraps(badge), String(affiliations)).equals(true)
      await unmount()
    }
  })

  it('stands straight in the row beside an affiliation line or roles', async function () {
    const lines: Array<[Partial<Person>, string]> = [
      [{ affiliations: 'Guardian of Mookie' }, 'Guardian of Mookie'],
      [{ staffRoles: ['scorekeeper'] }, 'Scorekeeper']
    ]
    for (const [person, line] of lines) {
      const badge = await row(person)
      expect(wraps(badge), line).equals(false)
      const holder = badge.parentElement!
      expect(holder.querySelector('[data-testid="emblem"]'), line).not.equals(
        null
      )
      expect(text()).includes(line)
      await unmount()
    }
  })
})
