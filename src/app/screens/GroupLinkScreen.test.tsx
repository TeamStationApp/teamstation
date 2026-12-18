import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { TeamStationClient } from '../../common/api'
import type { GroupRef } from '../../common/groupCreation'
import type { ParentAction, ParentPreview } from '../../common/groupLinks'
import {
  asGroupDetail,
  asPublicGroup,
  type PublicGroup
} from '../../common/publicGroups'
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
    await press('Choose Demo Standalone')
    const withSeason = { ...attach, seasonId: 'szn_spring' }
    expect(sent.map(one => [one.method, one.path])).deep.equals([
      ['POST', '/parent-previews']
    ])
    expect(sent[0].body).deep.equals({ actions: [withSeason] })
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

  it('offers into a season no division already in its league', async () => {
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
    await mount(api, linking('szn_spring'))
    expect(choices()).deep.equals(['Choose Demo Standalone'])
    await act(async () => root?.unmount())
    // Without a season, the list is as it was.
    await mount(api, linking())
    expect(choices()).deep.equals([
      'Choose Demo Standalone',
      'Choose Demo Regular'
    ])
  })

  it('sends no season without one', async () => {
    const sent: Sent[] = []
    await mount(linkClient(sent), linking())
    await press('Choose Demo Standalone')
    await press('Save')
    expect(sent[0].body).deep.equals({ actions: [attach] })
    expect(sent[1].body.actions).deep.equals([attach])
    expect(JSON.stringify(sent)).not.includes('seasonId')
  })

  it('puts the season on a further division joining the same league', async () => {
    const sent: Sent[] = []
    await mount(linkClient(sent), linking('szn_spring'))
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
