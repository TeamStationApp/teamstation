/* eslint-disable @typescript-eslint/unbound-method -- The division order tests swap an AccessibilityInfo function and put it back. */
import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Platform } from 'react-native'
import Animated from 'react-native-reanimated'

import { TeamStationClient } from '../../common/api'
import type {
  UmpireDivision,
  UmpireLevel,
  UmpirePerson
} from '../../common/umpires'
import { onAndroid } from '../../test/androidFrames'
import { CoverableScene, coverAndReveal } from '../../test/coverableScene'
import { copyOf } from '../../test/fadingCopy'
import { propsAbove, propsOf } from '../../test/fiberProps'
import { responderDrag } from '../../test/responderDrag'
import { steadily } from '../../test/steadyClock'
import {
  fixtureCertifications,
  fixtureCounts,
  fixtureTypes
} from '../../test/umpireTypes'
import { Checkbox } from '../components/Checkbox'
import { PickerDialog } from '../components/PickerDialog'
import { Reveal, type RevealProps } from '../components/Reveal'
import { SlideSlot, type SlideSlotProps } from '../components/SlideSlot'
import { RosterDrag, RosterDragGroup } from '../scoring/RosterDrag'
import { SortGrip } from '../scoring/SortGrip'
import { getTheme, ThemeProvider } from '../theme/ThemeContext'
import {
  LeagueUmpiresScreen,
  selectedRange,
  umpireNameWidth
} from './LeagueUmpiresScreen'
import { UmpireLevelsScreen } from './UmpireLevelsScreen'
import {
  moveDivision,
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
    divisions: UmpireDivision[]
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
    const divisions: UmpireDivision[] = [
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
    client.umpireRequirements = async () => divisions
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
    return { client, levels, people, divisions, changes }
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
  it('enables the division requirements on coming back with a level and a type', async () => {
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

  it('reads the divisions again on coming back from an edit', async () => {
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
    // What was ticked went to that edit: the next division starts clean.
    expect(target('Select Spring').getAttribute('aria-checked')).equals('false')
    // Next collapses out.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 400))
    })
    expect(document.body.textContent).not.contains('Next')
  })

  it('grows a re-read’s changes in place: a row’s requirements, a division added, one dropped, the error line', async () => {
    const f = fixture()
    f.divisions.push({
      id: 'fall',
      name: 'Fall',
      logoUrl: null,
      leagueId: 'lea_demo',
      leaguePictureUrl: null,
      requirement: null
    })
    let fail = false
    f.client.umpireRequirements = async () => {
      if (fail) throw new Error('The requirements could not load.')
      return f.divisions.slice()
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
    const detail = (id: string): HTMLElement =>
      document.querySelector<HTMLElement>(
        `[data-testid="division-requirements-${id}"]`
      )!
    const rowReveal = (id: string): RevealProps =>
      propsAbove<RevealProps>(detail(id), Reveal)[1]
    // Each row's detail in a Reveal that resizes; the first read stands.
    const springDetail = detail('spring')
    expect(propsAbove<RevealProps>(springDetail, Reveal)[0].resizes).equals(
      true
    )
    expect(rowReveal('spring').appear).equals(false)
    expect(rowReveal('fall').appear).equals(false)
    // Read again: Spring gains requirements, Summer joins, Fall leaves.
    const required: UmpireDivision = {
      ...f.divisions[0],
      requirement: { levelId: 'majors', levelName: 'majors', types: [] }
    }
    f.divisions.splice(0, f.divisions.length, required, {
      id: 'summer',
      name: 'Summer',
      logoUrl: null,
      leagueId: 'lea_demo',
      leaguePictureUrl: null,
      requirement: null
    })
    await coverAndReveal()
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    // The same node, its hint given way to the level.
    expect(detail('spring')).equals(springDetail)
    expect(springDetail.textContent).contains('majors')
    expect(rowReveal('summer').appear).equals(true)
    if (detail('fall') != null) expect(rowReveal('fall').shown).equals(false)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 600))
    })
    expect(detail('fall')).equals(null)
    // A failed read grows the error line in; it keeps its words as it goes.
    fail = true
    await coverAndReveal()
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    const line = [...document.querySelectorAll('[role="alert"]')].find(n =>
      (n.textContent ?? '').includes('could not load')
    )!
    expect(propsAbove<RevealProps>(line, Reveal)[0].shown).equals(true)
  })

  it('hides Next until selection and applies above the chosen divisions', async () => {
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
        divisionIds={chosen}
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
        'Apply umpire requirements to the below divisions'
      )
    ).lessThan(document.body.textContent!.indexOf('Spring'))
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <UmpireRequirementsScreen
            client={f.client}
            league="demo"
            divisionIds={[...chosen]}
            onNext={() => undefined}
            onApplied={() => {
              applied = true
            }}
          />
        </ThemeProvider>
      )
    })
    await press('Apply umpire requirements to the below divisions')
    expect(applied).equals(true)
    expect(f.changes).deep.equals([
      {
        divisionIds: ['spring'],
        levelId: 'majors',
        types: fixtureCounts(false, 1, 1)
      }
    ])
  })
  it('keeps the level and count dialog drawn, shown only while a picker is open', async () => {
    const f = fixture()
    await mount(
      <UmpireRequirementsScreen
        client={f.client}
        league="demo"
        divisionIds={['spring']}
        onNext={() => undefined}
        onApplied={() => undefined}
      />
    )
    const visible = (): boolean[] =>
      propsOf<{ visible?: boolean }>(PickerDialog).map(
        props => props.visible ?? true
      )
    expect(visible()).deep.equals([false])
    await press('Required Plate')
    expect(visible()).deep.equals([true])
    await press('Done')
    expect(visible()).deep.equals([false])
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
  it('summarizes saved per-type requirements on the division list', async () => {
    const f = fixture()
    f.divisions[0].requirement = {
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
      '[data-testid="division-requirements-spring"]'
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
    // Its words fade to their full colour.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 300))
    })
    expect(
      getComputedStyle(
        target('Manage Umpire Levels').firstElementChild!.firstElementChild!
      ).color
    ).not.equals(mutedColor)
    await press('Enable Team Credits')
    for (const label of [
      'Manage Umpire Levels',
      'Set Division Requirements',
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
    expect(target('Enable Team Credits').getAttribute('aria-checked')).equals(
      'true'
    )
    expect(target('Enable Team Credits').getAttribute('aria-disabled')).equals(
      'true'
    )
    await press('Enable Team Credits')
    expect(settings.credits).equals(true)
    await press('Manage Umpires')
    expect(opened).length(4)
    await press('Enable umpire management')
    expect(settings.credits).equals(true)
  })
  it(
    'grows a refused save’s line in, collapses it as the next starts, and tells the page of each',
    steadily(async () => {
      const f = fixture()
      let refuse = true
      f.client.umpireSettings = async () => ({
        management: true,
        credits: false
      })
      f.client.setUmpireSettings = async (_l, next) => {
        if (refuse) throw new Error('Umpires offline')
        return { management: true, credits: false, ...next }
      }
      let moves = 0
      await mount(
        <UmpireSettingsCard
          client={f.client}
          league="demo"
          onOpen={() => undefined}
          onMoves={() => {
            moves++
          }}
        />
      )
      expect(moves).equals(0)
      const held = (): RevealProps => propsOf<RevealProps>(Reveal)[0]
      expect(held().shown).equals(false)
      await press('Enable Team Credits')
      expect(held().shown).equals(true)
      expect(document.querySelector('[role="alert"]')?.textContent).equals(
        'Umpires offline'
      )
      expect(moves).equals(1)
      refuse = false
      await press('Enable Team Credits')
      expect(held().shown).equals(false)
      expect(moves).equals(2)
    })
  )
  for (const [label, saved] of [
    ['Enable umpire management', { management: false }],
    ['Enable Team Credits', { credits: true }]
  ] as const)
    it(`saves ${label} once however often its row is pressed`, async () => {
      const f = fixture()
      let settings = { management: true, credits: false }
      const saves: unknown[] = []
      let release!: () => void
      f.client.umpireSettings = async () => settings
      f.client.setUmpireSettings = async (_l, next) => {
        saves.push(next)
        await new Promise<void>(resolve => {
          release = resolve
        })
        return (settings = { ...settings, ...next })
      }
      await mount(
        <UmpireSettingsCard
          client={f.client}
          league="demo"
          onOpen={() => undefined}
        />
      )
      const was = target(label).getAttribute('aria-checked')
      await press(label)
      expect(target(label).getAttribute('aria-disabled')).equals('true')
      await press(label)
      await act(async () => {
        target(label).dispatchEvent(
          new window.KeyboardEvent('keydown', { key: ' ', bubbles: true })
        )
      })
      expect(saves).deep.equals([saved])
      await act(async () => {
        release()
      })
      expect(target(label).getAttribute('aria-checked')).equals(
        was === 'true' ? 'false' : 'true'
      )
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
      target('Set Division Requirements').getAttribute('aria-disabled')
    ).equals('true')
    await press('Set Division Requirements')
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

  describe('the league’s division order', () => {
    const reduceMotion = AccessibilityInfo.isReduceMotionEnabled
    afterEach(() => {
      AccessibilityInfo.isReduceMotionEnabled = reduceMotion
    })
    function division(id: string, name: string): UmpireDivision {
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
    /** Three divisions, and every order saved. */
    async function threeDivisions(
      motion: 'reduced' | 'full' = 'reduced'
    ): Promise<{ f: ReturnType<typeof fixture>; saves: string[][] }> {
      AccessibilityInfo.isReduceMotionEnabled = async () => motion === 'reduced'
      const f = fixture()
      f.divisions.push(division('summer', 'Summer'), division('fall', 'Fall'))
      const saves: string[][] = []
      f.client.setUmpireDivisionPriority = async (_league, ids) => {
        saves.push(ids)
        const saved = ids.map((id, i) => ({
          ...f.divisions.find(s => s.id === id)!,
          priority: i + 1
        }))
        f.divisions.splice(0, f.divisions.length, ...saved)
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
        ...document.querySelectorAll('[data-testid^="division-requirements-"]')
      ].map(n => n.parentElement!.firstElementChild!.textContent!)
    }
    function sortButton(): HTMLElement {
      return document.querySelector<HTMLElement>(
        '[data-testid="division-priority-sort"]'
      )!
    }
    /** Long enough for the list, with Reduce Motion, to fade out and in. */
    async function faded(): Promise<void> {
      // A scope for each half: what the first half sets is drawn as it closes.
      for (let half = 0; half < 2; half++)
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 130))
        })
    }
    async function sort(): Promise<void> {
      await act(async () => {
        sortButton().click()
      })
      await faded()
    }
    async function cancelSort(): Promise<void> {
      await press('Cancel sorting divisions')
      await faded()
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
        `[data-roster-target="division-${index}"]`
      )!
    }
    /** The text node drawn as exactly `words`. */
    const words = (text: string): HTMLElement =>
      [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
        node => node.textContent === text
      )!
    /** Whether Next's Reveal is on. */
    const nextShown = (): boolean => {
      const next = words('Next')
      return (
        next != null &&
        (propsAbove<RevealProps>(next, Reveal)[0]?.shown ?? false)
      )
    }
    it('puts a division at an insertion point, counted in the list as it stands', () => {
      expect(moveDivision(['a', 'b', 'c'], 1, 0)).deep.equals(['b', 'a', 'c'])
      expect(moveDivision(['a', 'b', 'c'], 0, 3)).deep.equals(['b', 'c', 'a'])
      expect(moveDivision(['a', 'b', 'c'], 0, 2)).deep.equals(['b', 'a', 'c'])
      expect(moveDivision(['a', 'b', 'c'], 2, -4)).deep.equals(['c', 'a', 'b'])
      expect(moveDivision(['a', 'b', 'c'], 1, 9)).deep.equals(['a', 'c', 'b'])
      const list = ['a']
      expect(moveDivision(list, 3, 0)).equals(list)
    })
    it('offers Sort on a list of two or more divisions, not on one nor on the edit', async () => {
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
      f.divisions.push(division('summer', 'Summer'))
      await mount(
        <UmpireRequirementsScreen
          client={f.client}
          league="demo"
          onNext={() => undefined}
          onApplied={() => undefined}
        />
      )
      expect(sortButton().getAttribute('aria-label')).equals('Sort divisions')
      expect(sortButton().textContent).equals('Sort')
      // At the list's upper right: after the line above the list, before it.
      const text = document.body.textContent!
      expect(text.indexOf('Select divisions to apply umpire needs.')).lessThan(
        text.indexOf('Sort')
      )
      expect(text.indexOf('Sort')).lessThan(text.indexOf('Spring'))
      await mount(
        <UmpireRequirementsScreen
          client={f.client}
          league="demo"
          divisionIds={['spring', 'summer']}
          onNext={() => undefined}
          onApplied={() => undefined}
        />
      )
      expect(document.body.textContent).contains('Summer')
      expect(sortButton()).equals(null)
    })
    it(
      'shows grips, a red Cancel and Save, and hides the checkboxes and Next',
      steadily(async () => {
        await threeDivisions()
        await press('Select Spring')
        expect(document.body.textContent).contains('Next')
        expect(document.querySelectorAll('[data-roster-grip]')).length(0)
        await sort()
        expect(document.querySelectorAll('[data-roster-grip]')).length(3)
        // Each grip is the shared SortGrip, shown.
        const grips = document.querySelectorAll<HTMLElement>(
          '[data-testid="sort-grip"]'
        )
        expect(grips).length(3)
        for (const grip of grips)
          expect(grip.getAttribute('aria-hidden')).not.equals('true')
        for (const name of ['Spring', 'Summer', 'Fall']) {
          expect(target(`Drag ${name}`).textContent).equals('≡')
          expect(target(`Reorder ${name}`).getAttribute('role')).equals('group')
          // A screen reader is told it moves a division, not a lineup row.
          expect(
            target(`Reorder ${name}`).getAttribute('aria-roledescription')
          ).equals('draggable division row')
        }
        // The checkboxes and Next have gone: each in its Reveal, not shown.
        for (const box of document.querySelectorAll('[aria-label^="Select "]'))
          expect(box.closest('[aria-hidden="true"]')).not.equals(null)
        expect(nextShown()).equals(false)
        expect(sortButton().textContent).equals('Cancel')
        expect(sortButton().getAttribute('aria-label')).equals(
          'Cancel sorting divisions'
        )
        const cancel = [...sortButton().querySelectorAll('div')].find(
          n => n.textContent === 'Cancel' && n.children.length === 0
        )!
        expect(getComputedStyle(cancel).color).equals('rgb(186, 26, 26)')
        const save = document.querySelector<HTMLElement>(
          '[data-testid="division-priority-save"]'
        )!
        expect(save.textContent).equals('Save')
        expect(save.getAttribute('aria-label')).equals(
          'Save the division order'
        )
        expect(getComputedStyle(save).alignSelf).equals('flex-start')
        // Below the list.
        expect(
          save.compareDocumentPosition(row(2)) &
            window.Node.DOCUMENT_POSITION_PRECEDING
        ).not.equals(0)
        // Cancel leaves reorder mode with what was ticked still ticked.
        await sort()
        expect(document.querySelectorAll('[data-roster-grip]')).length(0)
        // The grips are still drawn, with no width, hidden.
        for (const grip of document.querySelectorAll<HTMLElement>(
          '[data-testid="sort-grip"]'
        )) {
          expect(grip.getAttribute('aria-hidden')).equals('true')
          expect(parseFloat(grip.style.width)).equals(0)
        }
        expect(target('Select Spring').getAttribute('aria-checked')).equals(
          'true'
        )
        expect(nextShown()).equals(true)
      })
    )
    it('keeps one drag wrapper per row through Sort, Cancel and Save, with no drag outside Sort', async () => {
      await threeDivisions()
      const wrappers = (): HTMLElement[] => [
        ...document.querySelectorAll<HTMLElement>(
          '[data-roster-target^="division-"]'
        )
      ]
      const before = wrappers()
      expect(before).length(3)
      expect(propsOf(RosterDragGroup)).length(1)
      for (const node of before) {
        expect(node.getAttribute('data-roster-player')).equals(null)
        expect(node.getAttribute('aria-label')).equals(null)
        expect(node.getAttribute('tabindex')).equals(null)
        expect(node.getAttribute('aria-disabled')).equals(null)
      }
      for (const props of propsOf<{
        playerId?: number
        label?: string
        onDropPlayer?: unknown
        onReorder?: unknown
        disabled?: boolean
      }>(RosterDrag)) {
        expect(props.playerId).equals(undefined)
        expect(props.label).equals(undefined)
        expect(props.onDropPlayer).equals(undefined)
        expect(props.onReorder).equals(undefined)
        expect(props.disabled ?? false).equals(false)
      }
      // Each grip is drawn throughout, shown only in Sort.
      expect(
        propsOf<{ shown: boolean }>(SortGrip).map(props => props.shown)
      ).deep.equals([false, false, false])
      await sort()
      expect(wrappers()).deep.equals(before)
      expect(propsOf(RosterDragGroup)).length(1)
      expect(
        propsOf<{ shown: boolean }>(SortGrip).map(props => props.shown)
      ).deep.equals([true, true, true])
      expect(before[0].getAttribute('data-roster-player')).equals('1')
      await cancelSort()
      expect(wrappers()).deep.equals(before)
      expect(before[0].getAttribute('data-roster-player')).equals(null)
      await sort()
      await press('Save the division order')
      await faded()
      expect(wrappers()).deep.equals(before)
      expect(propsOf(RosterDragGroup)).length(1)
      expect(
        propsOf<{ shown: boolean }>(SortGrip).map(props => props.shown)
      ).deep.equals([false, false, false])
    })

    it('on Android, holds the rows for a frame with their move on Cancel, then puts them back', async () => {
      await threeDivisions('full')
      await sort()
      const before = names()
      await key(row(2), ' ')
      await key(row(2), 'ArrowUp')
      await key(row(2), 'Enter')
      const sorted = [before[0], before[2], before[1]]
      expect(names()).deep.equals(sorted)
      const moves = (): boolean =>
        propsAbove<RevealProps>(row(0), Reveal).some(
          props => props.layout != null
        )
      expect(moves()).equals(false)
      const android = onAndroid()
      try {
        await press('Cancel sorting divisions')
        expect(names()).deep.equals(sorted)
        expect(moves()).equals(true)
        await android.frame()
        expect(names()).deep.equals(before)
        expect(moves()).equals(true)
      } finally {
        android.restore()
      }
    })

    it('draws the checkboxes, Save and Next each in a Reveal that follows Sort and the selection', async () => {
      await threeDivisions()
      const rowGap = getTheme().rem(getTheme().spaceMdRem)
      const slots = (): SlideSlotProps[] => propsOf<SlideSlotProps>(SlideSlot)
      const checkboxShown = (): boolean[] => slots().map(slot => slot.shown)
      expect(slots().map(slot => [slot.width, slot.gapBefore])).deep.equals(
        [0, 1, 2].map(() => [48, rowGap])
      )
      const saveShown = (): boolean => {
        const save = document.querySelector(
          '[data-testid="division-priority-save"]'
        )
        return (
          save != null &&
          (propsAbove<RevealProps>(save, Reveal)[0]?.shown ?? false)
        )
      }
      expect(checkboxShown()).deep.equals([true, true, true])
      expect(saveShown()).equals(false)
      expect(nextShown()).equals(false)
      await press('Select Spring')
      expect(nextShown()).equals(true)
      await sort()
      expect(checkboxShown()).deep.equals([false, false, false])
      // At rest in Sort: no width, the row's gap given back, no checkbox.
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 300))
      })
      for (const node of document.querySelectorAll<HTMLElement>(
        '[data-testid="slide-slot"]'
      )) {
        expect(node.getAttribute('aria-hidden')).equals('true')
        expect(parseFloat(node.style.width)).equals(0)
        expect(parseFloat(node.style.marginLeft)).equals(-rowGap)
      }
      expect(document.querySelector('[aria-label^="Select "]')).equals(null)
      expect(saveShown()).equals(true)
      expect(nextShown()).equals(false)
      await cancelSort()
      expect(checkboxShown()).deep.equals([true, true, true])
      expect(saveShown()).equals(false)
      expect(nextShown()).equals(true)
    })

    it('fades Sort into Cancel and back in the one button, which keeps the focus', async () => {
      await threeDivisions()
      const control = document.querySelector<HTMLElement>(
        '[data-testid="division-priority-sort"]'
      )!
      const words = (text: string): HTMLElement =>
        [...control.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
          node => node.textContent === text
        )!
      expect(copyOf(words('Sort')).opacity).equals(1)
      control.focus()
      for (const [name, now, old] of [
        ['Sort divisions', 'Cancel', 'Sort'],
        ['Cancel sorting divisions', 'Sort', 'Cancel']
      ]) {
        await press(name)
        expect(copyOf(words(now)).opacity).lessThan(1)
        expect(copyOf(words(now)).leaving).equals(false)
        expect(copyOf(words(old)).leaving).equals(true)
        expect(
          document.querySelectorAll('[data-testid="division-priority-sort"]')
        ).length(1)
        expect(document.activeElement).equals(control)
        await faded()
      }
    })
    it(
      'slides the grips in when motion is not reduced, and out on Cancel',
      steadily(async () => {
        await threeDivisions('full')
        const card = (): Element | null =>
          document.querySelector('[data-testid="division-priority-row-spring"]')
        const drawn = card()
        expect(drawn).not.equals(null)
        await sort()
        // The same row, never mounted again, or nothing in it could move.
        expect(card() === drawn).equals(true)
        expect(document.querySelectorAll('[data-roster-grip]')).length(3)
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 300))
        })
        expect(target('Drag Spring').textContent).equals('≡')
        // Cancel slides them back out, the rows drawn throughout.
        await press('Cancel sorting divisions')
        expect(document.querySelectorAll('[data-roster-grip]')).length(3)
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 300))
        })
        expect(document.querySelectorAll('[data-roster-grip]')).length(0)
        expect(names()).length(3)
        expect(card() === drawn).equals(true)
      })
    )
    it('moves a division with the keyboard: Space, an arrow, Enter', async () => {
      const { saves } = await threeDivisions()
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
      await press('Save the division order')
      expect(saves).deep.equals([['fall', 'summer', 'spring']])
    })
    it('lets a row held from the keyboard go as Sort ends, by Cancel or Save', async () => {
      await threeDivisions()
      const read = names()
      expect(read).length(3)
      for (const end of [
        'Cancel sorting divisions',
        'Save the division order'
      ]) {
        await sort()
        await key(row(0), ' ')
        await key(row(0), 'ArrowDown')
        expect(row(0).getAttribute('aria-description')).includes('Grabbed')
        expect(row(0).style.outline).includes('solid')
        await press(end)
        await faded()
        expect(row(0).getAttribute('aria-description'), end).equals(null)
        expect(row(0).style.outline, end).equals('')
        // The next Sort's first Space picks the row up: it moves nothing.
        await sort()
        await key(row(0), ' ')
        expect(names(), end).deep.equals(read)
        expect(row(0).getAttribute('aria-description')).includes('Grabbed')
        await cancelSort()
      }
    })
    it('drops a dragged division before or after a row', async () => {
      const { saves } = await threeDivisions()
      await sort()
      const box = (index: number): DOMRect => {
        // The rows abut in their card.
        const rect = { x: 0, y: index * 60, width: 300, height: 60 }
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
        // Each row, and the box around it and its gap, which a drop aims at.
        for (let i = 0; i < 3; i++)
          for (const node of [row(i), row(i).parentElement!])
            node.getBoundingClientRect = () => box(i)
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
        // The line went with the drop, not at the next look for a hover.
        expect(
          document.querySelector('[aria-label$="insertion point"]')
        ).equals(null)
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 200))
        })
      }
      // Fall, the last, onto the top of the first row: first.
      // The insertion line is a division's, not a lineup's.
      let insertions: Array<string | null> = []
      await drag(2, { x: 20, y: 4 }, () => {
        insertions = [
          ...document.querySelectorAll('[aria-label$="insertion point"]')
        ].map(n => n.getAttribute('aria-label'))
      })
      expect(insertions).deep.equals(['Division insertion point'])
      expect(names()).deep.equals(['Fall', 'Spring', 'Summer'])
      // Fall again, onto the lower half of the last row, which has risen
      // into the lifted card's place: last.
      await drag(0, { x: 20, y: 100 })
      expect(names()).deep.equals(['Spring', 'Summer', 'Fall'])
      // Spring into the gap its own height leaves below the last: last. Then
      // onto the next row's upper half, where it already is: nowhere new.
      await drag(0, { x: 20, y: 150 })
      expect(names()).deep.equals(['Summer', 'Fall', 'Spring'])
      await drag(0, { x: 20, y: 18 })
      expect(names()).deep.equals(['Summer', 'Fall', 'Spring'])
      await drag(2, { x: 20, y: 18 })
      expect(names()).deep.equals(['Spring', 'Summer', 'Fall'])
      await press('Save the division order')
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
    /** The Screen's own scroll view, the page the division list is on. */
    function screenScroll(): HTMLElement {
      let node = document.querySelector<HTMLElement>(
        '[data-testid="division-priority-list"]'
      )
      while (node != null && getComputedStyle(node).overflowY !== 'auto')
        node = node.parentElement
      if (node == null) throw Error('Missing the screen’s scroll view')
      return node
    }
    const scrolls = (page: HTMLElement): boolean =>
      getComputedStyle(page).overflowY !== 'hidden'
    it('U1: in reorder mode, leaves a touch on a division row to the page and lifts from the grip at once', async () => {
      await threeDivisions()
      await sort()
      const page = screenScroll()
      for (let i = 0; i < 3; i++)
        expect(row(i).style.touchAction).equals('auto')
      // A swipe on a row's name scrolls the page and lifts nothing.
      const name = row(0).querySelector(
        '[data-testid^="division-requirements-"]'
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
    it('U2: holds the Screen still while a division is held, and saves a drop as before', async () => {
      const { saves } = await threeDivisions()
      await sort()
      const page = screenScroll()
      const box = (index: number): DOMRect => {
        // The rows abut in their card.
        const rect = { x: 0, y: index * 60, width: 300, height: 60 }
        return {
          ...rect,
          top: rect.y,
          left: rect.x,
          right: rect.x + rect.width,
          bottom: rect.y + rect.height,
          toJSON: () => rect
        }
      }
      // Each row, and the box around it and its gap, which a drop aims at.
      for (let i = 0; i < 3; i++)
        for (const node of [row(i), row(i).parentElement!])
          node.getBoundingClientRect = () => box(i)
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
      await press('Save the division order')
      expect(saves).deep.equals([['fall', 'spring', 'summer']])
    })
    it('U3: glides on from where the page was scrolled to, while a division is held at its foot', async () => {
      await threeDivisions()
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
    it(
      'saves the working order and shows the order the server answers',
      steadily(async () => {
        const { f, saves } = await threeDivisions()
        f.client.setUmpireDivisionPriority = async (_league, ids) => {
          saves.push(ids)
          // The server's answer, whatever was asked, is what the list shows.
          return [division('fall', 'Fall'), division('spring', 'Spring')]
        }
        await sort()
        await key(row(2), ' ')
        await key(row(2), 'ArrowUp')
        await key(row(2), 'Enter')
        await press('Save the division order')
        await faded()
        expect(saves).deep.equals([['spring', 'fall', 'summer']])
        expect(names()).deep.equals(['Fall', 'Spring'])
        expect(document.querySelectorAll('[data-roster-grip]')).length(0)
        expect(sortButton().textContent).equals('Sort')
      })
    )
    it('shows a failed save and stays in reorder mode', async () => {
      const { f } = await threeDivisions()
      f.client.setUmpireDivisionPriority = async () => {
        throw new Error('Only league admins can do that')
      }
      await sort()
      await press('Save the division order')
      expect(document.body.textContent).contains(
        'Only league admins can do that'
      )
      expect(document.querySelectorAll('[data-roster-grip]')).length(3)
    })
    it('restores the order read on Cancel, and saves nothing', async () => {
      const { saves } = await threeDivisions()
      await sort()
      await key(row(0), ' ')
      await key(row(0), 'ArrowDown')
      await key(row(0), 'Enter')
      expect(names()).deep.equals(['Summer', 'Spring', 'Fall'])
      await cancelSort()
      expect(names()).deep.equals(['Spring', 'Summer', 'Fall'])
      expect(saves).deep.equals([])
      // Sort again starts from the order read, not the one cancelled.
      await sort()
      expect(names()).deep.equals(['Spring', 'Summer', 'Fall'])
    })
    for (const os of ['web', 'ios', 'android'] as const)
      it(`with Reduce Motion, fades no row of its own at a drop or a Cancel, whose order changes under the list’s one fade: ${os}`, async () => {
        const own = Object.getOwnPropertyDescriptor(Platform, 'OS')!
        Object.defineProperty(Platform, 'OS', { ...own, value: os })
        try {
          await threeDivisions('reduced')
          const list = document.querySelector(
            '[data-testid="division-priority-list"]'
          )!
          const first = (): Element =>
            list.querySelector('[data-testid^="division-priority-row-"]')!
          const fades = (): boolean =>
            propsAbove<RevealProps>(first(), Reveal)[0].layout != null
          await sort()
          expect(fades()).equals(false)
          await key(row(0), ' ')
          await key(row(0), 'ArrowDown')
          await key(row(0), 'Enter')
          expect(names()).deep.equals(['Summer', 'Spring', 'Fall'])
          expect(fades()).equals(false)
          // Each order seen, with how much of the list shows.
          const seen: Array<[string, number, boolean]> = []
          const look = (): void => {
            seen.push([
              names().join(' '),
              Number(list.parentElement!.style.opacity),
              fades()
            ])
          }
          const watch = new window.MutationObserver(look)
          watch.observe(list.parentElement!, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['style']
          })
          await press('Cancel sorting divisions')
          look()
          await faded()
          watch.disconnect()
          expect(seen[0][0]).equals('Summer Spring Fall')
          const back = seen.find(([order]) => order === 'Spring Summer Fall')!
          expect(back[1]).lessThan(0.05)
          expect(back[2]).equals(false)
          expect(names()).deep.equals(['Spring', 'Summer', 'Fall'])
          // A division that joins later fades the rows it moves again.
          // The web gives a row its fade only in the draw that moves it.
          expect(fades()).equals(os !== 'web')
        } finally {
          Object.defineProperty(Platform, 'OS', own)
        }
      })
    for (const os of ['ios', 'android'] as const)
      it(`with Reduce Motion, has only the row itself fade out as it goes, nothing in the copy a finger holds: ${os}`, async () => {
        const own = Object.getOwnPropertyDescriptor(Platform, 'OS')!
        Object.defineProperty(Platform, 'OS', { ...own, value: os })
        try {
          await threeDivisions('reduced')
          const detail = document.querySelector(
            '[data-testid="division-requirements-spring"]'
          )!
          const row = detail.closest(
            '[data-testid="division-priority-row-spring"]'
          )!
          const fading = (node: Element): number =>
            propsAbove<{ exiting?: unknown }>(node, Animated.View).filter(
              ({ exiting }) => exiting != null
            ).length
          expect(fading(row)).equals(1)
          expect(fading(detail)).equals(1)
        } finally {
          Object.defineProperty(Platform, 'OS', own)
        }
      })
    it(
      'leaves reorder mode when the list is read again on coming back',
      steadily(async () => {
        await threeDivisions()
        await sort()
        expect(document.querySelectorAll('[data-roster-grip]')).length(3)
        await coverAndReveal()
        await faded()
        expect(document.querySelectorAll('[data-roster-grip]')).length(0)
        expect(sortButton().textContent).equals('Sort')
        expect(names()).deep.equals(['Spring', 'Summer', 'Fall'])
      })
    )
  })
})
