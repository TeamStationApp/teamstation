import { expect } from 'chai'
import { describe, it } from 'mocha'

import { TESS_HIDDEN } from '../../common/api'
import { answerQuery, changeView } from './changes'

type Row = Parameters<typeof changeView>[0]

const NOW = new Date('2026-05-02T15:00:00.000Z')

const row = (values: Partial<Row>): Row => ({
  id: '00000000-0000-4000-8000-000000000001',
  user_id: 'usr_demo',
  method: 'POST',
  path: '/me/merges',
  body: null,
  summary: 'Merge your other account',
  status: 'pending',
  result: null,
  created_at: NOW,
  expires_at: new Date(NOW.getTime() + 60000),
  started_at: null,
  details: null,
  plays: null,
  clears: false,
  kind: 'api',
  after_chat: false,
  ...values
})

describe("a change's card", function () {
  it('never shows a code or a key, while the change waits or after', function () {
    const body = { email: 'casey@example.test', code: '482913' }
    const cleared = { ...body, code: TESS_HIDDEN }
    const statuses = [
      'pending',
      'running',
      'done',
      'failed',
      'expired'
    ] as const
    for (const status of statuses) {
      // Before its body is cleared and after, the card reads the same.
      for (const stored of [body, cleared])
        expect(changeView(row({ status, body: stored }), NOW).body).deep.equals(
          cleared
        )
      expect(
        changeView(row({ status, body: { apiKey: 'tsk_demo' } }), NOW).body
      ).deep.equals({ apiKey: TESS_HIDDEN })
    }
  })

  it('shows an invite’s own code, while the change waits and after', function () {
    const body = { scopeType: 'team', scopeId: 'tem_demo', code: 'eagles2026' }
    for (const status of ['pending', 'done', 'failed'] as const)
      expect(
        changeView(row({ status, path: '/invites', body }), NOW).body
      ).deep.equals(body)
  })

  it('shows a whole game as its number of plays, its body read or not', function () {
    const path = '/games/gam_1/events'
    for (const status of ['pending', 'done'] as const)
      for (const body of [null, { plays: [{ about: { atBatIndex: 0 } }] }]) {
        expect(
          changeView(row({ status, path, body, plays: 312 }), NOW).body
        ).deep.equals({ plays: '312 plays' })
        expect(
          changeView(row({ status, path, body, plays: 1 }), NOW).body
        ).deep.equals({ plays: '1 play' })
      }
    // A few plays she wrote herself are shown as they are.
    expect(
      changeView(row({ path, body: { plays: [] } }), NOW).body
    ).deep.equals({ plays: [] })
  })
})

describe('the query a confirmed change is sent with', function () {
  const path = '/games/gam_1/events'
  const live = { mode: 'live', plays: [] }

  it('asks a live post of plays for what it wrote', function () {
    for (const each of [path, `${path}/`, '/Games/gam_1/Events'])
      expect(answerQuery('POST', { path: each, search: '' }, live)).deep.equals(
        {
          answer: 'edits'
        }
      )
    expect(answerQuery('POST', { path, search: '?x=1' }, live)).deep.equals({
      answer: 'edits'
    })
  })

  it('adds nothing to any other change, or to one that says what it wants', function () {
    for (const [method, at, search, body] of [
      ['POST', path, '?answer=edits', live],
      ['POST', path, '', { plays: [] }],
      ['POST', path, '', null],
      ['PATCH', path, '', live],
      ['POST', '/games/gam_1/lineups', '', live]
    ] as const)
      expect(
        answerQuery(method, { path: at, search }, body),
        `${method} ${at}${search}`
      ).equals(undefined)
  })
})
