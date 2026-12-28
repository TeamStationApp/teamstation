import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import * as access from '../access'
import type { StoredRequest } from '../groups/requests'
import * as rights from '../groups/rights'
import * as names from '../users/nameBook'
import {
  candidateRequests,
  hasPendingNotifications,
  inbox,
  notificationDetail,
  notificationFor,
  requestAnswerers
} from './inbox'
import type { Candidate } from './inboxPage'
import * as pages from './inboxPage'
import type { RequestState } from './inboxProjection'
import * as projection from './inboxProjection'
import * as wording from './requestInformation'

const now = new Date('2027-01-01')
const actor = { userId: 'reader', isAdmin: true, scopes: [] }
const clock = { now: () => now }
const request: StoredRequest = {
  held: false,
  id: 'r',
  kind: 'membership',
  sender_id: 'sender',
  terms: {},
  sent_at: now,
  expires_at: now,
  status: 'pending',
  revision: 1,
  sender_hidden: false,
  sender_scope_type: null,
  sender_scope_id: null,
  resolved_at: null,
  resolved_by: null,
  game_id: null,
  initiating_team_id: null,
  supersedes_id: null
}
const state: RequestState = {
  id: 'r',
  requestId: 'r',
  type: 'membership',
  sentAt: now.toISOString(),
  expiresAt: now.toISOString(),
  status: 'pending',
  canAct: true,
  canWithdraw: false,
  canResend: false,
  canReject: false,
  rejectUntil: null,
  viewed: false,
  leave: null,
  news: false,
  senderOnly: false
}
const candidate = (extra: Partial<RequestState> = {}): Candidate => ({
  kind: 'request',
  rank: 1,
  sentAt: now.toISOString(),
  requestId: 'r',
  request,
  state: { ...state, ...extra }
})
async function* yieldRows(rows: Candidate[]): AsyncGenerator<Candidate> {
  yield* rows
}

describe('inbox orchestration keeps wording behind selection', () => {
  let shortNames: ReturnType<typeof mock.method>
  beforeEach(() => {
    mock.method(rights, 'currentActor', async () => actor)
    mock.method(access, 'adminScopes', async () => ({
      isAdmin: true,
      teamIds: new Set(),
      divisionIds: new Set(),
      leagueIds: new Set()
    }))
    mock.method(names, 'userNames', async () => new Map())
    shortNames = mock.method(names, 'shortNamesOf', async () => new Map())
  })
  it('filters held requests before listing or opening an inbox item, even for an administrator', async () => {
    await withQueryReplies(
      [
        ['from "teams"', []],
        [
          'from "group_requests"',
          [],
          q => {
            expect(q.parameters).includes.members(['held-request', false])
            expect(q.sql).includes('"held" =')
          }
        ],
        ['from "notification_events"', []]
      ],
      async db => {
        const { rows } = await candidateRequests(db, actor, clock)
        expect(rows.compile().parameters).includes(false)
        expect(rows.compile().sql).includes('"held" =')
        let missing: unknown
        try {
          await notificationDetail(db, actor, 'held-request', clock)
        } catch (error) {
          missing = error
        }
        expect(missing).to.have.property('code', 'notFound')
      }
    )
  })
  afterEach(() => {
    mock.restoreAll()
  })
  it('words only returned rows and carries a positive pending witness without another scan', async () => {
    mock.method(pages, 'requestPages', () =>
      yieldRows([candidate(), { ...candidate(), requestId: 's' }])
    )
    mock.method(pages, 'informationPages', () => yieldRows([]))
    const words = mock.method(wording, 'titleAndDescription', async () => ({
      title: 'Current title',
      description: 'Current text'
    }))
    await withQueryReplies([['teams', []]], async db => {
      const result = await inbox(db, actor, { limit: 1 }, clock)
      expect(result.items).length(1)
      expect(result.hasPending).equals(true)
      expect(result.nextCursor).equals(`1|${now.toISOString()}|r`)
      expect(words.mock.callCount()).equals(1)
    })
  })
  it('asks about all pending state on empty late pages, with no wording', async () => {
    mock.method(pages, 'requestPages', () => yieldRows([]))
    mock.method(pages, 'informationPages', () => yieldRows([]))
    await withQueryReplies(
      [
        ['teams', []],
        ['notification_events', [{ waiting: 1, expiry: now }]],
        ['group_requests', [{ expiry: null }]]
      ],
      async db => {
        expect(
          await inbox(
            db,
            actor,
            { history: true, cursor: '1|2999-01-01|z' },
            clock
          )
        ).deep.equals({ items: [], nextCursor: null, hasPending: true })
      }
    )
  })
  it('finds pending requests beyond Sent or an empty page and preserves expiry', async () => {
    let calls = 0
    mock.method(pages, 'requestPages', () =>
      yieldRows(++calls === 1 ? [] : [candidate()])
    )
    mock.method(pages, 'informationPages', () => yieldRows([]))
    await withQueryReplies(
      [
        ['teams', []],
        ['notification_events', [{ waiting: 0, expiry: null }]],
        ['group_requests', [{ expiry: now }]]
      ],
      async db => {
        expect(
          (await inbox(db, actor, { sent: true }, clock)).hasPending
        ).equals(true)
      }
    )
    mock.restoreAll()
    mock.method(rights, 'currentActor', async () => actor)
    mock.method(access, 'adminScopes', async () => ({
      isAdmin: true,
      teamIds: new Set(),
      divisionIds: new Set(),
      leagueIds: new Set()
    }))
    mock.method(pages, 'requestPages', () => yieldRows([]))
    await withQueryReplies(
      [
        ['teams', []],
        ['notification_events', [{ waiting: 0, expiry: null }]],
        ['group_requests', [{ expiry: null }]]
      ],
      async db => {
        expect(await hasPendingNotifications(db, actor, clock)).deep.equals({
          hasPending: false,
          nextExpiry: null
        })
      }
    )
  })
  it('renders placement details for the current reader, including removed accounts and legacy announcements', async () => {
    let deleted = false
    let metadata: Record<string, string> = {
      title: 'Team placement',
      playerId: 'player',
      teamName: 'Owls',
      description: 'Old full name'
    }
    mock.method(access, 'mayViewFullNames', async () => new Set())
    // The same mock: `restoreAll` would leave the first of two in place.
    shortNames.mock.mockImplementation(
      async () => new Map([['player', 'Ted W.']])
    )
    await withQueryReplies(
      ({ sql: statement }) => {
        if (statement.includes('from "notification_events"'))
          return [
            {
              id: 'placement',
              source_id: 'placement',
              source_type: 'draftPlacement',
              actor_id: null,
              recorded_recipients: ['reader'],
              created_at: now,
              metadata
            }
          ]
        if (statement.includes('from "users"'))
          return statement.includes('deleted_at') && deleted
            ? []
            : [{ id: 'player', merged_into: null }]
        return []
      },
      async db => {
        const read = async (): Promise<string> =>
          (await notificationDetail(db, actor, 'placement', clock)).description
        expect(await read()).eq('Ted W. joins Owls.')
        deleted = true
        expect(await read()).eq('A player joins Owls.')
        metadata = { description: 'Old full name' }
        expect(await read()).eq('A team placement was announced.')
      }
    )
  })
  it('uses batched information facts for a chat source ID and never words an inaccessible link', async () => {
    const event = {
      id: 'event',
      source_id: 'link',
      source_type: 'chatDeviceApproval',
      revision: 1,
      actor_id: null,
      recorded_recipients: ['reader'],
      created_at: now,
      metadata: { title: 'Device' }
    }
    mock.method(pages, 'requestPages', () => yieldRows([]))
    mock.method(pages, 'informationPages', () =>
      yieldRows([
        {
          kind: 'information',
          rank: 1,
          sentAt: now.toISOString(),
          requestId: 'link',
          event
        }
      ])
    )
    mock.method(projection, 'informationFacts', async () => ({
      receipts: new Map([['event', { event_id: 'event', dismissed_at: null }]]),
      links: new Map([
        [
          'link',
          { box: 'box', declined_at: null, expires_at: now, revoked_at: null }
        ]
      ])
    }))
    await withQueryReplies(
      [
        ['teams', []],
        ['notification_events', [{ waiting: 0, expiry: null }]],
        ['group_requests', [{ expiry: null }]]
      ],
      async db => {
        const result = await inbox(db, actor, { history: true }, clock)
        expect(result.items[0]).include({
          requestId: 'link',
          status: 'accepted',
          viewed: true
        })
      }
    )
  })
  it('shares state with detail projection, including sender-only text and existing read transactions', async () => {
    mock.method(wording, 'titleAndDescription', async () => ({
      title: 'Named',
      description: 'Current'
    }))
    let selected: RequestState | null = state
    mock.method(
      projection.InboxProjection.prototype,
      'requests',
      async () => new Map([['r', selected]])
    )
    await withQueryReplies([], async db => {
      expect((await notificationFor(db, actor, request, clock))?.title).equals(
        'Named'
      )
      selected = {
        ...state,
        senderOnly: true,
        canAct: false,
        canWithdraw: true
      }
      await db
        .transaction()
        .execute(async trx =>
          expect(
            (await notificationFor(trx, actor, request, clock))?.title
          ).equals('Pending invitation you sent')
        )
      selected = null
      expect(await notificationFor(db, actor, request, clock)).equals(null)
    })
  })
  it('keeps standalone chat detail on the same live receipt/link facts', async () => {
    const event = {
      id: 'event',
      source_id: 'link',
      source_type: 'chatDeviceApproval',
      revision: 1,
      actor_id: null,
      recorded_recipients: ['reader'],
      created_at: now,
      metadata: { title: 'Device' }
    }
    await withQueryReplies(
      [
        ['group_requests', []],
        ['notification_events', [event]],
        ['notification_receipts', [{ event_id: 'event', dismissed_at: null }]],
        [
          'chat_links',
          [{ box: null, declined_at: now, revoked_at: null, expires_at: now }]
        ]
      ],
      async db => {
        expect(await notificationDetail(db, actor, 'event', clock)).include({
          requestId: 'link',
          status: 'declined',
          viewed: true
        })
      }
    )
  })
})

describe('who may answer requests beyond their sides’ staff', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('reads nothing for no request', async () => {
    await withQueryReplies([], async db => {
      expect(await requestAnswerers(db, [])).deep.equals({
        userIds: [],
        divisionIds: []
      })
    })
  })
  it('names nobody for a request that is gone', async () => {
    await withQueryReplies([['from "group_requests"', []]], async db => {
      expect(await requestAnswerers(db, ['gone'])).deep.equals({
        userIds: [],
        divisionIds: []
      })
    })
  })
  it('names each one’s people and division once, a statement a table for them all', async () => {
    const guardians = mock.method(access, 'guardiansOf', async () => [
      'usr_guardian',
      'usr_added'
    ])
    await withQueryReplies(
      [
        [
          'from "group_requests"',
          [
            { id: 'g1', kind: 'game', terms: { game: { divisionId: 'd1' } } },
            // As text, as a driver without the JSON parser returns it.
            {
              id: 'g2',
              kind: 'game',
              terms: JSON.stringify({ game: { divisionId: 'd1' } })
            },
            {
              id: 'guard',
              kind: 'guardian',
              terms: { playerUserId: 'usr_child' }
            },
            { id: 'add', kind: 'playerAdd', terms: { userId: 'usr_added' } },
            { id: 'plain', kind: 'membership', terms: null }
          ],
          q => {
            expect(q.parameters).deep.equals([
              ['g1', 'g2', 'guard', 'add', 'plain', 'gone']
            ])
          }
        ],
        [
          'from "group_request_sides"',
          [{ scope_id: 'email:Owner@Example.test' }],
          q => {
            expect(q.parameters).deep.include([
              'g1',
              'g2',
              'guard',
              'add',
              'plain'
            ])
          }
        ],
        [
          'from "user_emails"',
          [{ user_id: 'usr_owner' }],
          q => {
            expect(q.parameters).deep.equals([['owner@example.test']])
          }
        ],
        [
          'from "notification_events"',
          [
            { recorded_recipients: ['usr_told', 'usr_owner'] },
            { recorded_recipients: ['usr_told'] }
          ]
        ]
      ],
      async db => {
        const { userIds, divisionIds } = await requestAnswerers(db, [
          'g1',
          'g2',
          'guard',
          'add',
          'plain',
          'gone'
        ])
        expect(userIds).to.have.members([
          'usr_added',
          'usr_owner',
          'usr_told',
          'usr_guardian'
        ])
        expect(divisionIds).deep.equals(['d1'])
      }
    )
    expect(guardians.mock.calls.map(call => call.arguments[1])).deep.equals([
      ['usr_child', 'usr_added']
    ])
  })
  it('reads no address and no guardian when nothing asks for one', async () => {
    const guardians = mock.method(access, 'guardiansOf', async () => [])
    await withQueryReplies(
      [
        [
          'from "group_requests"',
          [{ id: 'plain', kind: 'membership', terms: {} }]
        ],
        ['from "group_request_sides"', []],
        ['from "notification_events"', []]
      ],
      async db => {
        expect(await requestAnswerers(db, ['plain'])).deep.equals({
          userIds: [],
          divisionIds: []
        })
      }
    )
    expect(guardians.mock.callCount()).equals(0)
  })
})
