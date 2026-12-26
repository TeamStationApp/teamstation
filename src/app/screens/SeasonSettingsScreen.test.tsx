import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { TeamStationClient } from '../../common/api'
import type { GroupRef } from '../../common/groupCreation'
import { asSeasonDetail, type SeasonDetail } from '../../common/seasons'
import { seasonPeriodLabel } from '../../common/seasonTimeFrames'
import { endLeavingDialogs } from '../../test/gameFormDom'
import { SceneShownProvider } from '../components/sceneShown'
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

const season = (divisions: number, canManage = true): SeasonDetail =>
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
    canManage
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
    updateSeason: async (
      id: string,
      fields: { name?: string; startsOn?: string; endsOn?: string }
    ) => {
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

function screen(
  f: Fake,
  deleted: GroupRef[],
  shown: boolean
): React.ReactElement {
  return (
    <ThemeProvider>
      <SceneShownProvider value={shown}>
        <SeasonSettingsScreen
          client={f.client}
          seasonId="szn_spring"
          onDeleted={league => deleted.push(league)}
        />
      </SceneShownProvider>
    </ThemeProvider>
  )
}
async function mount(f: Fake, deleted: GroupRef[] = []): Promise<void> {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(screen(f, deleted, true))
  })
  await settle()
}
/** Covered by another screen, then shown again: it reads again. */
async function showAgain(f: Fake): Promise<void> {
  await act(async () => {
    root!.render(screen(f, [], false))
  })
  await act(async () => {
    root!.render(screen(f, [], true))
  })
  await settle()
}
const nameField = (): HTMLInputElement | null =>
  document.querySelector<HTMLInputElement>('input[aria-label="Season name"]')

describe('Season settings', () => {
  it('saves its name, and its dates from the Time frame row', async () => {
    const f = fake(season(2))
    await mount(f)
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
    // The dates' row reads them, and its calendar saves a new range.
    await press(`Time frame: ${seasonPeriodLabel('2027-03-01', '2027-05-31')}`)
    await act(async () => {
      document
        .querySelector<HTMLElement>('[role="tab"][aria-label="Fall 2027"]')!
        .click()
    })
    await press('Use this range')
    await settle()
    expect(f.calls.at(-1)).deep.equals([
      'update',
      'szn_spring',
      { startsOn: '2027-09-01', endsOn: '2027-11-30' }
    ])
    expect(text()).includes('Dates saved')
    expect(
      button(`Time frame: ${seasonPeriodLabel('2027-09-01', '2027-11-30')}`)
    ).not.equals(undefined)
  })

  it('refuses Delete season while it has divisions, and says why', async () => {
    const f = fake(season(1))
    const deleted: GroupRef[] = []
    await mount(f, deleted)
    expect(text()).includes('Move or remove its divisions first')
    const remove = button('Delete season')!
    expect(remove.getAttribute('aria-disabled')).equals('true')
    await press('Delete season')
    expect(f.calls).deep.equals([])
    expect(deleted).deep.equals([])
  })

  it('asks before it deletes an empty season, then returns to its league', async () => {
    const f = fake(season(0))
    const deleted: GroupRef[] = []
    await mount(f, deleted)
    expect(text()).not.includes('Move or remove its divisions first')
    // One tap only asks; Cancel deletes nothing.
    await press('Delete season')
    expect(text()).includes('Delete Spring 2027?')
    expect(text()).includes('the players added to it go with it')
    expect(text()).includes('This cannot be undone.')
    expect(f.calls).deep.equals([])
    await press('Cancel')
<<<<<<< origin/develop
    // The sheet slides back down before it goes.
    await settle(500)
=======
    await endLeavingDialogs()
>>>>>>> paul/schedulingImprovements
    expect(text()).not.includes('Delete Spring 2027?')
    expect(f.calls).deep.equals([])
    // A refusal is said in the confirmation, which stays to try again.
    f.fail.write = true
    await press('Delete season')
    await press('Delete')
    expect(text()).includes('Move or remove its divisions first')
    expect(text()).includes('Delete Spring 2027?')
    expect(deleted).deep.equals([])
    f.fail.write = false
    await press('Delete')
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
    expect(nameField()?.value).equals('Spring 2027')
  })

  it('keeps a name being typed when it reads again', async () => {
    const f = fake(season(0))
    await mount(f)
    await fill('Season name', 'Spring Ba')
    // The dates' screen, and Back: the read does not put the old name back.
    await showAgain(f)
    expect(nameField()?.value).equals('Spring Ba')
    await press('Save name')
    expect(f.calls).deep.equals([
      ['update', 'szn_spring', { name: 'Spring Ba' }]
    ])
    expect(nameField()?.value).equals('Spring Ba')
    // A name left as it was follows the read: renamed elsewhere.
    await f.client.updateSeason('szn_spring', { name: 'Spring League' })
    await showAgain(f)
    expect(nameField()?.value).equals('Spring League')
  })

  it('offers nothing to change to anyone but the league’s admins', async () => {
    const f = fake(season(0, false))
    await mount(f)
    expect(text()).includes(
      'Only a current administrator can change these settings.'
    )
    expect(nameField()).equals(null)
    for (const gone of ['Save name', 'Delete season'])
      expect(button(gone), gone).equals(undefined)
  })

  it('shows a failed read again in the form’s place', async () => {
    const f = fake(season(0))
    await mount(f)
    expect(button('Delete season')).not.equals(undefined)
    // Deleted elsewhere: the read on its return answers 404.
    f.fail.read = true
    await showAgain(f)
    expect(text()).includes('No such season')
    // The form fades out under it, and is then gone.
    await settle(500)
    expect(nameField()).equals(null)
    expect(button('Delete season')).equals(undefined)
    f.fail.read = false
    await press('Retry season')
    expect(nameField()?.value).equals('Spring 2027')
    // The line above the form closes as the form fades in.
    await settle(500)
    expect(text()).not.includes('No such season')
  })
})
