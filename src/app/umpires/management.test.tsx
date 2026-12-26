/* eslint-disable @typescript-eslint/unbound-method -- The season order tests swap an AccessibilityInfo function and put it back. */
import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo } from 'react-native'

import { TeamStationClient } from '../../common/api'
import type {
  UmpireLevel,
  UmpirePerson,
  UmpireSeason
} from '../../common/umpires'
import { CoverableScene, coverAndReveal } from '../../test/coverableScene'
import { isLeaving, motionSettled } from '../../test/motionTesting'
import { responderDrag } from '../../test/responderDrag'
import {
  fixtureCertifications,
  fixtureCounts,
  fixtureTypes
} from '../../test/umpireTypes'
import { Checkbox } from '../components/Checkbox'
import { EXIT_MS } from '../components/stateMotion'
import { ThemeProvider } from '../theme/ThemeContext'
import {
  LeagueUmpiresScreen,
  selectedRange,
  umpireNameWidth
} from './LeagueUmpiresScreen'
import { UmpireLevelsScreen } from './UmpireLevelsScreen'
import {
  moveSeason,
  UmpireRequirementsScreen
} from './UmpireRequirementsScreen'
import { UmpireSettingsCard } from './UmpireSettingsCard'
describe('management.test.tsx', () => {
  let root: Root | undefined
  async function mount(node: React.ReactElement): Promise<void> {
    await act(async () => root?.unmount())
    document.body.replaceChildren()
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(<ThemeProvider>{node}</ThemeProvider>)
    })
  }
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
  })
  function target(label: string): HTMLElement {
    const n = [
      ...document.querySelectorAll<HTMLElement>('[aria-label], [role="button"]')
    ].find(n => (n.getAttribute('aria-label') ?? n.textContent) === label)
    expect(n, label).not.equals(undefined)
    return n!
  }
  async function press(label: string): Promise<void> {
    await act(async () => {
      target(label).click()
    })
  }
  async function fill(label: string, value: string): Promise<void> {
    const input = target(label)
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value'
      )!.set!.call(input, value)
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
  }
  function fixture(): {
    client: TeamStationClient
    levels: UmpireLevel[]
    people: UmpirePerson[]
    seasons: UmpireSeason[]
    changes: unknown[]
  } {
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    const levels = [{ id: 'majors', name: 'majors', position: 0, inUse: true }]
    const people: UmpirePerson[] = [
      {
        id: 'one',
        name: 'Jefferson K',
        avatarUrl: null,
        affiliations: 'Demo Hawks · Guardian of Demo Player',
        certifications: []
      },
      {
        id: 'two',
        name: 'Uma R',
        avatarUrl: null,
        affiliations: 'Demo Hawks',
        certifications: fixtureCertifications('majors', true, false)
      }
    ]
    const seasons: UmpireSeason[] = [
      {
        id: 'spring',
        name: 'Spring',
        logoUrl: null,
        leagueId: 'lea_demo',
        leaguePictureUrl: null,
        requirement: null
      }
    ]
    const changes: unknown[] = []
    client.umpireTypes = async () => fixtureTypes
    client.umpireLevels = async () => levels.slice()
    client.umpirePeople = async (_league, query) =>
      query == null
        ? people.slice()
        : [
            {
              id: 'three',
              name: 'Alex L',
              avatarUrl: null,
              affiliations: 'Demo Hawks',
              certifications: []
            }
          ]
    client.umpireRequirements = async () => seasons
    client.addUmpireLevel = async (_league, name) => {
      const level = { id: name, name, position: levels.length, inUse: false }
      levels.push(level)
      return level
    }
    client.removeUmpireLevel = async (_league, id) => {
      levels.splice(
        levels.findIndex(l => l.id === id),
        1
      )
    }
    client.certifyUmpire = async (_league, id, c) => {
      changes.push([id, c])
      const p = people.find(p => p.id === id)!
      p.certifications = [
        ...p.certifications.filter(v => v.levelId !== c.levelId),
        c
      ]
    }
    client.saveUmpires = async (_league, edits) => {
      changes.push(...edits)
      for (const edit of edits) {
        const index = people.findIndex(p => p.id === edit.userId)
        if (edit.after == null) {
          if (index >= 0) people.splice(index, 1)
        } else if (index >= 0)
          people[index] = {
            ...people[index],
            certifications: edit.after.certifications
          }
        else
          people.push({
            id: edit.userId,
            name: 'Alex L',
            avatarUrl: null,
            affiliations: 'Demo Hawks',
            certifications: edit.after.certifications
          })
      }
      return people.slice()
    }
    client.setUmpireRequirements = async (_league, req) => {
      changes.push(req)
    }
    client.grantUmpire = async (_league, id) => {
      changes.push(id)
    }
    client.revokeUmpire = async (_league, id) => {
      changes.push(id)
      people.splice(
        people.findIndex(p => p.id === id),
        1
      )
    }
    return { client, levels, people, seasons, changes }
  }
  it('preserves labeled checkbox rendering and disabled selection behavior', async () => {
    let presses = 0
    await mount(
      <Checkbox
        label="Select row"
        checked
        onPress={() => {
          presses++
        }}
        disabled
      />
    )
    expect(target('Select row').textContent).contains('Select row')
    expect(target('Select row').getAttribute('aria-checked')).equals('true')
    await press('Select row')
    expect(presses).equals(0)
    await mount(
      <Checkbox
        label="Select row"
        checked={false}
        onPress={() => {
          presses++
        }}
      />
    )
    expect(
      target('Select row').querySelector('[data-testid="checkbox-square"]')!
        .textContent
    ).equals('')
    await press('Select row')
    expect(presses).equals(1)
    await act(async () => {
      target('Select row').dispatchEvent(
        new window.KeyboardEvent('keydown', { key: ' ', bubbles: true })
      )
    })
    expect(presses).equals(2)
    await act(async () => {
      target('Select row').dispatchEvent(
        new window.KeyboardEvent('keydown', {
          key: ' ',
          repeat: true,
          bubbles: true
        })
      )
    })
    expect(presses).equals(2)
  })
  it('removes unused levels immediately and confirms used level removal', async () => {
    const f = fixture()
    await mount(<UmpireLevelsScreen client={f.client} league="demo" />)
    expect(target('Level name').getAttribute('placeholder')).equals(
      'ie. Majors, Minors, AA, AAA'
    )
    expect(target('Level name').getAttribute('autocapitalize')).equals('words')
    expect(
      target('Add Level').compareDocumentPosition(target('Remove majors')) &
        window.Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    await fill('Level name', 'minors')
    await press('Add Level')
    expect(target('Level name').getAttribute('placeholder')).equals(
      'ie. Majors, Minors, AA, AAA'
    )
    await press('Remove minors')
    expect(f.levels.length).equals(1)
    expect(document.body.textContent).not.contains('Remove level')
    await press('Remove majors')
    await press('Cancel')
    expect(f.levels.length).equals(1)
    await press('Remove majors')
    await press('Remove level')
    expect(f.levels.length).equals(0)
  })
  it('uses the same catalog behavior for custom types and protects their dependencies', async () => {
    const f = fixture()
    let types = fixtureTypes.map(t => ({ ...t }))
    f.client.umpireTypes = async () => types.slice()
    f.client.addUmpireType = async (_league, name) => {
      const t = { id: name, name, position: types.length, inUse: false }
      types.push(t)
      return t
    }
    f.client.removeUmpireType = async (_league, id) => {
      types = types.filter(t => t.id !== id)
    }
    await mount(
      <UmpireLevelsScreen client={f.client} league="demo" kind="types" />
    )
    expect(target('Type name').getAttribute('placeholder')).equals(
      'ie. Plate, Field, 1st, 2nd, 3rd'
    )
    await fill('Type name', '1st')
    await press('Add Type')
    await press('Remove 1st')
    expect(types).length(2)
    await press('Remove Plate')
    expect(document.body.textContent).contains(
      'game assignments and their credits'
    )
    await press('Remove type')
    expect(types).length(1)
  })
  it('enables the season requirements on coming back with a level and a type', async () => {
    const f = fixture()
    let levels = 0
    const umpireLevels = f.client.umpireLevels.bind(f.client)
    f.client.umpireLevels = async league => {
      levels++
      return await umpireLevels(league)
    }
    await mount(
      <CoverableScene>
        <UmpireSettingsCard
          client={f.client}
          league="demo"
          onOpen={() => undefined}
        />
      </CoverableScene>
    )
    expect(levels).equals(1)
    await coverAndReveal()
    expect(levels).equals(2)
  })

  it('reads the seasons again on coming back from an edit', async () => {
    const f = fixture()
    const umpireRequirements = f.client.umpireRequirements.bind(f.client)
    let reads = 0
    f.client.umpireRequirements = async league => {
      reads++
      return await umpireRequirements(league)
    }
    await mount(
      <CoverableScene>
        <UmpireRequirementsScreen
          client={f.client}
          league="demo"
          onNext={() => undefined}
          onApplied={() => undefined}
        />
      </CoverableScene>
    )
    expect(reads).equals(1)
    await press('Select Spring')
    expect(target('Select Spring').getAttribute('aria-checked')).equals('true')
    await coverAndReveal()
    expect(reads).equals(2)
    // What was ticked went to that edit: the next season starts clean.
    expect(target('Select Spring').getAttribute('aria-checked')).equals('false')
    expect(document.body.textContent).not.contains('Next')
  })

  it('hides Next until selection and applies above the chosen seasons', async () => {
    const f = fixture()
    let chosen: string[] = []
    await mount(
      <UmpireRequirementsScreen
        client={f.client}
        league="demo"
        onNext={ids => {
          chosen = ids
        }}
        onApplied={() => undefined}
      />
    )
    expect(document.body.textContent).not.contains('Next')
    expect(target('Select Spring').textContent).equals('')
    expect(getComputedStyle(target('Select Spring')).minWidth).equals('48px')
    expect(
      getComputedStyle(
        target('Select Spring').querySelector(
          '[data-testid="checkbox-square"]'
        )!
      ).width
    ).equals('24px')
    await press('Select Spring')
    expect(target('Select Spring').getAttribute('aria-checked')).equals('true')
    await press('Next')
    expect(chosen).deep.equals(['spring'])
    let applied = false
    await mount(
      <UmpireRequirementsScreen
        client={f.client}
        league="demo"
        seasonIds={chosen}
        onNext={() => undefined}
        onApplied={() => {
          applied = true
        }}
      />
    )
    await press('Required Plate')
    await press('Required Plate 0')
    await press('Done')
    await press('Required Field')
    await press('Required Field 2')
    await press('Required Field 1')
    await press('Done')
    await press('Optional Field')
    await press('Optional Field 2')
    await press('Optional Field 1')
    await press('Done')
    await press('Required umpire level')
    await press('Required umpire level majors')
    await press('Done')
    expect(
      document.body.textContent!.indexOf(
        'Apply umpire requirements to the below seasons'
      )
    ).lessThan(document.body.textContent!.indexOf('Spring'))
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <UmpireRequirementsScreen
            client={f.client}
            league="demo"
            seasonIds={[...chosen]}
            onNext={() => undefined}
            onApplied={() => {
              applied = true
            }}
          />
        </ThemeProvider>
      )
    })
    await press('Apply umpire requirements to the below seasons')
    expect(applied).equals(true)
    expect(f.changes).deep.equals([
      {
        seasonIds: ['spring'],
        levelId: 'majors',
        types: fixtureCounts(false, 1, 1)
      }
    ])
  })
  it('manages note definitions with the requested copy and destructive warning', async () => {
    const f = fixture()
    let notes: UmpireLevel[] = []
    f.client.umpireNoteTypes = async () => notes.slice()
    f.client.addUmpireNoteType = async (_league, name) => {
      const note = { id: name, name, position: notes.length, inUse: true }
      notes.push(note)
      return note
    }
    f.client.removeUmpireNoteType = async (_league, id) => {
      notes = notes.filter(n => n.id !== id)
    }
    await mount(
      <UmpireLevelsScreen client={f.client} league="demo" kind="notes" />
    )
    expect(document.body.textContent)
      .contains('Create Per-Game Umpire Notes')
      .and.contains(
        'Create a Notes Type That Can Be Added to Each Game To assist umpires'
      )
    expect(target('Notes Type name').getAttribute('placeholder')).equals(
      'ie. Jersey Color, Venue Contact'
    )
    await fill('Notes Type name', 'Jersey Color')
    await press('Add Notes Type')
    await press('Remove Jersey Color')
    expect(document.body.textContent).contains(
      'Removing notes type “Jersey Color”'
    )
    expect(document.body.textContent).contains(
      'clears its notes from every game'
    )
    await press('Cancel')
    expect(notes).length(1)
    await press('Remove Jersey Color')
    await press('Remove notes type')
    expect(notes).length(0)
  })
  it('summarizes saved per-type requirements on the season list', async () => {
    const f = fixture()
    f.seasons[0].requirement = {
      levelId: 'majors',
      levelName: 'majors',
      types: fixtureCounts(true, 2, 1)
    }
    await mount(
      <UmpireRequirementsScreen
        client={f.client}
        league="demo"
        onNext={() => undefined}
        onApplied={() => undefined}
      />
    )
    expect(document.body.textContent).contains('Plate: 1 required, 0 optional')
    expect(document.body.textContent).contains('Field: 2 required, 1 optional')
    const details = document.querySelector(
      '[data-testid="season-requirements-spring"]'
    )!
    expect(details.parentElement?.textContent).contains('Spring')
    expect(
      details.parentElement?.parentElement?.querySelector(
        '[aria-label="Select Spring"]'
      )
    ).not.equals(null)
  })
  it('gives spare width to names while retaining readable narrow columns', () => {
    expect(umpireNameWidth(1408, 2)).equals(952)
    expect(umpireNameWidth(358, 2)).equals(240)
    expect(umpireNameWidth(0, 0)).equals(240)
  })
  it('keeps long custom certification labels on one line within their column', async () => {
    const { client } = fixture()
    const names = ['First Base Umpire', 'X'.repeat(100)]
    client.umpireTypes = async () =>
      names.map((name, position) => ({
        id: String(position),
        name,
        position,
        inUse: false
      }))
    await mount(<LeagueUmpiresScreen client={client} league="league" />)
    for (const name of names) {
      const label = document.querySelector<HTMLElement>(
        `[aria-label="${name}"]`
      )!
      expect(label.textContent).equals(name)
      expect(label.style.width).equals('100%')
      expect(window.getComputedStyle(label).whiteSpace).equals('nowrap')
      expect(window.getComputedStyle(label).textOverflow).equals('ellipsis')
      expect(
        target(`Jefferson K, majors, ${name}`).getAttribute('role')
      ).equals('button')
    }
  })
  it('sets selected certifications opposite the tapped cell and keeps drag selections', async () => {
    const f = fixture()
    await mount(<LeagueUmpiresScreen client={f.client} league="demo" />)
    expect(document.body.textContent).contains('Jefferson K')
    expect(document.body.textContent).not.contains('Jefferson K.')
    expect(
      target('Jefferson K, majors, Plate').getAttribute('aria-pressed')
    ).equals('false')
    const capability = target('Jefferson K, majors, Plate')
    const circle = capability.querySelector(
      '[data-testid="umpire-certification-circle"]'
    )!
    expect(getComputedStyle(capability).width).equals('48px')
    expect(getComputedStyle(circle).width).equals('30px')
    expect(circle.textContent).equals('')
    expect(getComputedStyle(capability.nextElementSibling!).textAlign).equals(
      'center'
    )
    await press('Select Jefferson K')
    await press('Select Uma R')
    await press('Jefferson K, majors, Plate')
    expect(f.changes).deep.equals([])
    await press('Save')
    expect(
      f.people.every(
        p =>
          p.certifications.find(c => c.typeId === 'uty_plate')?.enabled === true
      )
    ).equals(true)
    await press('Uma R, majors, Plate')
    await press('Save')
    expect(
      f.people.every(
        p =>
          p.certifications.find(c => c.typeId === 'uty_plate')?.enabled !== true
      )
    ).equals(true)
    await press('Select Uma R')
    await press('Uma R, majors, Field')
    await press('Save')
    expect(
      f.people[0].certifications.find(c => c.typeId === 'uty_field')?.enabled
    ).equals(true)
    expect(
      f.people[1].certifications.find(c => c.typeId === 'uty_field')?.enabled
    ).equals(false)
    expect(selectedRange(['a', 'b', 'c'], 0, 2, ['b'])).deep.equals([
      'b',
      'a',
      'c'
    ])
    await fill('Search affiliated people', 'Alex')
    await press('Alex L')
    await press('Save')
    expect(f.people.some(p => p.id === 'three')).equals(true)
    await press('Revoke Uma R')
    await press('Revoke umpire')
    await press('Save')
    expect(f.people.length).equals(2)
  })
  it('surfaces failed candidate searches and retries without changing the query', async () => {
    const f = fixture()
    const search = f.client.umpirePeople.bind(f.client)
    let unavailable = true
    f.client.umpirePeople = async (league, query) => {
      if (query != null && unavailable) throw new Error('Network unavailable')
      return await search(league, query)
    }
    await mount(<LeagueUmpiresScreen client={f.client} league="demo" />)
    await fill('Search affiliated people', 'Alex')
    expect(document.body.textContent).contains('Network unavailable')
    unavailable = false
    await press('Retry search')
    expect(document.body.textContent)
      .contains('Alex L')
      .and.not.contains('Network unavailable')
    expect(target('Revoke Uma R').textContent).equals('Revoke')
  })
  it('draws each umpire’s and each candidate’s affiliation line through the shared line, and none for an empty one', async () => {
    const f = fixture()
    f.people.push({
      id: 'four',
      name: 'Wade B',
      avatarUrl: null,
      affiliations: '',
      certifications: []
    })
    await mount(<LeagueUmpiresScreen client={f.client} league="demo" />)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    const line = (id: string): HTMLElement | null =>
      document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
    expect(line('umpire-affiliation-one')!.textContent).equals(
      'Demo Hawks · Guardian of Demo Player'
    )
    expect(line('umpire-affiliation-two')!.textContent).equals('Demo Hawks')
    expect(line('umpire-affiliation-one-viewport')).not.equals(null)
    expect(line('umpire-affiliation-four')).equals(null)
    expect(line('umpire-affiliation-four-viewport')).equals(null)
    // The table cell's line matches the search row's.
    await fill('Search affiliated people', 'Alex')
    const candidate = line('candidate-affiliation-three')!
    expect(candidate.textContent).equals('Demo Hawks')
    expect(getComputedStyle(candidate).fontSize).equals(
      getComputedStyle(line('umpire-affiliation-two')!).fontSize
    )
    expect(getComputedStyle(candidate).color).equals(
      getComputedStyle(line('umpire-affiliation-two')!).color
    )
  })
  it('gates management actions and persists both settings', async () => {
    const f = fixture()
    let settings = { management: false, credits: false }
    const opened: string[] = []
    f.client.umpireSettings = async () => settings
    f.client.setUmpireSettings = async (_l, next) =>
      (settings = { ...settings, ...next })
    await mount(
      <UmpireSettingsCard
        client={f.client}
        league="demo"
        onOpen={n => opened.push(n)}
      />
    )
    expect(target('Manage Umpire Levels').getAttribute('aria-disabled')).equals(
      'true'
    )
    const mutedColor = getComputedStyle(
      target('Manage Umpire Levels').firstElementChild!.firstElementChild!
    ).color
    await press('Manage Umpire Levels')
    await press('Enable Team Credits')
    expect(opened).deep.equals([])
    expect(settings.credits).equals(false)
    await press('Enable umpire management')
    expect(
      getComputedStyle(
        target('Manage Umpire Levels').firstElementChild!.firstElementChild!
      ).color
    ).not.equals(mutedColor)
    await press('Enable Team Credits')
    for (const label of [
      'Manage Umpire Levels',
      'Set Season Requirements',
      'Manage Umpires',
      'Umpire schedule'
    ])
      await press(label)
    expect(opened).deep.equals([
      'umpireLevels',
      'umpireRequirements',
      'leagueUmpires',
      'umpireSchedule'
    ])
    expect(settings).deep.equals({ management: true, credits: true })
    await press('Enable umpire management')
    expect(settings).deep.equals({ management: false, credits: true })
    expect((target('Enable Team Credits') as HTMLInputElement).disabled).equals(
      true
    )
    await press('Manage Umpires')
    expect(opened).length(4)
    await press('Enable umpire management')
    expect(settings.credits).equals(true)
  })
  it('opens a line under the settings for a save that fails, and closes it with the next', async () => {
    const f = fixture()
    let settings = { management: true, credits: false }
    let refuse = true
    f.client.umpireSettings = async () => settings
    f.client.setUmpireSettings = async (_l, next) => {
      if (refuse) throw new Error('The league changed.')
      return (settings = { ...settings, ...next })
    }
    await mount(
      <UmpireSettingsCard client={f.client} league="demo" onOpen={() => {}} />
    )
    const said = (): Element | undefined =>
      [...document.querySelectorAll('div')].find(
        node =>
          node.childElementCount === 0 &&
          node.textContent === 'The league changed.'
      )
    expect(said()).equals(undefined)
    await press('Enable Team Credits')
    const line = said()
    expect(line).not.equals(undefined)
    expect(isLeaving(line)).equals(false)
    refuse = false
    await press('Enable Team Credits')
    expect(said()).equals(line)
    expect(isLeaving(line)).equals(true)
    await motionSettled()
    expect(said()).equals(undefined)
  })

  it('ends with Send me notifications, under Enable Team Credits, open with management off', async () => {
    const f = fixture()
    f.client.umpireSettings = async () => ({
      management: false,
      credits: false
    })
    const opened: string[] = []
    await mount(
      <UmpireSettingsCard
        client={f.client}
        league="demo"
        onOpen={n => opened.push(n)}
      />
    )
    const rows = [
      ...document.querySelectorAll<HTMLElement>('[aria-label]')
    ].map(n => n.getAttribute('aria-label'))
    const credits = rows.indexOf('Enable Team Credits')
    const send = rows.indexOf(
      'Send me notifications, Receive in-app and push notifications for updates to the umpire schedule'
    )
    expect(credits).greaterThan(-1)
    expect(send).greaterThan(credits)
    expect(rows.slice(send + 1)).deep.equals([])
    const row = document.querySelector<HTMLElement>(
      '[data-testid="umpire-send-me-notifications"]'
    )!
    expect(row.getAttribute('aria-disabled')).not.equals('true')
    await act(async () => {
      row.click()
    })
    expect(opened).deep.equals(['umpireNotifications'])
  })

  it('keeps requirements disabled for an enabled league with no levels', async () => {
    const f = fixture()
    f.levels.length = 0
    f.client.umpireSettings = async () => ({ management: true, credits: false })
    const opened: string[] = []
    await mount(
      <UmpireSettingsCard
        client={f.client}
        league="demo"
        onOpen={n => opened.push(n)}
      />
    )
    expect(
      target('Set Season Requirements').getAttribute('aria-disabled')
    ).equals('true')
    await press('Set Season Requirements')
    expect(opened).deep.equals([])
    expect(
      target('Manage Umpire Levels').getAttribute('aria-disabled')
    ).not.equals('true')
  })
  it('reports a failed mutation and allows retry', async () => {
    const f = fixture()
    f.client.addUmpireLevel = async () => {
      throw new Error('That level already exists')
    }
    await mount(<UmpireLevelsScreen client={f.client} league="demo" />)
    await fill('Level name', 'majors')
    await press('Add Level')
    expect(document.body.textContent).contains('That level already exists')
  })

  it('ignores mouse dragging and toggles individual checkboxes once', async () => {
    const f = fixture()
    await mount(<LeagueUmpiresScreen client={f.client} league="demo" />)
    const square = document.querySelector<HTMLElement>(
      '[data-testid="umpire-select-drag-one"]'
    )!
    await responderDrag(square, [
      [10, 10],
      [10, 170]
    ])
    expect(target('Select Jefferson K').getAttribute('aria-checked')).equals(
      'false'
    )
    await press('Select Jefferson K')
    expect(target('Select Jefferson K').getAttribute('aria-checked')).equals(
      'true'
    )
    await press('Select Jefferson K')
    expect(target('Select Jefferson K').getAttribute('aria-checked')).equals(
      'false'
    )
  })
  it('keeps Save clean for selection and reverted edits, preserves failed drafts, and reloads explicitly', async () => {
    const f = fixture()
    await mount(<LeagueUmpiresScreen client={f.client} league="demo" />)
    const clean = (): boolean =>
      target('Save').getAttribute('aria-disabled') === 'true'
    expect(clean()).equals(true)
    await press('Select Jefferson K')
    expect(clean()).equals(true)
    await press('Jefferson K, majors, Field')
    expect(clean()).equals(false)
    await press('Jefferson K, majors, Field')
    expect(clean()).equals(true)
    await fill('Search affiliated people', 'Alex')
    await press('Alex L')
    expect(clean()).equals(false)
    await press('Revoke Alex L')
    await press('Revoke umpire')
    expect(clean()).equals(true)
    await press('Jefferson K, majors, Field')
    const save = f.client.saveUmpires.bind(f.client)
    f.client.saveUmpires = async () => {
      throw new Error('Save unavailable')
    }
    await press('Save')
    expect(document.body.textContent).contains('Save unavailable')
    expect(clean()).equals(false)
    f.client.saveUmpires = save
    await press('Save')
    expect(clean()).equals(true)
    await press('Jefferson K, majors, Field')
    await press('Reload saved settings')
    await press('Cancel')
    expect(clean()).equals(false)
    await press('Reload saved settings')
    await press('Discard and reload')
    expect(clean()).equals(true)
  })
  it('opens profiles directly when clean and only after an explicit successful save when dirty', async () => {
    const f = fixture()
    const opened: string[] = []
    await mount(
      <LeagueUmpiresScreen
        client={f.client}
        league="demo"
        onOpenPerson={id => {
          opened.push(id)
        }}
      />
    )
    await press('Open profile for Jefferson K')
    expect(opened).deep.equals(['one'])
    await press('Jefferson K, majors, Plate')
    await press('Open profile for Jefferson K')
    await press('Cancel')
    expect(opened.length).equals(1)
    await press('Open profile for Jefferson K')
    await press('Save and open profile')
    expect(opened).deep.equals(['one', 'one'])
    expect(f.changes.length).equals(1)
  })

  describe('the league’s season order', () => {
    const reduceMotion = AccessibilityInfo.isReduceMotionEnabled
    afterEach(() => {
      AccessibilityInfo.isReduceMotionEnabled = reduceMotion
    })
    function season(id: string, name: string): UmpireSeason {
      return {
        id,
        name,
        logoUrl: null,
        leagueId: 'lea_demo',
        leaguePictureUrl: null,
        requirement: null,
        priority: null
      }
    }
    /** Three seasons, and every order saved. */
    async function threeSeasons(
      motion: 'reduced' | 'full' = 'reduced'
    ): Promise<{ f: ReturnType<typeof fixture>; saves: string[][] }> {
      AccessibilityInfo.isReduceMotionEnabled = async () => motion === 'reduced'
      const f = fixture()
      f.seasons.push(season('summer', 'Summer'), season('fall', 'Fall'))
      const saves: string[][] = []
      f.client.setUmpireSeasonPriority = async (_league, ids) => {
        saves.push(ids)
        const saved = ids.map((id, i) => ({
          ...f.seasons.find(s => s.id === id)!,
          priority: i + 1
        }))
        f.seasons.splice(0, f.seasons.length, ...saved)
        return saved
      }
      await mount(
        <CoverableScene>
          <UmpireRequirementsScreen
            client={f.client}
            league="demo"
            onNext={() => undefined}
            onApplied={() => undefined}
          />
        </CoverableScene>
      )
      return { f, saves }
    }
    function names(): string[] {
      return [
        ...document.querySelectorAll('[data-testid^="season-requirements-"]')
      ].map(n => n.parentElement!.firstElementChild!.textContent!)
    }
    function sortButton(): HTMLElement {
      return document.querySelector<HTMLElement>(
        '[data-testid="season-priority-sort"]'
      )!
    }
    /**
     * Sort or Cancel, and the moment the rows take to be drawn the other
     * way: the checkboxes fade out, or the grips slide away, first.
     */
    async function sort(): Promise<void> {
      await act(async () => {
        sortButton().click()
      })
      await settle()
    }
    async function settle(): Promise<void> {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, EXIT_MS + 40))
      })
    }
    async function key(node: HTMLElement, name: string): Promise<void> {
      await act(async () => {
        node.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: name, bubbles: true })
        )
      })
    }
    function row(index: number): HTMLElement {
      return document.querySelector<HTMLElement>(
        `[data-roster-target="season-${index}"]`
      )!
    }
    it('puts a season at an insertion point, counted in the list as it stands', () => {
      expect(moveSeason(['a', 'b', 'c'], 1, 0)).deep.equals(['b', 'a', 'c'])
      expect(moveSeason(['a', 'b', 'c'], 0, 3)).deep.equals(['b', 'c', 'a'])
      expect(moveSeason(['a', 'b', 'c'], 0, 2)).deep.equals(['b', 'a', 'c'])
      expect(moveSeason(['a', 'b', 'c'], 2, -4)).deep.equals(['c', 'a', 'b'])
      expect(moveSeason(['a', 'b', 'c'], 1, 9)).deep.equals(['a', 'c', 'b'])
      const list = ['a']
      expect(moveSeason(list, 3, 0)).equals(list)
    })
    it('offers Sort on a list of two or more seasons, not on one nor on the edit', async () => {
      const f = fixture()
      await mount(
        <UmpireRequirementsScreen
          client={f.client}
          league="demo"
          onNext={() => undefined}
          onApplied={() => undefined}
        />
      )
      expect(sortButton()).equals(null)
      f.seasons.push(season('summer', 'Summer'))
      await mount(
        <UmpireRequirementsScreen
          client={f.client}
          league="demo"
          onNext={() => undefined}
          onApplied={() => undefined}
        />
      )
      expect(sortButton().getAttribute('aria-label')).equals('Sort seasons')
      expect(sortButton().textContent).equals('Sort')
      // At the list's upper right: after the line above the list, before it.
      const text = document.body.textContent!
      expect(text.indexOf('Select seasons to apply umpire needs.')).lessThan(
        text.indexOf('Sort')
      )
      expect(text.indexOf('Sort')).lessThan(text.indexOf('Spring'))
      await mount(
        <UmpireRequirementsScreen
          client={f.client}
          league="demo"
          seasonIds={['spring', 'summer']}
          onNext={() => undefined}
          onApplied={() => undefined}
        />
      )
      expect(document.body.textContent).contains('Summer')
      expect(sortButton()).equals(null)
    })
    it('shows grips, a red Cancel and Save, and hides the checkboxes and Next', async () => {
      await threeSeasons()
      await press('Select Spring')
      expect(document.body.textContent).contains('Next')
      expect(document.querySelectorAll('[data-roster-grip]')).length(0)
      await sort()
      expect(document.querySelectorAll('[data-roster-grip]')).length(3)
      for (const name of ['Spring', 'Summer', 'Fall']) {
        expect(target(`Drag ${name}`).textContent).equals('≡')
        expect(target(`Reorder ${name}`).getAttribute('role')).equals('group')
        // A screen reader is told it moves a season, not a lineup row.
        expect(
          target(`Reorder ${name}`).getAttribute('aria-roledescription')
        ).equals('draggable season row')
      }
      expect(document.querySelector('[aria-label^="Select "]')).equals(null)
      expect(document.body.textContent).not.contains('Next')
      expect(sortButton().textContent).equals('Cancel')
      expect(sortButton().getAttribute('aria-label')).equals(
        'Cancel sorting seasons'
      )
      const cancel = [...sortButton().querySelectorAll('div')].find(
        n => n.textContent === 'Cancel' && n.children.length === 0
      )!
      expect(getComputedStyle(cancel).color).equals('rgb(186, 26, 26)')
      const save = document.querySelector<HTMLElement>(
        '[data-testid="season-priority-save"]'
      )!
      expect(save.textContent).equals('Save')
      expect(save.getAttribute('aria-label')).equals('Save the season order')
      expect(getComputedStyle(save).alignSelf).equals('flex-start')
      // Below the list.
      expect(
        save.compareDocumentPosition(row(2)) &
          window.Node.DOCUMENT_POSITION_PRECEDING
      ).not.equals(0)
      // Cancel leaves reorder mode with what was ticked still ticked.
      await sort()
      expect(document.querySelectorAll('[data-roster-grip]')).length(0)
      expect(target('Select Spring').getAttribute('aria-checked')).equals(
        'true'
      )
      expect(document.body.textContent).contains('Next')
    })
    it('slides the grips in when motion is not reduced, and out on Cancel', async () => {
      await threeSeasons('full')
      await sort()
      expect(document.querySelectorAll('[data-roster-grip]')).length(3)
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 300))
      })
      expect(target('Drag Spring').textContent).equals('≡')
      // Cancel slides them back out before the rows are drawn plain, and the
      // checkboxes fade in after.
      await act(async () => {
        sortButton().click()
      })
      expect(document.querySelectorAll('[data-roster-grip]')).length(3)
      expect(document.querySelector('[aria-label^="Select "]')).equals(null)
      await settle()
      expect(document.querySelectorAll('[data-roster-grip]')).length(0)
      expect(document.querySelectorAll('[aria-label^="Select "]')).length(3)
    })
    it('moves a season with the keyboard: Space, an arrow, Enter', async () => {
      const { saves } = await threeSeasons()
      await sort()
      await key(row(2), ' ')
      await key(row(2), 'ArrowUp')
      await key(row(2), 'Enter')
      expect(names()).deep.equals(['Spring', 'Fall', 'Summer'])
      await key(row(0), ' ')
      await key(row(0), 'ArrowDown')
      await key(row(0), 'ArrowDown')
      await key(row(0), 'Enter')
      expect(names()).deep.equals(['Fall', 'Summer', 'Spring'])
      await press('Save the season order')
      expect(saves).deep.equals([['fall', 'summer', 'spring']])
    })
    it('drops a dragged season before or after a row', async () => {
      const { saves } = await threeSeasons()
      await sort()
      const box = (index: number): DOMRect => {
        const rect = { x: 0, y: index * 60, width: 300, height: 56 }
        return {
          ...rect,
          top: rect.y,
          left: rect.x,
          right: rect.x + rect.width,
          bottom: rect.y + rect.height,
          toJSON: () => rect
        }
      }
      const place = (): void => {
        for (let i = 0; i < 3; i++) row(i).getBoundingClientRect = () => box(i)
      }
      const pointer = async (
        node: Element,
        type: string,
        at: { x: number; y: number }
      ): Promise<void> => {
        const event = new window.MouseEvent(type, {
          bubbles: true,
          clientX: at.x,
          clientY: at.y,
          button: 0
        })
        Object.defineProperties(event, {
          pointerType: { value: 'mouse' },
          pointerId: { value: 1 }
        })
        await act(async () => {
          node.dispatchEvent(event)
          await new Promise(resolve => setTimeout(resolve, 20))
        })
      }
      const drag = async (
        from: number,
        to: { x: number; y: number },
        hovering?: () => void
      ): Promise<void> => {
        place()
        const node = row(from)
        const start = { x: 20, y: from * 60 + 28 }
        await pointer(node, 'pointerdown', start)
        await pointer(node, 'pointermove', { x: 20, y: start.y + 12 })
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 200))
        })
        await pointer(node, 'pointermove', to)
        if (hovering != null) {
          // Long enough for the row to show where a drop would go.
          await act(async () => {
            await new Promise(resolve => setTimeout(resolve, 120))
          })
          hovering()
        }
        await pointer(node, 'pointerup', to)
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 200))
        })
      }
      // Fall, the last, onto the top of the first row: first.
      // The insertion line is a season's, not a lineup's.
      let insertions: Array<string | null> = []
      await drag(2, { x: 20, y: 4 }, () => {
        insertions = [
          ...document.querySelectorAll('[aria-label$="insertion point"]')
        ].map(n => n.getAttribute('aria-label'))
      })
      expect(insertions).deep.equals(['Season insertion point'])
      expect(names()).deep.equals(['Fall', 'Spring', 'Summer'])
      // Fall again, onto the lower half of the last row, which has risen
      // into the lifted card's place: last.
      await drag(0, { x: 20, y: 100 })
      expect(names()).deep.equals(['Spring', 'Summer', 'Fall'])
      await press('Save the season order')
      expect(saves).deep.equals([['spring', 'summer', 'fall']])
    })
    // After a touch a browser sends the emulated mouse events, whose mouseup
    // ends React Native Web's wait for them: without it, the next suite's
    // mouse presses are taken for them and ignored.
    afterEach(async () => {
      await act(async () => {
        document.body.dispatchEvent(
          new window.MouseEvent('mouseup', { bubbles: true })
        )
      })
    })
    /** A one-finger touch event of `type` at `y`, dispatched on `node`. */
    async function touch(
      node: Element,
      type: string,
      y: number
    ): Promise<Event> {
      const e = new window.Event(type, { bubbles: true, cancelable: true })
      const point = { identifier: 1, clientX: 20, clientY: y }
      const lifted = type === 'touchend' || type === 'touchcancel'
      Object.defineProperties(e, {
        touches: { value: lifted ? [] : [point] },
        changedTouches: { value: [point] }
      })
      await act(async () => {
        node.dispatchEvent(e)
        await new Promise(resolve => setTimeout(resolve, 0))
      })
      return e
    }
    async function pause(ms: number): Promise<void> {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, ms))
      })
    }
    /** The Screen's own scroll view, the page the season list is on. */
    function screenScroll(): HTMLElement {
      let node = document.querySelector<HTMLElement>(
        '[data-testid="season-priority-list"]'
      )
      while (node != null && getComputedStyle(node).overflowY !== 'auto')
        node = node.parentElement
      if (node == null) throw Error('Missing the screen’s scroll view')
      return node
    }
    const scrolls = (page: HTMLElement): boolean =>
      getComputedStyle(page).overflowY !== 'hidden'
    it('U1: in reorder mode, leaves a touch on a season row to the page and lifts from the grip at once', async () => {
      await threeSeasons()
      await sort()
      const page = screenScroll()
      for (let i = 0; i < 3; i++)
        expect(row(i).style.touchAction).equals('auto')
      // A swipe on a row's name scrolls the page and lifts nothing.
      const name = row(0).querySelector(
        '[data-testid^="season-requirements-"]'
      )!.parentElement!.firstElementChild!
      await touch(name, 'touchstart', 20)
      const swipe = await touch(name, 'touchmove', 60)
      expect(swipe.defaultPrevented).equals(false)
      await pause(600)
      expect(scrolls(page)).equals(true)
      await touch(name, 'touchend', 60)
      // The grip lifts the row as the touch lands, and the page stops.
      const grip = row(1).querySelector('[data-roster-grip]')!
      await touch(grip, 'touchstart', 80)
      expect(scrolls(page)).equals(false)
      await touch(grip, 'touchcancel', 80)
      expect(scrolls(page)).equals(true)
    })
    it('U2: holds the Screen still while a season is held, and saves a drop as before', async () => {
      const { saves } = await threeSeasons()
      await sort()
      const page = screenScroll()
      const box = (index: number): DOMRect => {
        const rect = { x: 0, y: index * 60, width: 300, height: 56 }
        return {
          ...rect,
          top: rect.y,
          left: rect.x,
          right: rect.x + rect.width,
          bottom: rect.y + rect.height,
          toJSON: () => rect
        }
      }
      for (let i = 0; i < 3; i++) row(i).getBoundingClientRect = () => box(i)
      // Fall, the last, held, then dropped on the top of the first row.
      const fall = row(2)
      await touch(fall, 'touchstart', 148)
      await pause(600)
      expect(scrolls(page)).equals(false)
      const drag = await touch(fall, 'touchmove', 100)
      expect(drag.defaultPrevented).equals(true)
      await touch(fall, 'touchmove', 4)
      await pause(200)
      expect(scrolls(page)).equals(false)
      await touch(fall, 'touchend', 4)
      await pause(200)
      expect(scrolls(page)).equals(true)
      expect(names()).deep.equals(['Fall', 'Spring', 'Summer'])
      await press('Save the season order')
      expect(saves).deep.equals([['fall', 'spring', 'summer']])
    })
    it('U3: glides on from where the page was scrolled to, while a season is held at its foot', async () => {
      await threeSeasons()
      await sort()
      const page = screenScroll()
      const rect = (
        x: number,
        y: number,
        width: number,
        height: number
      ): DOMRect => ({
        x,
        y,
        width,
        height,
        top: y,
        left: x,
        right: x + width,
        bottom: y + height,
        toJSON: () => ({ x, y, width, height })
      })
      page.getBoundingClientRect = () => rect(0, 0, 300, 400)
      Object.defineProperty(page, 'scrollHeight', { value: 2000 })
      Object.defineProperty(page, 'clientHeight', { value: 400 })
      for (let i = 0; i < 3; i++)
        row(i).getBoundingClientRect = () => rect(0, 100 + i * 60, 300, 56)
      // Scrolled by the person, as a swipe leaves it.
      await act(async () => {
        page.scrollTop = 600
        page.dispatchEvent(new window.Event('scroll'))
        await new Promise(resolve => setTimeout(resolve, 50))
      })
      const fall = row(2)
      await touch(fall, 'touchstart', 220)
      await pause(600)
      await touch(fall, 'touchmove', 300)
      await touch(fall, 'touchmove', 430)
      await pause(400)
      const glided = page.scrollTop
      await touch(fall, 'touchend', 430)
      expect(glided).greaterThan(600)
    })
    it('saves the working order and shows the order the server answers', async () => {
      const { f, saves } = await threeSeasons()
      f.client.setUmpireSeasonPriority = async (_league, ids) => {
        saves.push(ids)
        // The server's answer, whatever was asked, is what the list shows.
        return [season('fall', 'Fall'), season('spring', 'Spring')]
      }
      await sort()
      await key(row(2), ' ')
      await key(row(2), 'ArrowUp')
      await key(row(2), 'Enter')
      await press('Save the season order')
      expect(saves).deep.equals([['spring', 'fall', 'summer']])
      expect(names()).deep.equals(['Fall', 'Spring'])
      // The grips slide away, then the rows are drawn plain.
      expect(document.querySelectorAll('[data-roster-grip]')).length(2)
      await settle()
      expect(names()).deep.equals(['Fall', 'Spring'])
      expect(document.querySelectorAll('[data-roster-grip]')).length(0)
      expect(sortButton().textContent).equals('Sort')
    })
    it('shows a failed save and stays in reorder mode', async () => {
      const { f } = await threeSeasons()
      f.client.setUmpireSeasonPriority = async () => {
        throw new Error('Only league admins can do that')
      }
      await sort()
      await press('Save the season order')
      expect(document.body.textContent).contains(
        'Only league admins can do that'
      )
      expect(document.querySelectorAll('[data-roster-grip]')).length(3)
    })
    it('restores the order read on Cancel, and saves nothing', async () => {
      const { saves } = await threeSeasons()
      await sort()
      await key(row(0), ' ')
      await key(row(0), 'ArrowDown')
      await key(row(0), 'Enter')
      expect(names()).deep.equals(['Summer', 'Spring', 'Fall'])
      await press('Cancel sorting seasons')
      expect(names()).deep.equals(['Spring', 'Summer', 'Fall'])
      expect(saves).deep.equals([])
      // Sort again starts from the order read, not the one cancelled.
      await sort()
      expect(names()).deep.equals(['Spring', 'Summer', 'Fall'])
    })
    it('leaves reorder mode when the list is read again on coming back', async () => {
      await threeSeasons()
      await sort()
      expect(document.querySelectorAll('[data-roster-grip]')).length(3)
      await coverAndReveal()
      await settle()
      expect(document.querySelectorAll('[data-roster-grip]')).length(0)
      expect(sortButton().textContent).equals('Sort')
      expect(names()).deep.equals(['Spring', 'Summer', 'Fall'])
    })
  })
})
