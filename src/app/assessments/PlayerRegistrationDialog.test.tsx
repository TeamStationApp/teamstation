import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import {
  fill,
  find,
  mount,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import {
  type NewLeaguePlayer,
  type PlayerDetails,
  PlayerRegistrationDialog
} from './PlayerRegistrationDialog'

afterEach(async () => {
  await unmount()
})

describe('a player registration over another administrator’s change', function () {
  it('shows both dates and a refusal, and offers the chosen date again', async function () {
    const saved: PlayerDetails[] = []
    let closed = 0
    await mount(
      <PlayerRegistrationDialog
        kind="edit"
        playerName="Sam Rivera"
        number="7"
        savedDate="2015-08-16"
        pendingDate={null}
        busy={false}
        error="The registration could not be saved. Try again."
        onSave={details => {
          saved.push(details)
        }}
        onRemove={() => undefined}
        onClose={() => {
          closed++
        }}
      />
    )
    await settle(0)
    const page = text()
    expect(page).includes('Sam Rivera')
    expect(page).includes('Another administrator changed this registration.')
    expect(page).includes('Current birth date2015-08-16')
    expect(page).includes('Your changeClear birth date')
    const alert = document.querySelector('[role="alert"]')
    expect(alert?.textContent).equals(
      'The registration could not be saved. Try again.'
    )
    await press('Apply my change')
    expect(saved).deep.equals([{ number: '7', date: null }])
    expect(find('Keep saved date')).not.equals(undefined)
    await press('Keep saved date')
    expect(closed).equals(1)
  })

  it('has no refusal line until there is one', async function () {
    await mount(
      <PlayerRegistrationDialog
        kind="edit"
        playerName="Sam Rivera"
        number=""
        savedDate={null}
        pendingDate="2015-08-15"
        busy={false}
        error=""
        onSave={() => undefined}
        onRemove={() => undefined}
        onClose={() => undefined}
      />
    )
    await settle(0)
    expect(text()).includes('Current birth dateNot set')
    expect(text()).includes('Your change2015-08-15')
    expect(document.querySelector('[role="alert"]')).equals(null)
  })

  it('creates a player from the name typed, with no birth date until one is chosen', async function () {
    const created: NewLeaguePlayer[] = []
    await mount(
      <PlayerRegistrationDialog
        kind="create"
        busy={false}
        error=""
        onCreate={player => {
          created.push(player)
        }}
        onClose={() => undefined}
      />
    )
    await settle(0)
    await fill('First name', 'Sam')
    await fill('Last name', 'Rivera')
    await press('Add to pool')
    expect(created).deep.equals([{ firstName: 'Sam', lastName: 'Rivera' }])
  })
})

describe('the player dialog’s pages', function () {
  const pages = (): string[] =>
    [...document.querySelectorAll('[data-testid^="registration-page-"]')].map(
      node =>
        node.getAttribute('data-testid')!.slice('registration-page-'.length) +
        (node.getAttribute('aria-hidden') === 'true' ? ' leaving' : '')
    )

  /** A player whose registration another administrator changes on Save. */
  function Edited(): React.ReactElement {
    const [changes, setChanges] = React.useState(0)
    return (
      <PlayerRegistrationDialog
        kind="edit"
        playerName="Sam Rivera"
        number="7"
        savedDate={changes === 0 ? '2015-08-16' : '2015-08-1' + changes}
        pendingDate={changes === 0 ? undefined : '2015-08-20'}
        busy={false}
        error=""
        onSave={() => {
          setChanges(count => count + 1)
        }}
        onRemove={() => undefined}
        onClose={() => undefined}
      />
    )
  }

  it('cross-fade: the calendar, and another administrator’s changes', async function () {
    await mount(<Edited />)
    expect(pages()).deep.equals(['form'])
    await press('Birth date (optional)')
    expect(pages()).deep.equals(['form leaving', 'calendar'])
    await settle(500)
    expect(pages()).deep.equals(['calendar'])
    await press('Cancel date picker')
    expect(pages()).deep.equals(['calendar leaving', 'form'])
    await settle(500)
    expect(pages()).deep.equals(['form'])
    await fill('Tryout number', '8')
    await press('Save')
    expect(pages()).deep.equals(['form leaving', 'conflict:2015-08-11'])
    await settle(500)
    await press('Apply my change')
    expect(pages()).deep.equals([
      'conflict:2015-08-11 leaving',
      'conflict:2015-08-12'
    ])
    await settle(500)
    expect(text()).includes('Current birth date2015-08-12')
    expect(pages()).deep.equals(['conflict:2015-08-12'])
  })
})

describe('a birth date of today', function () {
  const zone = process.env.TZ
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
  })
  // 23:30 UTC on 31 December, just before UTC midnight: already 1 January
  // east of UTC, still 31 December to the west.
  const late = (): Date => new Date(Date.UTC(2025, 11, 31, 23, 30))
  const dialog = (savedDate: string): React.ReactElement => (
    <PlayerRegistrationDialog
      kind="edit"
      playerName="Ted Williams"
      number="9"
      savedDate={savedDate}
      busy={false}
      error=""
      now={late}
      onSave={() => undefined}
      onRemove={() => undefined}
      onClose={() => undefined}
    />
  )
  const refusal = 'Choose a birth date on or before today.'

  it('is the device’s own date east of UTC, though UTC has not reached it', async function () {
    process.env.TZ = 'Asia/Tokyo'
    await mount(dialog('2026-01-01'))
    await settle(0)
    expect(text()).not.includes(refusal)
  })

  it('is still the day before west of UTC, though UTC has passed it', async function () {
    process.env.TZ = 'America/Los_Angeles'
    await mount(dialog('2026-01-01'))
    await settle(0)
    expect(text()).includes(refusal)
    await unmount()
    await mount(dialog('2025-12-31'))
    await settle(0)
    expect(text()).not.includes(refusal)
  })
})
