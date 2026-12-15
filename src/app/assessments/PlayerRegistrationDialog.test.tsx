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
