import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { TeamStationClient } from '../../common/api'
import type { GroupRef } from '../../common/groupCreation'
import { asSeasonDetail, type SeasonDetail } from '../../common/seasons'
import { seasonPeriodLabel } from '../../common/seasonTimeFrames'
import { ThemeProvider } from '../theme/ThemeContext'
import { SeasonSettingsScreen } from './SeasonSettingsScreen'

let root: Root | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  document.body.replaceChildren()
})

const settle = async (ms = 20): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
const text = (): string => document.body.textContent ?? ''
function button(label: string): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
    node => (node.getAttribute('aria-label') ?? node.textContent) === label
  )
}
async function press(label: string): Promise<void> {
  const node = button(label)
  expect(node, label).not.equals(undefined)
  await act(async () => {
    node!.click()
  })
  await settle()
}
async function fill(label: string, value: string): Promise<void> {
  const input = document.querySelector<HTMLInputElement>(
    `input[aria-label="${label}"]`
  )!
  expect(input, label).not.equals(null)
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}

const season = (divisions: number): SeasonDetail =>
  asSeasonDetail({
    id: 'szn_spring',
    name: 'Spring 2027',
    startsOn: '2027-03-01',
    endsOn: '2027-05-31',
    timezone: 'UTC',
    leagueId: 'lea_demo',
    divisions: Array.from({ length: divisions }, (unused, i) => ({
      id: `sea_${i}`,
      name: `Division ${i}`,
      logoUrl: null,
      leaguePictureUrl: null,
      teams: 0
    })),
    league: { id: 'lea_demo', name: 'Demo League', logoUrl: null },
    canManage: true
  })

interface Fake {
  client: TeamStationClient
  calls: unknown[][]
  fail: { read: boolean; write: boolean }
}
function fake(shown: SeasonDetail): Fake {
  let held = shown
  const f: Fake = {
    client: undefined as unknown as TeamStationClient,
    calls: [],
    fail: { read: false, write: false }
  }
  f.client = {
    season: async () => {
      if (f.fail.read) throw new Error('No such season')
      return held
    },
    updateSeason: async (id: string, fields: { name?: string }) => {
      f.calls.push(['update', id, fields])
      if (f.fail.write) throw new Error('That name is taken')
      held = { ...held, ...fields }
      return held
    },
    deleteSeason: async (id: string) => {
      f.calls.push(['delete', id])
      if (f.fail.write) throw new Error('Move or remove its divisions first')
    }
  } as unknown as TeamStationClient
  return f
}

async function mount(
  f: Fake,
  opened: string[] = [],
  deleted: GroupRef[] = []
): Promise<void> {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <SeasonSettingsScreen
          client={f.client}
          seasonId="szn_spring"
          onOpenTimeFrame={id => opened.push(id)}
          onDeleted={league => deleted.push(league)}
        />
      </ThemeProvider>
    )
  })
  await settle()
}

describe('Season settings', () => {
  it('saves its name, and opens its dates', async () => {
    const f = fake(season(2))
    const opened: string[] = []
    await mount(f, opened)
    expect(text()).includes('Season Settings')
    const name = document.querySelector<HTMLInputElement>(
      'input[aria-label="Season name"]'
    )!
    expect(name.value).equals('Spring 2027')
    expect(button('Save name')!.getAttribute('aria-disabled')).equals('true')
    f.fail.write = true
    await fill('Season name', 'Spring Ball')
    await press('Save name')
    expect(text()).includes('That name is taken')
    f.fail.write = false
    await press('Save name')
    expect(f.calls.at(-1)).deep.equals([
      'update',
      'szn_spring',
      { name: 'Spring Ball' }
    ])
    expect(text()).includes('Name saved')
    // The dates' row, by what they are and where they lead.
    const dates = `${seasonPeriodLabel('2027-03-01', '2027-05-31')}, Time frame`
    await press(dates)
    expect(opened).deep.equals(['szn_spring'])
  })

  it('refuses Delete season while it has divisions, and says why', async () => {
    const f = fake(season(1))
    const deleted: GroupRef[] = []
    await mount(f, [], deleted)
    expect(text()).includes('Move or remove its divisions first')
    const remove = button('Delete season')!
    expect(remove.getAttribute('aria-disabled')).equals('true')
    await press('Delete season')
    expect(f.calls).deep.equals([])
    expect(deleted).deep.equals([])
  })

  it('deletes an empty season and returns to its league', async () => {
    const f = fake(season(0))
    const deleted: GroupRef[] = []
    await mount(f, [], deleted)
    expect(text()).not.includes('Move or remove its divisions first')
    f.fail.write = true
    await press('Delete season')
    expect(text()).includes('Move or remove its divisions first')
    expect(deleted).deep.equals([])
    f.fail.write = false
    await press('Delete season')
    expect(f.calls).deep.equals([
      ['delete', 'szn_spring'],
      ['delete', 'szn_spring']
    ])
    expect(deleted).deep.equals([{ kind: 'league', id: 'lea_demo' }])
  })

  it('says why it could not load, and retries', async () => {
    const f = fake(season(0))
    f.fail.read = true
    await mount(f)
    expect(text()).includes('No such season')
    f.fail.read = false
    await press('Retry season')
    expect(
      document.querySelector<HTMLInputElement>(
        'input[aria-label="Season name"]'
      )?.value
    ).equals('Spring 2027')
  })
})
