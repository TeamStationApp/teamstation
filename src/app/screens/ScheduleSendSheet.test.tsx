import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { TeamStationClient } from '../../common/api'
import { firstStanding, leaves, standingText } from '../../test/fadingCopy'
import {
  buttons,
  mount,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { tapLabel } from '../../test/venueDom'
import { ScheduleSendSheet, type SendDivision } from './ScheduleSendSheet'

const SEND = 'Send divisional notifications'
const DIVISIONS: SendDivision[] = [
  {
    id: 'sea_w',
    name: 'Majors · Westside',
    changed: true,
    checked: true
  },
  { id: 'sea_e', name: 'Majors · Eastside', changed: true, checked: true },
  { id: 'sea_m', name: 'Minors · Eastside', changed: false, checked: false }
]

/** The sheet of a run, over a client that answers each send as it is told. */
async function open(
  answers: Array<Error | undefined>,
  runLeagueIds?: string[]
): Promise<{ asked: unknown[]; sent: () => number }> {
  const asked: unknown[] = []
  let sent = 0
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  client.sendSchedules = async (...args) => {
    asked.push(args)
    const failure = answers.shift()
    if (failure != null) throw failure
    return { teams: 1, released: 0 }
  }
  await mount(
    <ScheduleSendSheet
      client={client}
      leagueId="lea_w"
      runLeagueIds={runLeagueIds}
      divisions={DIVISIONS}
      onClose={() => undefined}
      onSent={() => {
        sent++
      }}
    />
  )
  return { asked, sent: () => sent }
}
const rows = (): string[] =>
  [...document.querySelectorAll('[role="checkbox"]')].map(
    row => `${row.textContent} ${row.getAttribute('aria-checked')}`
  )

describe('the sheet that sends schedule notifications', function () {
  afterEach(unmount)

  it('lists every league of a run, and sends what is ticked with its leagues', async function () {
    const { asked, sent } = await open([undefined], ['lea_e'])
    expect(rows()).length(3)
    expect(rows()[0]).includes('Majors · Westside').and.includes('true')
    expect(rows()[1])
      .includes('Majors · Eastside')
      .and.includes('Changes not sent')
    expect(rows()[2]).includes('Minors · Eastside').and.includes('false')
    expect(rows()[2]).not.includes('Changes not sent')
    await tapLabel('Majors · Westside')
    await tapLabel('Minors · Eastside')
    await press(SEND)
    expect(asked).deep.equals([
      ['lea_w', ['sea_e', 'sea_m'], { runLeagueIds: ['lea_e'] }]
    ])
    expect(sent()).equals(1)
  })

  it('names no other league when there is none, and sends nothing with none ticked', async function () {
    const { asked } = await open([undefined])
    await press(SEND)
    expect(asked).deep.equals([['lea_w', ['sea_w', 'sea_e'], {}]])
    await tapLabel('Majors · Westside')
    await tapLabel('Majors · Eastside')
    expect(
      buttons()
        .find(node => node.getAttribute('aria-label') === SEND)
        ?.getAttribute('aria-disabled')
    ).equals('true')
  })

  it('says why a send was refused, which goes again once one is taken', async function () {
    const { sent } = await open(
      [new Error('Choose divisions of this run.'), undefined],
      ['lea_e']
    )
    await press(SEND)
    const line = document.querySelector('[role="alert"]')!
    expect(line.textContent).equals('Choose divisions of this run.')
    expect(sent()).equals(0)
    await press(SEND)
    // It says what it said while it goes.
    expect(line.textContent).equals('Choose divisions of this run.')
    await settle(500)
    expect(text()).not.includes('Choose divisions of this run.')
    expect(sent()).equals(1)
  })

  it('with Reduce Motion on, fades in a new dialog that says why', async function () {
    const undo = preferMotion(true)
    try {
      await open([new Error('Choose divisions of this run.')])
      await tapLabel('Majors · Westside')
      await settle(400)
      const last = firstStanding('[role="checkbox"]')!
      const ticks = rows()
      await press(SEND)
      expect(leaves(last)).equals(true)
      expect(standingText()).includes('Choose divisions of this run.')
      await settle(400)
      expect(last.isConnected).equals(false)
      // What is ticked stays so.
      expect(rows()).deep.equals(ticks)
    } finally {
      undo()
    }
  })
})
