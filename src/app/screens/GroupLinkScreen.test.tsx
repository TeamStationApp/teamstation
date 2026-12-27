import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform } from 'react-native'

import { TeamStationClient } from '../../common/api'
import type { GroupRef } from '../../common/groupCreation'
import type { ParentAction, ParentPreview } from '../../common/groupLinks'
import {
  asGroupDetail,
  asPublicGroup,
  type PublicGroup
} from '../../common/publicGroups'
import { motionAbove, propsAbove, propsOf } from '../../test/fiberProps'
import { isLeaving, motionSettled } from '../../test/motionTesting'
import { GroupSearchCard } from '../components/GroupSearchCard'
import { InPlaceFade } from '../components/InPlaceFade'
import { FADE_IN } from '../components/presenceMotion'
import { Reveal, type RevealProps } from '../components/Reveal'
import { ThemeProvider } from '../theme/ThemeContext'
import { GroupLinkScreen } from './GroupLinkScreen'
import type { GroupLinkChoice } from './GroupScreen'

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
async function press(label: string): Promise<void> {
  const node = [
    ...document.querySelectorAll<HTMLElement>('[role="button"]')
  ].find(one => (one.getAttribute('aria-label') ?? one.textContent) === label)
  expect(node, label).not.equals(undefined)
  await act(async () => {
    node!.click()
  })
  await settle()
}

const group = (
  kind: PublicGroup['kind'],
  id: string,
  name: string
): PublicGroup =>
  asPublicGroup({ kind, id, name, imageUrl: null, locality: null })
const league = group('league', 'lea_demo', 'Demo League')
const standalone = group('division', 'sea_standalone', 'Demo Standalone')
const other = group('division', 'sea_other', 'Demo Other')
const hawks = group('team', 'tem_hawks', 'Demo Hawks')

/** What reached the server: each request's method, path and body. */
interface Sent {
  method: string
  path: string
  body: Record<string, unknown>
}

/**
 * The real client, over a fetch that answers the link routes: a preview of
 * the actions sent, and an accepted request.
 */
function linkClient(sent: Sent[]): TeamStationClient {
  const answer = (body: unknown): Response =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  const api = new TeamStationClient({
    baseUrl: 'https://teamstation.example/api/v1',
    fetch: async (input, init) => {
      const url = new URL(input as string)
      // The season's league read, which the tests below count themselves.
      if (url.searchParams.get('league') != null) return answer([])
      const body = JSON.parse(
        (init?.body as string | undefined) ?? '{}'
      ) as Record<string, unknown>
      sent.push({
        method: init?.method ?? 'GET',
        path: url.pathname.replace('/api/v1', ''),
        body
      })
      if (url.pathname.endsWith('/parent-previews')) {
        const actions = body.actions as ParentAction[]
        return answer({
          actions,
          effects: actions.map(({ operation, child, parent }) => ({
            operation,
            child,
            parent
          })),
          expected: { 'division:sea_standalone': 'state' },
          explanation: ['Add Demo League as parent of Demo Standalone']
        })
      }
      if (url.pathname.endsWith('/relationship-requests'))
        return answer({ id: 'req_demo', status: 'accepted' })
      return answer({})
    }
  })
  api.ownGroups = async () => [league, standalone, other]
  api.discoverGroups = async kind =>
    [league, standalone, other].filter(one => one.kind === kind)
  // Both sides are the reader's: the link is saved at once (confirmBoth).
  api.group = async (ref: GroupRef) =>
    asGroupDetail({
      nonMemberView: false,
      group:
        ref.kind === 'league'
          ? league
          : ref.id === other.id
            ? other
            : standalone,
      parents: [],
      children: [],
      participatingDivisions: [],
      competingTeams: [],
      staff: [],
      games: [],
      canManage: true,
      canViewPrivate: true
    })
  return api
}

async function mount(
  api: TeamStationClient,
  choice: GroupLinkChoice,
  sentIds: string[] = []
): Promise<void> {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <GroupLinkScreen
          client={api}
          choice={choice}
          onSent={id => sentIds.push(id)}
          onCancel={() => {}}
        />
      </ThemeProvider>
    )
  })
  // The candidates load after the search field's pause.
  await settle(300)
}

const linking = (seasonId?: string): GroupLinkChoice => ({
  subject: { kind: 'league', id: league.id },
  targetKind: 'division',
  relationship: 'parent',
  direction: 'children',
  ...(seasonId == null ? {} : { seasonId })
})
const attach: ParentAction = {
  operation: 'attach',
  child: { kind: 'division', id: standalone.id },
  parent: { kind: 'league', id: league.id }
}

describe('linking a division into a league season', () => {
  it('puts the season on the attach the preview, the request and a direct link send', async () => {
    const sent: Sent[] = []
    const api = linkClient(sent)
    const ids: string[] = []
    await mount(api, linking('szn_spring'), ids)
    await type('demo')
    await press('Choose Demo Standalone')
    const withSeason = { ...attach, seasonId: 'szn_spring' }
    expect(sent.map(one => [one.method, one.path])).deep.equals([
      ['POST', '/parent-previews']
    ])
    expect(sent[0].body).deep.equals({ actions: [withSeason] })
    await motionSettled()
    await press('Save')
    expect(sent[1].method).equals('POST')
    expect(sent[1].path).equals('/relationship-requests')
    expect(sent[1].body).deep.include({
      kind: 'parent',
      actions: [withSeason],
      expected: { 'division:sea_standalone': 'state' },
      sender: { kind: 'league', id: league.id },
      confirmBoth: true
    })
    expect(ids).deep.equals(['req_demo'])
    // The same preview applied directly carries it too.
    const preview: ParentPreview = await api.parentPreview([withSeason])
    await api.changeParents(preview)
    expect(sent.at(-1)).deep.equals({
      method: 'PUT',
      path: '/parent-links',
      body: {
        actions: [withSeason],
        expected: { 'division:sea_standalone': 'state' }
      }
    })
  })

  it('offers no division already in its league, into a season or with none', async () => {
    const inLeague = asPublicGroup({
      kind: 'division',
      id: 'sea_in_league',
      name: 'Demo Regular',
      imageUrl: null,
      locality: null,
      leagueId: league.id
    })
    const choices = (): string[] =>
      [...document.querySelectorAll<HTMLElement>('[aria-label]')]
        .map(node => node.getAttribute('aria-label')!)
        .filter(label => label.startsWith('Choose '))
    const api = linkClient([])
    api.ownGroups = async () => [league, standalone, inLeague]
    api.discoverGroups = async () => [standalone, inLeague]
    await mount(api, linking('szn_spring'))
    await type('demo')
    expect(choices()).deep.equals(['Choose Demo Standalone'])
    await act(async () => root?.unmount())
    // With no season too: choosing it would change nothing.
    await mount(api, linking())
    expect(choices()).deep.equals(['Choose Demo Standalone'])
    await type('demo')
    expect(choices()).deep.equals(['Choose Demo Standalone'])
  })

  it('sends no season without one', async () => {
    const sent: Sent[] = []
    await mount(linkClient(sent), linking())
    await press('Choose Demo Standalone')
    await motionSettled()
    await press('Save')
    expect(sent[0].body).deep.equals({ actions: [attach] })
    expect(sent[1].body.actions).deep.equals([attach])
    expect(JSON.stringify(sent)).not.includes('seasonId')
  })

  it('puts the season on a further division joining the same league', async () => {
    const sent: Sent[] = []
    await mount(linkClient(sent), linking('szn_spring'))
    await type('demo')
    await press('Choose Demo Standalone')
    await press('Add another parent change')
    await press('Find a division')
    await settle(300)
    await press('Choose change Demo Other')
    await settle(300)
    await press('Choose change Demo League')
    await press('Review all parent changes')
    expect(sent.at(-1)!.path).equals('/parent-previews')
    expect(sent.at(-1)!.body).deep.equals({
      actions: [
        { ...attach, seasonId: 'szn_spring' },
        {
          operation: 'attach',
          child: { kind: 'division', id: other.id },
          parent: { kind: 'league', id: league.id },
          seasonId: 'szn_spring'
        }
      ]
    })
  })
})

describe('another parent change', () => {
  const button = (label: string): HTMLElement | undefined =>
    [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
      node =>
        !isLeaving(node) &&
        (node.getAttribute('aria-label') ?? node.textContent) === label
    )
  const field = (): HTMLInputElement =>
    document.querySelector<HTMLInputElement>('input')!
  async function batch(): Promise<void> {
    const api = linkClient([])
    api.ownGroups = async () => [league, standalone, other, hawks]
    api.discoverGroups = async (kind, query) =>
      [league, standalone, other, hawks].filter(
        one =>
          one.kind === kind &&
          one.name.toLowerCase().includes((query ?? '').toLowerCase())
      )
    await mount(api, linking())
    await press('Choose Demo Standalone')
    await press('Add another parent change')
    await press('Find a division')
    await settle(300)
  }

  it('closes the cards an answer leaves out, and keeps the one it holds', async () => {
    await batch()
    const kept = button('Choose change Demo Other')
    expect(kept).not.equals(undefined)
    expect(button('Choose change Demo Standalone')).not.equals(undefined)
    await type('other')
    expect(button('Choose change Demo Standalone')).equals(undefined)
    expect(button('Choose change Demo Other')).equals(kept)
    await settle(400)
    expect(
      document.querySelector('[aria-label="Choose change Demo Standalone"]')
    ).equals(null)
    await type('')
    const back = button('Choose change Demo Standalone')!
    expect(propsAbove<RevealProps>(back, Reveal)[0]).deep.include({
      shown: true,
      appear: true
    })
  })

  it('fades the child’s step into the parent’s, the field outside it and empty', async () => {
    await batch()
    await type('other')
    const step = (): string =>
      propsOf<{ id: string }>(InPlaceFade).find(({ id }) =>
        ['child', 'parent'].includes(id)
      )!.id
    expect(step()).equals('child')
    await press('Choose change Demo Other')
    expect(step()).equals('parent')
    expect(field().value).equals('')
    expect(
      propsAbove<{ id: string }>(field(), InPlaceFade).map(({ id }) => id)
    ).not.include('parent')
    await motionSettled()
    expect(shownText()).includes('Choose the parent for Demo Other.')
    expect(document.body.textContent).not.includes('Choose the child group.')
  })

  it('looks for the kind asked for: a team, then a division or a league for it', async () => {
    await batch()
    const offered = (): string[] =>
      [...document.querySelectorAll('[aria-label^="Choose change "]')]
        .filter(node => !isLeaving(node))
        .map(node => node.getAttribute('aria-label')!.slice(14))
    expect(offered()).deep.equals(['Demo Standalone', 'Demo Other'])
    await press('Find a team')
    await settle(700)
    expect(offered()).deep.equals(['Demo Hawks'])
    await press('Choose change Demo Hawks')
    await settle(700)
    await press('Find a division parent')
    await settle(700)
    expect(offered()).deep.equals(['Demo Standalone', 'Demo Other'])
    await press('Find a league parent')
    await settle(700)
    expect(offered()).deep.equals(['Demo League'])
  })

  it('keeps one button for each of the two choices', async () => {
    await batch()
    const attach = button('Attach parent selected')
    const detach = button('Remove parent')
    expect(attach).not.equals(undefined)
    expect(detach).not.equals(undefined)
    await press('Remove parent')
    await motionSettled()
    expect(button('Attach parent')).equals(attach)
    expect(button('Remove parent selected')).equals(detach)
  })
})

describe('the review card', () => {
  it('changes its sentence in one swap and keeps its button as the preview answers and as it is saved', async () => {
    const api = linkClient([])
    const waiting: Array<() => void> = []
    const hold = async (): Promise<void> => {
      await new Promise<void>(resolve => waiting.push(resolve))
    }
    const go = async (): Promise<void> => {
      await act(async () => {
        for (const one of waiting.splice(0)) one()
      })
      await motionSettled()
    }
    const preview = api.parentPreview.bind(api)
    api.parentPreview = async actions => {
      await hold()
      return await preview(actions)
    }
    const button = (label: string): HTMLElement | undefined =>
      [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
        node => (node.getAttribute('aria-label') ?? node.textContent) === label
      )
    const swap = (): string | undefined =>
      propsOf<{ id: string }>(InPlaceFade).find(({ id }) =>
        ['save', 'send'].includes(id)
      )?.id
    await mount(api, linking())
    await press('Choose Demo Standalone')
    const send = button('Send invitation')
    expect(send).not.equals(undefined)
    expect(swap()).equals('send')
    await go()
    expect(swap()).equals('save')
    expect(button('Save')).equals(send)
    expect(document.body.textContent)
      .includes('You can approve every affected group.')
      .and.not.includes('Sending approves for the group you represent.')
    api.inviteRelationship = async () => {
      await hold()
      throw new Error('The link was refused')
    }
    await press('Save')
    await motionSettled()
    expect(button('Save'), 'while it is saved').equals(send)
    await go()
    expect(button('Save')).equals(send)
    expect(document.body.textContent).includes('The link was refused')
  })
})

/** A division of the demo league, in a season or in none. */
const leagueDivision = (
  id: string,
  name: string,
  startsOn: string | null,
  season?: { id: string; name: string }
): PublicGroup =>
  asPublicGroup({
    kind: 'division',
    id,
    name,
    imageUrl: null,
    locality: null,
    leagueId: league.id,
    parentNames: [league.name],
    startsOn,
    endsOn: null,
    season: season ?? null
  })
const spring = { id: 'szn_spring', name: 'Spring 2027' }
const fall = { id: 'szn_fall', name: 'Fall 2026' }
const majors = leagueDivision('sea_majors', 'Majors', null)
/** What each card's name ends with: the season's dates become its own. */
const minors = leagueDivision('sea_minors', 'Minors', '2026-09-01', fall)
const tenU = leagueDivision('sea_10u', '10U', '2027-03-15')
const inSpring = leagueDivision('sea_12u', '12U', '2027-03-08', spring)

/** Labels on show (not inside a going `Reveal`) that start with `prefix`. */
const shownLabels = (prefix: string): string[] =>
  [...document.querySelectorAll<HTMLElement>('[aria-label]')]
    .filter(node => node.closest('[aria-hidden="true"]') == null)
    .map(node => node.getAttribute('aria-label')!)
    .filter(label => label.startsWith(prefix))
const shownText = (): string =>
  [...document.querySelectorAll<HTMLElement>('div, span')]
    .filter(
      node =>
        node.childElementCount === 0 &&
        node.closest('[aria-hidden="true"]') == null
    )
    .map(node => node.textContent ?? '')
    .join('\n')
async function type(value: string, wait = 550): Promise<void> {
  const field = document.querySelector<HTMLInputElement>('input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(field, value)
    field.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await settle(wait)
}

/**
 * The link client whose league divisions read answers `divisions` (or
 * fails), counting the reads and every `client.group` call.
 */
function seasonClient(
  sent: Sent[],
  options: {
    divisions?: PublicGroup[]
    readFails?: boolean
    searchFails?: boolean
    moveRefused?: string
  } = {}
): { api: TeamStationClient; groupReads: () => number } {
  const api = linkClient(sent)
  let groupReads = 0
  const group = api.group.bind(api)
  api.group = async ref => {
    groupReads++
    return await group(ref)
  }
  api.discoverGroups = async () => {
    if (options.searchFails === true)
      throw new Error('The search could not load.')
    return [standalone, other]
  }
  api.leagueDivisions = async leagueId => {
    sent.push({
      method: 'GET',
      path: `/divisions?league=${leagueId}`,
      body: {}
    })
    if (options.readFails === true)
      throw new Error('The league could not load.')
    return (options.divisions ?? [majors, minors, tenU, inSpring]).map(
      division => ({ ...division, parentNames: [league.name] })
    )
  }
  api.ownGroups = async () => {
    sent.push({ method: 'GET', path: '/me/groups', body: {} })
    return [league, standalone, other]
  }
  api.updateGroup = (async (
    ref: GroupRef,
    changes: Record<string, unknown>
  ) => {
    sent.push({
      method: 'PUT',
      path: `/groups/${ref.kind}/${ref.id}`,
      body: changes
    })
    if (options.moveRefused != null) throw new Error(options.moveRefused)
    return undefined
  }) as unknown as TeamStationClient['updateGroup']
  return { api, groupReads: () => groupReads }
}

describe('what the link screen is called', () => {
  const ROLES = 'Parent relationships share roles and permissions.'
  const heading = (): string | null | undefined =>
    document.querySelector('[role="heading"]')?.textContent

  it('is Add existing division from a season, with nothing said of roles', async () => {
    await mount(linkClient([]), linking('szn_spring'))
    expect(heading()).equals('Add existing division')
    expect(document.body.textContent).not.includes(ROLES)
    expect(document.body.textContent).not.includes('Competition memberships')
  })

  it('says a team a division manages plays in it, from either side, and of no other link', async () => {
    const PLAYS =
      "The division's administrators manage the team, and the team plays in the division. Games stay unchanged."
    const team = { kind: 'team' as const, id: 'tem_demo' }
    const division = { kind: 'division' as const, id: standalone.id }
    for (const [subject, targetKind, direction] of [
      [division, 'team', 'children'],
      [team, 'division', 'parents']
    ] as const) {
      await mount(linkClient([]), {
        subject,
        targetKind,
        direction,
        relationship: 'parent'
      })
      expect(heading()).equals('Add a management relationship')
      expect(shownText()).includes(PLAYS)
      expect(shownText()).not.includes(ROLES)
      await act(async () => root?.unmount())
    }
    for (const [subject, targetKind, direction] of [
      [team, 'league', 'parents'],
      [division, 'league', 'parents'],
      [{ kind: 'league', id: league.id }, 'team', 'children']
    ] as const) {
      await mount(linkClient([]), {
        subject,
        targetKind,
        direction,
        relationship: 'parent'
      })
      expect(shownText()).includes(
        `${ROLES} Competition memberships and games stay unchanged.`
      )
      expect(shownText()).not.includes(PLAYS)
      await act(async () => root?.unmount())
    }
  })

  it("shows the server's review of a team that joins a division, line for line", async () => {
    const api = linkClient([])
    const owls = asPublicGroup({
      kind: 'team',
      id: 'tem_owls',
      name: 'Owls',
      imageUrl: null,
      locality: null
    })
    api.ownGroups = async () => [owls]
    const lines = [
      'Add Demo Standalone as parent of Owls',
      'Owls also plays in Demo Standalone.',
      'Rosters, games and results are preserved.'
    ]
    api.parentPreview = async actions => ({
      actions,
      effects: actions,
      expected: {},
      explanation: lines
    })
    await mount(api, {
      subject: { kind: 'division', id: standalone.id },
      targetKind: 'team',
      relationship: 'parent',
      direction: 'children'
    })
    await press('Choose Owls')
    const shown = shownText()
    // The change itself is also listed among the batch's changes, below.
    for (const [index, line] of lines.entries())
      expect(shown.split(line).length - 1, line).equals(index === 0 ? 2 : 1)
    expect(shown.indexOf(lines[1])).greaterThan(shown.indexOf(lines[0]))
    expect(shown.indexOf(lines[2])).greaterThan(shown.indexOf(lines[1]))
  })

  it('says on the review card that joining the league shares roles, in a season or in none', async () => {
    const joins =
      'Joining Demo League shares roles and permissions: its administrators can manage Demo Standalone.'
    for (const seasonId of ['szn_spring', undefined]) {
      await mount(linkClient([]), linking(seasonId))
      await type('demo')
      expect(document.body.textContent).not.includes(joins)
      await press('Choose Demo Standalone')
      // Once, below the change it is about.
      const words = shownText()
      expect(words.split(joins), String(seasonId)).length(2)
      expect(
        words.indexOf('Add Demo League as parent of Demo Standalone')
      ).lessThan(words.indexOf(joins))
      await act(async () => root?.unmount())
      document.body.replaceChildren()
    }
  })

  it('says nothing of a division joining where a team joins', async () => {
    const api = linkClient([])
    const hawks = group('team', 'tem_hawks', 'Hawks')
    api.ownGroups = async () => [hawks]
    await mount(api, {
      subject: { kind: 'league', id: league.id },
      targetKind: 'team',
      relationship: 'parent',
      direction: 'children'
    })
    await press('Choose Hawks')
    expect(document.body.textContent).includes('Review every change together')
    expect(document.body.textContent).not.includes('Joining ')
  })

  it('is Add existing division from a league, which says roles are shared', async () => {
    await mount(linkClient([]), linking())
    expect(heading()).equals('Add existing division')
    expect(document.body.textContent).includes(ROLES)
  })

  it('keeps Add a management relationship for every other parent', async () => {
    const PLAYS =
      "The division's administrators manage the team, and the team plays in the division."
    for (const [kind, targetKind, direction, about] of [
      ['league', 'team', 'children', ROLES],
      ['division', 'team', 'children', PLAYS],
      ['division', 'league', 'parents', ROLES],
      ['team', 'division', 'parents', PLAYS]
    ] as const) {
      await mount(linkClient([]), {
        subject: { kind, id: 'subject' },
        targetKind,
        relationship: 'parent',
        direction
      })
      const name = `${kind} ${direction} ${targetKind}`
      expect(heading(), name).equals('Add a management relationship')
      expect(document.body.textContent, name).includes(about)
      await act(async () => root?.unmount())
      document.body.replaceChildren()
    }
  })

  it('keeps Join a division for a competition', async () => {
    await mount(linkClient([]), {
      subject: { kind: 'team', id: 'subject' },
      targetKind: 'division',
      relationship: 'participation',
      direction: 'parents'
    })
    expect(heading()).equals('Join a division')
    expect(document.body.textContent).not.includes(ROLES)
  })
})

describe('Add existing division, from a season', () => {
  it('reads the league once, never a group, and lists its divisions not in the season, undated first, then newest', async () => {
    const sent: Sent[] = []
    const { api, groupReads } = seasonClient(sent)
    await mount(api, linking('szn_spring'))
    expect(
      sent.filter(one => one.path.startsWith('/divisions?league='))
    ).deep.equals([
      { method: 'GET', path: `/divisions?league=${league.id}`, body: {} }
    ])
    expect(groupReads()).equals(0)
    expect(shownLabels('Add ')).deep.equals([
      'Add Majors',
      'Add 10U',
      'Add Minors'
    ])
    // Its name says what adding it does; the card's own lines, whose dates
    // tell it from one named alike, describe it.
    const card = document.querySelector(`[aria-label="Add Minors"]`)!
    const words = document.getElementById(
      card.getAttribute('aria-describedby')!
    )!
    expect(card.contains(words)).equals(true)
    expect(words.textContent).includes('Fall 2026')
    const text = shownText()
    expect(text).includes('In Demo League')
    expect(text).includes('Other divisions')
    // Each is the search result card the results below use.
    expect(
      document.querySelectorAll('[data-testid="group-search-card"]').length
    ).greaterThanOrEqual(3)
  })

  it('filters by every word, name or season, keeps every match, and hides both headings when none matches', async () => {
    const { api } = seasonClient([])
    await mount(api, linking('szn_spring'))
    await type('fall')
    expect(shownLabels('Add ')).deep.equals(['Add Minors'])
    await type('10u')
    expect(shownLabels('Add ')).deep.equals(['Add 10U'])
    await type('nothing like it')
    expect(shownLabels('Add ')).deep.equals([])
    expect(shownText()).not.includes('In Demo League')
    expect(shownText()).not.includes('Other divisions')
    await settle(400)
    await type('')
    expect(shownLabels('Add ')).deep.equals([
      'Add Majors',
      'Add 10U',
      'Add Minors'
    ])
  })

  it('changes the league’s divisions and the hint once, with the search’s answer, not as each key is typed', async () => {
    const { api } = seasonClient([])
    await mount(api, linking('szn_spring'))
    await type('fall', 20)
    expect(shownLabels('Add ')).has.length(3)
    expect(shownText()).includes(
      'Search to invite a division from outside the league.'
    )
    // Nothing is searched until the typing has rested half a second.
    await settle(300)
    expect(shownLabels('Add ')).has.length(3)
    await settle(300)
    expect(shownLabels('Add ')).deep.equals(['Add Minors'])
    expect(shownText()).includes('Choose the group to invite.')
  })

  it('lists the league’s own division its slug finds alone, and another league’s alone as one to invite', async () => {
    const { api } = seasonClient([])
    api.discoverGroups = async (_kind, query) =>
      query === 'minors-7k2q9x'
        ? [minors]
        : query === 'other-0a1b2c3'
          ? [other]
          : []
    await mount(api, linking('szn_spring'))
    await type('minors-7k2q9x')
    expect(shownLabels('Add ')).deep.equals(['Add Minors'])
    expect(shownLabels('Choose ')).deep.equals([])
    expect(shownText()).includes('In Demo League')
    await type('other-0a1b2c3')
    expect(shownLabels('Add ')).deep.equals([])
    expect(shownLabels('Choose ')).deep.equals(['Choose Demo Other'])
    expect(shownText()).not.includes('In Demo League')
    // Cleared, the league's divisions are listed as before.
    await type('')
    expect(shownLabels('Add ')).has.length(3)
  })

  it('filters the league’s divisions though the search fails', async () => {
    const { api } = seasonClient([], { searchFails: true })
    await mount(api, linking('szn_spring'))
    await type('fall')
    expect(shownLabels('Add ')).deep.equals(['Add Minors'])
    expect(document.querySelector('[role="alert"]')?.textContent).equals(
      'The search could not load.'
    )
  })

  it('moves a division into the season and goes back to it', async () => {
    const sent: Sent[] = []
    const ids: string[] = []
    const { api } = seasonClient(sent)
    await mount(api, linking('szn_spring'), ids)
    await press('Add 10U')
    expect(sent.at(-1)).deep.equals({
      method: 'PUT',
      path: '/groups/division/sea_10u',
      body: { seasonId: 'szn_spring' }
    })
    expect(ids).deep.equals([league.id])
  })

  it('does nothing with a move that answers, or is refused, after the screen is left', async () => {
    for (const refused of [false, true]) {
      const ids: string[] = []
      const { api } = seasonClient([])
      let answer: () => void = () => undefined
      api.updateGroup = (async () => {
        await new Promise<void>(resolve => {
          answer = resolve
        })
        if (refused) throw new Error('Owls already plays in 12U this season')
      }) as unknown as TeamStationClient['updateGroup']
      await mount(api, linking('szn_spring'), ids)
      await press('Add 10U')
      expect(ids).deep.equals([])
      await act(async () => root?.unmount())
      root = undefined
      answer()
      await settle()
      expect(ids, String(refused)).deep.equals([])
    }
  })

  it('shows a refused move on the error line', async () => {
    const ids: string[] = []
    const { api } = seasonClient([], {
      moveRefused: 'Tigers already plays in 12U this season'
    })
    await mount(api, linking('szn_spring'), ids)
    await press('Add Majors')
    const alert = document.querySelector('[role="alert"]')
    expect(alert?.textContent).equals('Tigers already plays in 12U this season')
    expect(ids).deep.equals([])
  })

  it('shows a failed league read on the error line, and Retry reads again', async () => {
    const sent: Sent[] = []
    const { api } = seasonClient(sent, { readFails: true })
    await mount(api, linking('szn_spring'))
    expect(document.querySelector('[role="alert"]')?.textContent).equals(
      'The league could not load.'
    )
    expect(shownText()).not.includes('In Demo League')
    await press('Retry candidates')
    expect(
      sent.filter(one => one.path.startsWith('/divisions?league='))
    ).has.length(2)
  })

  it('reads none of the reader’s own groups for a blank search, first or cleared', async () => {
    const sent: Sent[] = []
    const { api } = seasonClient(sent)
    await mount(api, linking('szn_spring'))
    await type('demo')
    expect(shownLabels('Choose Demo')).has.length(2)
    await type('')
    await settle(500)
    expect(shownLabels('Choose Demo')).deep.equals([])
    expect(sent.some(one => one.path === '/me/groups')).equals(false)
  })

  it('says before the tap that a division takes the season’s dates, and which season it leaves', async () => {
    const { api } = seasonClient([], {
      divisions: [
        majors,
        minors,
        // Its own dates override its season's, and go with it.
        {
          ...leagueDivision('sea_aaa', 'AAA', '2026-08-01', fall),
          datesOverridden: true
        }
      ]
    })
    await mount(api, linking('szn_spring'))
    const text = shownText()
    expect(text).includes('Majors takes this season’s dates.')
    expect(text).includes(
      'In Fall 2026. Adding it here moves it, and it takes this season’s dates.'
    )
    expect(text).includes('In Fall 2026. Adding it here moves it.')
    expect(shownLabels('Add ')).deep.equals([
      'Add Majors',
      'Add Minors',
      'Add AAA'
    ])
    // Said once: the note is the card's description, not its name as well.
    const minorsCard = document.querySelector('[aria-label="Add Minors"]')!
    expect(
      document
        .getElementById(minorsCard.getAttribute('aria-describedby')!)
        ?.textContent?.match(/moves it/g)
    ).length(1)
  })

  it('shows twenty of a long league’s divisions, and twenty more with See more', async () => {
    const { api } = seasonClient([], {
      divisions: Array.from({ length: 45 }, (_, index) =>
        group('division', `sea_${index}`, `Division ${100 + index}`)
      )
    })
    await mount(api, linking('szn_spring'))
    await settle(400)
    expect(shownLabels('Add Division')).has.length(20)
    await press('See more of the league’s divisions')
    await settle(400)
    expect(shownLabels('Add Division')).has.length(40)
    // Another search starts again from its first twenty.
    await type('division 1')
    await settle(400)
    expect(shownLabels('Add Division')).has.length(20)
  })

  it('draws no card again as a key is typed, only the field', async () => {
    const { api } = seasonClient([])
    await mount(api, linking('szn_spring'))
    const before = propsOf<object>(GroupSearchCard)
    expect(before).length.greaterThan(2)
    await type('fa', 20)
    expect(document.querySelector('input')!.value).equals('fa')
    const after = propsOf<object>(GroupSearchCard)
    expect(after.every((props, index) => props === before[index])).equals(true)
  })

  it('keeps both of two preview lines that read the same', async () => {
    const { api } = seasonClient([])
    const same = 'Add 10U as parent of Tigers'
    const preview = api.parentPreview.bind(api)
    api.parentPreview = async actions => ({
      ...(await preview(actions)),
      explanation: [same, same]
    })
    await mount(api, linking('szn_spring'))
    await type('demo')
    await press('Choose Demo Standalone')
    expect(shownText().split(same).length).equals(3)
  })

  it('reads no league divisions without a season', async () => {
    const sent: Sent[] = []
    const { api } = seasonClient(sent)
    await mount(api, linking())
    expect(sent.some(one => one.path.startsWith('/divisions?league='))).equals(
      false
    )
    expect(shownLabels('Add ')).deep.equals([])
  })

  it('swaps the hint when a query is typed, and the search for the review card and back', async () => {
    const { api } = seasonClient([])
    await mount(api, linking('szn_spring'))
    expect(shownText()).includes(
      'Search to invite a division from outside the league.'
    )
    await type('demo')
    expect(shownText()).includes('Choose the group to invite.')
    await press('Choose Demo Standalone')
    expect(shownText()).includes('Review every change together.')
    await press('Choose another group')
    expect(shownLabels('Choose Demo')).includes('Choose Demo Standalone')
  })

  it('crosses the search and the review card in one keyed fade, the preview’s line and the change growing in', async () => {
    const { api } = seasonClient([])
    await mount(api, linking('szn_spring'))
    // The page's cross-fade, around the hint's own.
    const crossing = (): string => propsOf<{ id: string }>(InPlaceFade)[0].id
    expect(crossing()).equals('search')
    await type('demo')
    await press('Choose Demo Standalone')
    expect(crossing()).equals('review')
    const words = (props: RevealProps): string => {
      const child = props.children
      return React.isValidElement<{ children?: unknown }>(child)
        ? String(child.props.children)
        : ''
    }
    // The preview's line, read once the card is up, grows in.
    const line = propsOf<RevealProps>(Reveal).find(
      props => words(props) === 'Add Demo League as parent of Demo Standalone'
    )
    expect(line?.appear).equals(true)
    expect(line?.shown).equals(true)
    // Who approves crosses in the old sentence's place, both ways.
    const inner = (): string => propsOf<{ id: string }>(InPlaceFade)[1].id
    expect(inner()).equals('save')
    expect(shownText()).includes('You can approve every affected group.')
    await press('Remove change 1')
    expect(inner()).equals('send')
    expect(shownText()).includes(
      'Sending approves for the group you represent.'
    )
    // So do an added change's choices, and what its search finds grows in.
    await press('Add another parent change')
    expect(crossing()).equals('batch')
    expect(inner()).equals('child')
    await press('Find a division')
    await settle(300)
    const found = propsOf<RevealProps>(Reveal).filter(props => {
      const child = props.children
      return React.isValidElement(child) && child.type === GroupSearchCard
    })
    expect(found.map(props => props.appear)).deep.equals([true, true])
    await press('Choose change Demo Other')
    expect(inner()).equals('parent')
    await press('Cancel additional change')
    await press('Choose another group')
    expect(crossing()).equals('search')
  })

  it('finds the child of an added change among teams or divisions, and a team’s parent among leagues or divisions', async () => {
    const sent: Sent[] = []
    const { api } = seasonClient(sent)
    const owls = group('team', 'tem_owls', 'Owls')
    api.ownGroups = async () => [league, standalone, other, owls]
    await mount(api, linking('szn_spring'))
    await type('demo')
    await press('Choose Demo Standalone')
    await press('Add another parent change')
    const found = async (label: string): Promise<string[]> => {
      await press(label)
      await settle(600)
      return shownLabels('Choose change ')
    }
    const divisions = [
      'Choose change Demo Standalone',
      'Choose change Demo Other'
    ]
    expect(await found('Find a division')).deep.equals(divisions)
    expect(await found('Find a team')).deep.equals(['Choose change Owls'])
    await press('Choose change Owls')
    expect(shownText()).includes('Choose the parent for Owls.')
    expect(await found('Find a division parent')).deep.equals(divisions)
    expect(await found('Find a league parent')).deep.equals([
      'Choose change Demo League'
    ])
    await press('Choose change Demo League')
    await press('Review all parent changes')
    expect((sent.at(-1)!.body.actions as ParentAction[])[1]).deep.equals({
      operation: 'attach',
      child: { kind: 'team', id: owls.id },
      parent: { kind: 'league', id: league.id }
    })
  })

  const at = (id: string): Element | null =>
    document.querySelector(`[data-testid="${id}"]`)

  it('has the app’s search field, under the title in a browser, with a clear button', async () => {
    const { api } = seasonClient([])
    await mount(api, linking('szn_spring'))
    const field = at('Group search field')!
    expect(field.querySelector('input')!.placeholder).equals(
      'Search by name or city'
    )
    expect(at('search-dock')).equals(null)
    expect(at('search-field-clearance')).equals(null)
    expect(
      field.compareDocumentPosition(
        document.querySelector('[aria-label="Add Majors"]')!
      ) & Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    await type('maj')
    expect(shownLabels('Add ')).deep.equals(['Add Majors'])
    await press('Clear search')
    await settle(600)
    expect(shownLabels('Add ')).has.length(3)
  })

  it('puts the keyboard away as a card under the league is tapped on a phone, so a refusal is seen', async () => {
    const os = Platform.OS
    ;(Platform as { OS: string }).OS = 'ios'
    try {
      const { api } = seasonClient([])
      api.updateGroup = async () => {
        throw new Error('Owls already plays in 12U this season')
      }
      await mount(api, linking('szn_spring'))
      await type('maj')
      document.querySelector('input')!.focus()
      await press('Add Majors')
      expect(document.activeElement?.tagName).not.equals('INPUT')
      expect(document.body.textContent).includes(
        'Owls already plays in 12U this season'
      )
    } finally {
      ;(Platform as { OS: string }).OS = os
    }
  })

  it('goes back to the top as a search is answered on a phone, and stays put in a browser', async () => {
    const os = Platform.OS
    /** The tops the page is sent to, from here on. */
    const watched = (): unknown[] => {
      const tops: unknown[] = []
      // React Native Web gives its scroller's node a `scrollTo` of its own.
      const page = [...document.querySelectorAll('*')].find(node =>
        Object.hasOwn(node, 'scrollTo')
      )!
      page.scrollTo = (to?: unknown) => {
        tops.push((to as { y?: number }).y)
      }
      return tops
    }
    try {
      const { api } = seasonClient([])
      await mount(api, linking('szn_spring'))
      const browser = watched()
      await type('maj')
      await settle(600)
      expect(browser, 'in a browser').deep.equals([])
      await act(async () => root?.unmount())
      ;(Platform as { OS: string }).OS = 'ios'
      await mount(api, linking('szn_spring'))
      const phone = watched()
      await type('maj')
      await settle(600)
      expect(phone, 'once a search').deep.equals([0])
    } finally {
      ;(Platform as { OS: string }).OS = os
    }
  })

  it('floats the field at the bottom on a phone, over a list that ends clear of it, and takes it away for the review card', async () => {
    const os = Platform.OS
    ;(Platform as { OS: string }).OS = 'ios'
    try {
      const { api } = seasonClient([])
      await mount(api, linking('szn_spring'))
      const docked = (): Element | null | undefined =>
        at('search-dock')?.querySelector('[data-testid="Group search field"]')
      expect(docked()).not.equals(null)
      expect(document.querySelectorAll('input')).has.length(1)
      // The room for it is the page's last thing.
      const cancel = [...document.querySelectorAll('[role="button"]')].find(
        node => node.textContent === 'Cancel'
      )!
      expect(
        cancel.compareDocumentPosition(at('search-field-clearance')!) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).not.equals(0)
      await type('demo')
      document.querySelector('input')!.focus()
      await press('Choose Demo Standalone')
      // The keyboard goes with it.
      expect(document.activeElement?.tagName).not.equals('INPUT')
      await settle(400)
      expect(at('search-dock')).equals(null)
      expect(at('search-field-clearance')).equals(null)
      await press('Add another parent change')
      expect(document.querySelector('input')!.placeholder).equals(
        'Search additional group'
      )
      expect(docked()).not.equals(null)
      expect(motionAbove(docked()!).props.entering).equals(FADE_IN)
      await press('Cancel additional change')
      await press('Choose another group')
      await settle(400)
      expect(document.querySelector('input')!.placeholder).equals(
        'Search by name or city'
      )
    } finally {
      ;(Platform as { OS: string }).OS = os
    }
  })
})
