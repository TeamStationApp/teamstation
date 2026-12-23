import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'

import { TeamStationClient } from '../../common/api'
import {
  asGroupDetail,
  asPublicGroup,
  asSearchRow,
  type PublicGroup,
  type SearchRow
} from '../../common/publicGroups'
import { propsAround } from '../../test/drawnProps'
import {
  fill,
  find,
  layOutAll,
  mount,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import {
  byId,
  cameIn,
  endModalMotion,
  fadesOut,
  frame,
  modalMotion,
  modalUp,
  onPlatform,
  shrinksAway,
  tap
} from '../../test/motionDom'
import { Button } from '../components'
import { Reveal } from '../components/Reveal'
import { type SideChoice, TBD } from './gameDraft'
import { orderCustodians, type TeamChoice } from './PlaceholderTeamForm'
import { teamRowContext, TeamSelectorScene } from './TeamSelectorScene'

const row = (fields: Record<string, unknown>): SearchRow =>
  asSearchRow({
    kind: 'team',
    imageUrl: null,
    locality: null,
    ...fields
  })
const owls = row({
  id: 'tem_owls',
  name: 'Demo Owls',
  parentNames: ['Demo League A'],
  divisionNames: ['Demo Regular', 'Demo Fall'],
  staffNames: ['Ichiro', 'Mike T.']
})
const herons = row({
  id: 'tem_herons',
  name: 'Demo Herons',
  locality: {
    city: 'Demo City',
    region: 'Demo Region',
    country: 'US',
    placeId: null,
    timezone: 'UTC'
  }
})
const hawks = row({ id: 'tem_hawks', name: 'Demo Hawks' })
const visitors = row({
  id: 'tem_visitors',
  name: 'Demo Visitors',
  external: true
})
const custodian = asPublicGroup({
  id: 'tem_hawks',
  kind: 'team',
  name: 'Demo Hawks',
  imageUrl: null,
  locality: null
})

interface Asked {
  related: Array<{ teamId?: string; divisionId?: string }>
  searched: string[]
}

function api(
  overrides: Partial<{
    related: () => Promise<SearchRow[]>
    search: (query: string) => Promise<SearchRow[]>
    group: (id: string) => Promise<PublicGroup>
  }> = {}
): { client: TeamStationClient; asked: Asked } {
  const asked: Asked = { related: [], searched: [] }
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  client.relatedTeams = async anchor => {
    asked.related.push(anchor)
    return await (overrides.related?.() ?? [owls, hawks, owls, herons])
  }
  client.discoverGroups = async (_kind, query = '') => {
    asked.searched.push(query)
    return await (overrides.search?.(query) ?? [visitors])
  }
  client.group = async ref =>
    asGroupDetail({
      nonMemberView: false,
      group: await (overrides.group?.(ref.id) ??
        asPublicGroup({ ...owls, id: ref.id })),
      parents: [],
      children: [],
      competingTeams: [],
      participatingDivisions: [],
      staff: [],
      games: [],
      canManage: ref.id !== 'tem_herons'
    })
  client.citySuggestions = async () => ({
    provider: 'geonames',
    attribution: 'GeoNames',
    suggestions: [
      { id: 'place-1', primary: 'Springfield', secondary: 'Demo Region, US' }
    ]
  })
  client.location = async () => ({
    city: 'Springfield',
    region: 'Demo Region',
    country: 'US',
    placeId: 'place-1',
    timezone: 'America/Chicago'
  })
  return { client, asked }
}

async function open(
  client: TeamStationClient,
  props: Partial<React.ComponentProps<typeof TeamSelectorScene>> = {}
): Promise<{
  chosen: TeamChoice[]
  picks: SideChoice[]
  closed: number[]
}> {
  const chosen: TeamChoice[] = []
  const picks: SideChoice[] = []
  const closed: number[] = []
  await mount(
    <TeamSelectorScene
      client={client}
      title="Choose Away Team"
      anchor={{ teamId: 'tem_hawks' }}
      excludeIds={['tem_hawks']}
      custodians={[custodian]}
      onChoose={choice => {
        picks.push(choice)
        if (!('tbd' in choice)) chosen.push(choice)
      }}
      onClose={() => closed.push(1)}
      {...props}
    />
  )
  return { chosen, picks, closed }
}

describe('team selector scene', () => {
  afterEach(unmount)

  it('suggests teams before a search, without the excluded or repeated ones', async () => {
    const { client, asked } = api()
    await open(client, { anchor: { teamId: 'tem_hawks', divisionId: 'sea_a' } })
    expect(asked.related).deep.equals([
      { teamId: 'tem_hawks', divisionId: 'sea_a' }
    ])
    expect(text()).includes('Choose Away Team')
    expect(text()).includes('Suggested')
    expect(find('Choose Demo Hawks')).equals(undefined)
    expect(
      document.querySelectorAll('[data-testid="team-result-tem_owls"]')
    ).length(1)
    // Divisions then leagues on the second line, staff on the third.
    expect(text()).includes('Demo Regular · Demo Fall · Demo League A')
    expect(
      document.querySelector('[data-testid="team-staff-tem_owls"]')?.textContent
    ).equals('Ichiro, Mike T.')
    expect(text()).includes('Demo City, Demo Region, US')
    const labels = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].map(node => node.getAttribute('aria-label') ?? node.textContent)
    expect(labels.at(-1)).match(/^Create Placeholder Team, /)
  })

  it('offers TBD first only where the side may be left open, and chooses it', async () => {
    const { client } = api()
    await open(client)
    expect(document.querySelector('[data-testid="team-tbd"]')).equals(null)
    expect(text()).not.includes('Choose the team later')
    await unmount()

    const { picks } = await open(client, { allowTbd: true })
    const rows = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].map(node => node.getAttribute('aria-label') ?? node.textContent)
    expect(rows.find(label => label !== 'Cancel team selector')).equals(
      'TBD, Choose the team later'
    )
    await press('TBD, Choose the team later')
    expect(picks).deep.equals([TBD])
  })

  it('marks the team this side holds now', async () => {
    const { client } = api()
    await open(client, { currentId: 'tem_owls' })
    const row = (id: string): HTMLElement =>
      document.querySelector<HTMLElement>(`[data-testid="team-result-${id}"]`)!
    expect(row('tem_owls').getAttribute('aria-selected')).equals('true')
    const others = [
      ...document.querySelectorAll<HTMLElement>('[data-testid^="team-result-"]')
    ].filter(node => node !== row('tem_owls'))
    expect(others.length).greaterThan(0)
    for (const other of others)
      expect(other.getAttribute('aria-selected')).not.equals('true')
  })

  it('searches every team after a pause, and says when nothing matches', async () => {
    const { client, asked } = api({
      search: async query => (query === 'zz' ? [] : [visitors])
    })
    await open(client)
    await fill('Search all teams', 'V')
    await settle(200)
    await fill('Search all teams', 'Vis')
    await settle(300)
    expect(asked.searched).deep.equals([])
    await settle(350)
    // Once, half a second after the last keystroke.
    expect(asked.searched).deep.equals(['Vis'])
    expect(text()).not.includes('Suggested')
    expect(text()).includes('Placeholder')
    await fill('Search all teams', 'zz')
    await settle(600)
    expect(text()).includes('No teams match “zz”.')
    const labels = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].map(node => node.getAttribute('aria-label') ?? node.textContent)
    expect(labels.at(-1)).match(/^Create Placeholder Team, /)
  })

  it('offers no suggestions without an anchor', async () => {
    const { client, asked } = api()
    await open(client, { anchor: {} })
    expect(asked.related).deep.equals([])
    expect(text()).not.includes('Suggested')
    expect(text()).not.includes('Loading teams')
  })

  it('chooses a team with whether it can be managed, and closes without one', async () => {
    const { client } = api()
    const { chosen, closed } = await open(client)
    await press('Choose Demo Herons')
    await settle(20)
    expect(
      chosen.map(choice => [choice.group.id, choice.canManage])
    ).deep.equals([['tem_herons', false]])
    await press('Cancel team selector')
    expect(closed).length(1)
    expect(chosen).length(1)
  })

  it('says when a chosen team cannot load', async () => {
    const { client } = api({
      group: async () => {
        throw new Error('Team gone')
      }
    })
    const { chosen } = await open(client)
    await press('Choose Demo Owls')
    await settle(20)
    expect(chosen).length(0)
    expect(text()).includes('Team gone')
  })

  it('retains staff scheduling authority when choosing another managed team', async () => {
    const { client } = api()
    const group = client.group.bind(client)
    client.group = async ref =>
      asGroupDetail({
        ...(await group(ref)),
        canManage: false,
        canManagePeople: true
      })
    const { chosen } = await open(client)
    await press('Choose Demo Herons')
    await settle(20)
    expect(chosen.map(choice => choice.canManage)).deep.equals([true])
  })

  it('reports a failed load and retries it', async () => {
    let fail = true
    const { client, asked } = api({
      related: async () => {
        if (fail) throw new Error('down')
        return [owls]
      }
    })
    await open(client)
    expect(text()).includes('Teams could not load. Try searching again.')
    fail = false
    await press('Retry')
    await settle()
    expect(asked.related).length(2)
    expect(find('Choose Demo Owls')).not.equals(undefined)
  })

  it('makes a placeholder with only a name, kept by the first custodian', async () => {
    const { client } = api()
    const { chosen } = await open(client)
    await press('Create Placeholder Team')
    expect(text()).includes('Kept by Demo Hawks')
    expect(find('Continue')?.getAttribute('aria-disabled')).equals('true')
    await fill('Team name', '  Riverside Owls  ')
    await press('Continue')
    await press('Skip')
    await press('Skip')
    expect(chosen).length(1)
    const [choice] = chosen
    expect(choice.group.name).equals('Riverside Owls')
    expect(choice.group.id).match(/^draft-placeholder-/)
    expect(choice.group.external).equals(true)
    expect(choice.placeholder).deep.include({
      kind: 'team',
      name: 'Riverside Owls',
      external: true,
      custodian: { kind: 'team', id: 'tem_hawks' },
      picture: { initials: true }
    })
    expect(choice.placeholder).not.have.property('locality')
  })

  it('fills a placeholder location from the city search and keeps a logo choice', async () => {
    const { client } = api()
    const { chosen } = await open(client)
    await press('Create Placeholder Team')
    await fill('Team name', 'Riverside Owls')
    await press('Continue')
    await press('Location not set')
    await fill('City', 'Spring')
    await settle()
    await press('Choose Springfield, Demo Region, US')
    await press('Save')
    await press('Continue')
    await press('Use initials')
    await press('Previous step')
    await press('Continue')
    await press('Use Placeholder Team')
    expect(chosen[0].placeholder?.locality).deep.equals({
      city: 'Springfield',
      region: 'Demo Region',
      country: 'US',
      placeId: 'place-1',
      timezone: 'America/Chicago'
    })
    expect(chosen[0].group.timezone).equals('America/Chicago')
    expect(chosen[0].placeholder?.picture).deep.equals({ initials: true })
  })

  it('backs out of the placeholder form step by step', async () => {
    const { client } = api()
    const { chosen } = await open(client)
    await press('Create Placeholder Team')
    await fill('Team name', 'Riverside Owls')
    await press('Continue')
    await press('Previous step')
    await press('Cancel')
    expect(find('Search all teams')).equals(undefined)
    expect(
      document.querySelector('[aria-label="Search all teams"]')
    ).not.equals(null)
    expect(chosen).length(0)
  })

  it('says why the placeholder row waits while its keepers load or fail', async () => {
    const { client } = api()
    await open(client, { custodianNote: 'Finding who may keep a placeholder…' })
    expect(text()).includes('Finding who may keep a placeholder…')
    expect(find('Create Placeholder Team')).equals(undefined)
  })

  it('offers no placeholder without a custodian', async () => {
    const { client } = api()
    await open(client, { custodians: [] })
    expect(text()).includes(
      'You need to manage a team or division to create a placeholder.'
    )
    // The row is there to explain itself, and opens nothing.
    expect(find('Create Placeholder Team')).equals(undefined)
    expect(text()).not.includes('Kept by')
  })

  it('orders custodians: the source team, a team in the game, its division, then any', () => {
    const group = (
      id: string,
      kind: 'team' | 'division',
      external = false
    ): PublicGroup =>
      asPublicGroup({
        id,
        kind,
        name: id,
        imageUrl: null,
        locality: null,
        external
      })
    const any = group('tem_any', 'team')
    const placeholder = group('tem_placeholder', 'team', true)
    const division = group('sea_game', 'division')
    const participant = group('tem_eagles', 'team')
    const source = group('tem_hawks', 'team')
    expect(
      orderCustodians([any, placeholder, division, participant, source], {
        sourceTeamId: 'tem_hawks',
        participantIds: ['tem_eagles'],
        divisionIds: ['sea_game']
      }).map(found => found.id)
    ).deep.equals(['tem_hawks', 'tem_eagles', 'sea_game', 'tem_any'])
    expect(
      orderCustodians([any, division], {
        participantIds: [],
        divisionIds: []
      }).map(found => found.id)
    ).deep.equals(['tem_any', 'sea_game'])
  })

  it('names a row by where it plays when it has no divisions', () => {
    expect(teamRowContext(herons)).equals('Demo City, Demo Region, US')
    expect(teamRowContext(visitors)).equals('Placeholder')
    expect(teamRowContext(hawks)).equals('')
  })

  it('draws a small button label at the full height', async () => {
    await mount(
      <Button
        label="Withdraw Demo Hawks"
        kind="text"
        small
        onPress={() => undefined}
      />
    )
    const label = [
      ...find('Withdraw Demo Hawks')!.querySelectorAll('div')
    ].find(node => node.textContent === 'Withdraw Demo Hawks')!
    expect(getComputedStyle(label).fontSize).equals('14px')
    expect(getComputedStyle(find('Withdraw Demo Hawks')!).minHeight).equals(
      '48px'
    )
  })
})

describe('the team selector as it changes', () => {
  let still: (() => void) | undefined
  let web: (() => void) | undefined
  /** Gives the window back jsdom's own height. */
  let unsized: (() => void) | undefined
  afterEach(async () => {
    await unmount()
    still?.()
    web?.()
    unsized?.()
    still = undefined
    web = undefined
    unsized = undefined
  })

  type SceneProps = React.ComponentProps<typeof TeamSelectorScene>
  /** Opens the scene; `give` then changes what it is given. */
  async function opened(
    client: TeamStationClient,
    first: Partial<SceneProps> = {}
  ): Promise<{
    picks: SideChoice[]
    give: (props: Partial<SceneProps>) => Promise<void>
  }> {
    const picks: SideChoice[] = []
    let change!: (props: Partial<SceneProps>) => void
    const excluded: string[] = []
    function Opener(): React.ReactElement {
      const [props, setProps] = useState(first)
      change = next => {
        setProps(held => ({ ...held, ...next }))
      }
      return (
        <TeamSelectorScene
          client={client}
          title="Choose Away Team"
          anchor={{ teamId: 'tem_hawks' }}
          excludeIds={excluded}
          custodians={[custodian]}
          onChoose={choice => picks.push(choice)}
          onClose={() => undefined}
          {...props}
        />
      )
    }
    await mount(<Opener />)
    return {
      picks,
      give: async props => {
        await act(async () => {
          change(props)
        })
      }
    }
  }
  const search = async (words: string): Promise<void> => {
    await fill('Search all teams', words)
    await settle(600)
  }

  it('marks TBD as chosen only while the side is TBD', async () => {
    const { give } = await opened(api().client, { allowTbd: true })
    const selected = (): string | null =>
      byId('team-tbd')!.getAttribute('aria-selected')
    expect(selected()).not.equals('true')
    await give({ currentIsTbd: true })
    expect(selected()).equals('true')
  })

  it('is closed once hidden: it loads, searches and chooses nothing', async () => {
    let answer!: (group: PublicGroup) => void
    const { client, asked } = api({
      group: async () =>
        await new Promise(resolve => {
          answer = resolve
        })
    })
    const { picks, give } = await opened(client, { allowTbd: true })
    await press('Choose Demo Herons')
    await give({ visible: false })
    expect(modalUp(byId('team-selector'))).equals(false)
    await act(async () => {
      answer(asPublicGroup({ ...herons }))
    })
    expect(picks).deep.equals([])
    // Drawn while it leaves, its rows answer no tap.
    byId('team-tbd')!.click()
    find('Choose Demo Owls')!.click()
    await search('Vis')
    expect(picks).deep.equals([])
    expect(asked.searched).deep.equals([])
    expect(asked.related).length(1)
    await unmount()

    const hidden = api()
    await opened(hidden.client, { visible: false })
    expect(hidden.asked.related).deep.equals([])
  })

  it('says nothing of a team that could not load once it is hidden', async () => {
    let fail!: (error: Error) => void
    const { client } = api({
      group: async () =>
        await new Promise((_resolve, reject) => {
          fail = reject
        })
    })
    const { give } = await opened(client)
    await press('Choose Demo Herons')
    await give({ visible: false })
    await act(async () => {
      fail(new Error('Team gone'))
    })
    expect(text()).not.includes('Team gone')
  })

  it('has its search under the title in a browser and docked on a phone', async () => {
    await opened(api().client)
    const field = (): Element =>
      document.querySelector('[aria-label="Search all teams"]')!
    expect(byId('search-dock')).equals(null)
    expect(
      field().compareDocumentPosition(byId('team-create-placeholder')!) &
        window.Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    await unmount()

    web = onPlatform('ios')
    await opened(api().client)
    expect(byId('search-dock')!.contains(field())).equals(true)
    expect(
      field().compareDocumentPosition(byId('team-create-placeholder')!) &
        window.Node.DOCUMENT_POSITION_PRECEDING
    ).not.equals(0)
  })

  it('keeps the rows on show until the next answer', async () => {
    let answer!: (rows: SearchRow[]) => void
    const { client } = api({
      search: async () =>
        await new Promise(resolve => {
          answer = resolve
        })
    })
    await opened(client)
    await search('Vis')
    expect(text()).includes('Suggested')
    expect(find('Choose Demo Owls')).not.equals(undefined)
    expect(byId('team-loading')).equals(null)
    await act(async () => {
      answer([visitors])
    })
    expect(text()).not.includes('Suggested')
    expect(find('Choose Demo Owls')).equals(undefined)
    expect(find('Choose Demo Visitors')).not.equals(undefined)
  })

  it('grows and shrinks its lines and rows', async () => {
    still = preferMotion(false)
    let answer!: (rows: SearchRow[]) => void
    const { client } = api({
      related: async () =>
        await new Promise(resolve => {
          answer = resolve
        }),
      search: async query => {
        if (query === 'down') throw new Error('down')
        return query === 'zz' ? [] : [owls]
      }
    })
    await opened(client)
    await shrinksAway('team-loading', async () => {
      await act(async () => {
        answer([owls, herons])
      })
    })
    expect(byId('team-results')).not.equals(null)
    await shrinksAway('team-suggested', async () => {
      await search('Demo')
    })
    await shrinksAway('team-results', async () => {
      await search('zz')
    })
    await shrinksAway('team-unmatched', async () => {
      await search('Owls')
    })
    await search('down')
    await shrinksAway('team-error', async () => {
      await search('Owls')
    })
  })

  it('takes no tap on a row that arrives or is pushed until it stands, then takes it again', async () => {
    still = preferMotion(false)
    let answer!: (rows: SearchRow[]) => void
    const { client } = api({
      related: async () =>
        await new Promise(resolve => {
          answer = resolve
        }),
      search: async () => [owls]
    })
    const { picks } = await opened(client, { allowTbd: true })
    await settle(400)
    await act(async () => {
      answer([owls, herons])
    })
    await layOutAll()
    const arriving = byId('team-results')!
    expect(await tap(find('Choose Demo Owls'))).equals(false)
    expect(await tap(byId('team-create-placeholder'))).equals(false)
    await settle(100)
    expect(parseFloat(arriving.style.height)).greaterThan(0)
    expect(await tap(find('Choose Demo Owls'))).equals(false)
    expect(picks).deep.equals([])
    expect(byId('team-selector-form')).equals(null)
    await settle(300)
    expect(arriving.style.height).equals('auto')
    expect(await tap(find('Choose Demo Owls'))).equals(true)
    await settle(20)
    expect(picks).length(1)
    // One leaves: what it pulls up waits, and what stands above it does not.
    await search('Owls')
    expect(find('Choose Demo Owls')).not.equals(undefined)
    expect(await tap(find('Choose Demo Owls'))).equals(false)
    expect(await tap(byId('team-tbd'))).equals(true)
    expect(picks).length(2)
    await settle(300)
    expect(await tap(byId('team-create-placeholder'))).equals(true)
    expect(byId('team-selector-form')).not.equals(null)
  })

  it('draws each team in a card of its own, with its divisions, its staff and what it opens', async () => {
    await opened(api().client, { allowTbd: true })
    const cards = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid="group-search-card"]'
      )
    ]
    const ids = ['tem_owls', 'tem_hawks', 'tem_herons']
    expect(cards).length(ids.length)
    for (const [index, id] of ids.entries())
      expect(cards[index].contains(byId(`team-result-${id}`))).equals(true)
    const [first] = cards
    expect(first.textContent).includes(
      'Demo Regular · Demo Fall · Demo League A'
    )
    expect(first.textContent).includes('Ichiro, Mike T.')
    expect(first.textContent).not.includes('Parents:')
    // The row says what its label leaves out.
    const row = byId('team-result-tem_owls')!
    const said = row.getAttribute('aria-describedby')!
    expect(document.getElementById(said)!.textContent).equals(
      'Demo Regular · Demo Fall · Demo League A'
    )
    // TBD and Create Placeholder Team are no results.
    for (const id of ['team-tbd', 'team-create-placeholder'])
      expect(byId(id)!.closest('[data-testid="group-search-card"]')).equals(
        null
      )
  })

  it('grows in only the rows that can be on screen', async () => {
    still = preferMotion(false)
    // A row is its tile and its padding tall at the least: 72 points, ten of
    // them on this window.
    const page = document.documentElement
    Object.defineProperty(page, 'clientHeight', {
      configurable: true,
      value: 720
    })
    unsized = () => {
      delete (page as { clientHeight?: number }).clientHeight
      window.dispatchEvent(new window.Event('resize'))
    }
    window.dispatchEvent(new window.Event('resize'))
    const many = (name: string): SearchRow[] =>
      Array.from({ length: 50 }, (_, index) =>
        row({ id: `tem_${name}_${index}`, name: `${name} ${index}` })
      )
    const { client } = api({
      related: async () => many('Old'),
      search: async () => many('New')
    })
    await opened(client)
    await settle(400)
    await search('New')
    const grows = (index: number): boolean =>
      propsAround(find(`Choose New ${index}`)!, Reveal)!.appear === true
    expect(grows(0)).equals(true)
    expect(grows(9)).equals(true)
    expect(grows(10)).equals(false)
  })

  it('names the search that was answered until the next answer', async () => {
    const { client } = api({ search: async () => [] })
    await opened(client)
    await search('zz')
    await fill('Search all teams', 'zy')
    await settle(100)
    expect(text()).includes('No teams match “zz”.')
    const line = byId('team-unmatched')!.querySelector('[dir]')
    await fadesOut(line, async () => {
      await settle(600)
    })
    expect(text()).includes('No teams match “zy”.')
    expect(cameIn(byId('team-unmatched')!.querySelector('[dir]'))).equals(true)
  })

  it('gives its search, list and dock up to the placeholder form as one, and takes them back', async () => {
    await opened(api().client)
    await search('Vis')
    const field = document.querySelector<HTMLInputElement>(
      '[aria-label="Search all teams"]'
    )!
    await act(async () => {
      field.focus()
    })
    const list = byId('team-selector-list')!
    expect(getComputedStyle(list).flexGrow).equals('1')
    expect(cameIn(list)).equals(false)
    await fadesOut(list, async () => {
      await press('Create Placeholder Team')
    })
    expect(document.activeElement).not.equals(field)
    const form = byId('team-selector-form')!
    expect(getComputedStyle(form).flexGrow).equals('1')
    expect(cameIn(form)).equals(true)
    await fadesOut(form, async () => {
      await press('Cancel')
    })
    expect(
      document.querySelector<HTMLInputElement>(
        '[aria-label="Search all teams"]'
      )!.value
    ).equals('Vis')
    expect(find('Choose Demo Visitors')).not.equals(undefined)
  })

  it('fades in who may keep a placeholder on the same row', async () => {
    const waiting = 'Finding who may keep a placeholder…'
    const { give } = await opened(api().client, { custodianNote: waiting })
    const row = byId('team-create-placeholder')!
    expect(row.getAttribute('role')).equals(null)
    const note = [...row.querySelectorAll('[dir]')].find(
      node => node.textContent === waiting
    )!
    await fadesOut(note, async () => {
      await give({ custodianNote: undefined })
    })
    expect(byId('team-create-placeholder')).equals(row)
    expect(row.getAttribute('role')).equals('button')
    const words = [...row.querySelectorAll('[dir]')].find(
      node => node.textContent === 'A team that is not on TeamStation yet'
    )!
    expect(cameIn(words)).equals(true)
    // The chevron comes last in the row.
    expect((row.lastElementChild as HTMLElement).style.animationName).equals(
      'FadeIn'
    )
  })

  it('swaps the placeholder form’s steps in place and keeps what was entered', async () => {
    await opened(api().client)
    await press('Create Placeholder Team')
    await fill('Team name', 'Riverside Owls')
    const card = byId('placeholder-step')!
    await fadesOut(find('Continue')!.parentElement, async () => {
      await press('Continue')
    })
    expect(byId('placeholder-step')).equals(card)
    expect(cameIn(find('Previous step')!.parentElement)).equals(true)
    await fadesOut(find('Previous step')!.parentElement, async () => {
      await press('Skip')
    })
    await fadesOut(find('Previous step')!.parentElement, async () => {
      await press('Previous step')
    })
    await press('Previous step')
    expect(
      document.querySelector<HTMLInputElement>('[aria-label="Team name"]')!
        .value
    ).equals('Riverside Owls')
  })

  it('draws none of its rows again for a key typed in the search', async () => {
    // Each row reads its team's name as it is drawn.
    let drawn = 0
    const teams = Array.from({ length: 12 }, (_, index) =>
      Object.defineProperty(row({ id: `tem_${index}`, name: 'Demo' }), 'name', {
        get: () => {
          drawn++
          return `Demo ${index}`
        }
      })
    )
    await opened(api({ related: async () => teams }).client)
    expect(text()).includes('Demo 11')
    drawn = 0
    // Nor as the list that brought them settles.
    await settle(350)
    expect(drawn).equals(0)
    await fill('Search all teams', 'D')
    drawn = 0
    await fill('Search all teams', 'De')
    await fill('Search all teams', 'Dem')
    expect(drawn).equals(0)
  })

  it('keeps the location scene drawn until it has gone, after Save and after Cancel', async () => {
    await opened(api().client)
    await press('Create Placeholder Team')
    await fill('Team name', 'Riverside Owls')
    await press('Continue')
    const city = (): Element | null =>
      document.querySelector('[aria-label="City"]')
    await press('Location not set')
    expect(modalUp(city())).equals(true)
    // The form's own Cancel is not on this step: this one is the scene's.
    await press('Cancel')
    expect(modalUp(city())).equals(false)
    await endModalMotion()
    expect(city()).equals(null)
    await press('Location not set')
    await fill('City', 'Spring')
    await settle()
    await press('Choose Springfield, Demo Region, US')
    await press('Save')
    expect(modalUp(city())).equals(false)
    await endModalMotion()
    expect(city()).equals(null)
    expect(text()).includes('Springfield')
  })

  it('slides with its location scene, and fades with Reduce Motion on', async () => {
    const motions = async (): Promise<unknown[]> => {
      await opened(api().client)
      await frame()
      const scene = modalMotion(byId('team-selector'))
      await press('Create Placeholder Team')
      await fill('Team name', 'Riverside Owls')
      await press('Continue')
      await press('Location not set')
      return [scene, modalMotion(document.querySelector('[aria-label="City"]'))]
    }
    expect(await motions()).deep.equals(['fade', 'fade'])
    await unmount()
    still = preferMotion(false)
    expect(await motions()).deep.equals(['slide', 'slide'])
  })
})
