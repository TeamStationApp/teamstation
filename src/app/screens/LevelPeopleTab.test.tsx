import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { asRosterEntry, type TeamStationClient } from '../../common/api'
import { userIdOfGumbo } from '../../common/userId'
import { CoverableScene, coverAndReveal } from '../../test/coverableScene'
import { propsOf } from '../../test/fiberProps'
import { motionSettled } from '../../test/motionTesting'
import { StateCrossFade } from '../components/StateCrossFade'
import { ThemeProvider } from '../theme/ThemeContext'
import { LevelPeopleTab } from './LevelPeopleTab'

let root: Root | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  document.body.replaceChildren()
})

const text = (): string => document.body.textContent ?? ''
/** What the tab shows, as the key its change fades on. */
const shows = (): string => propsOf<{ id: string }>(StateCrossFade)[0].id

const person = (
  gumboId: number,
  shortName: string,
  section: 'admin' | 'staff' | 'spectator'
): ReturnType<typeof asRosterEntry> =>
  asRosterEntry({
    userId: userIdOfGumbo(gumboId),
    gumboId,
    shortName,
    jersey: null,
    positions: [],
    isPlayer: false,
    role: 'member',
    section,
    staffRoles: [],
    inheritedFrom: null
  })
const alfonso = person(201, 'Alfonso S', 'staff')
const leo = person(271, 'Leo G', 'admin')

/** A division's tab, whose people each read asks `read` for. */
async function mount(
  read: () => Promise<Array<ReturnType<typeof asRosterEntry>>>,
  kind: 'division' | 'league' = 'division'
): Promise<void> {
  const client = {
    levelPeople: async () => ({
      people: await read(),
      manages: false,
      admin: false
    })
  } as unknown as TeamStationClient
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <CoverableScene>
          <LevelPeopleTab client={client} kind={kind} id="level_demo" />
        </CoverableScene>
      </ThemeProvider>
    )
  })
}

describe('a level’s People tab', function () {
  it('fades from its loading words to the people', async function () {
    let answer = (): void => {}
    await mount(
      async () =>
        await new Promise(resolve => {
          answer = () => {
            resolve([alfonso])
          }
        })
    )
    expect(shows()).equals('loading')
    expect(text()).includes('Loading')
    await act(async () => {
      answer()
    })
    expect(shows()).equals(`filled staff:${alfonso.userId}`)
    // The words go before the people come.
    expect(text()).not.includes('Alfonso S')
    await motionSettled()
    expect(text()).includes('Alfonso S').and.not.includes('Loading')
  })

  it('says why they could not be read, and keeps those shown when a later read fails', async function () {
    let fails = true
    await mount(async () => {
      if (fails) throw new Error('People offline')
      return [alfonso]
    })
    await motionSettled()
    expect(shows()).equals('failed')
    expect(text()).includes('People offline')
    fails = false
    await coverAndReveal()
    await motionSettled()
    expect(text()).includes('Alfonso S').and.not.includes('People offline')
    const filled = shows()
    fails = true
    await coverAndReveal()
    await motionSettled()
    expect(shows()).equals(filled)
    expect(text()).includes('Alfonso S')
  })

  it('fades to the people read again with somebody less, or in another role, and not for the same', async function () {
    let people = [leo, alfonso]
    await mount(async () => people)
    const first = shows()
    await coverAndReveal()
    expect(shows(), 'the same people').equals(first)
    people = [leo]
    await coverAndReveal()
    const less = shows()
    expect(less, 'somebody less').not.equals(first)
    await motionSettled()
    expect(text()).not.includes('Alfonso S')
    people = [{ ...leo, section: 'staff' }]
    await coverAndReveal()
    expect(shows(), 'another role').not.equals(less)
  })

  it('has the same key for a league whose spectators change, which it does not list', async function () {
    let people = [leo]
    await mount(async () => people, 'league')
    const first = shows()
    people = [leo, person(300, 'Hidden S', 'spectator')]
    await coverAndReveal()
    expect(shows()).equals(first)
    expect(text()).not.includes('Hidden S')
  })
})
