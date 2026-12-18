import { expect } from 'chai'
import { describe, it } from 'mocha'

import { openApiDocument } from '../openapi'
import {
  LISTING_CHATS,
  NO_SUCH_TOOL,
  PREPARING_CHANGE,
  PREVIEWING_REGISTRATIONS,
  READING_API,
  READING_CHAT,
  READING_FILE,
  READING_REGISTRATIONS,
  stepLabel
} from './stepLabels'

const read = (path: unknown, query?: unknown): string =>
  stepLabel({ name: 'api_get', input: { path, query } })

describe("Tess's step labels", function () {
  it('labels source tools without echoing untrusted paths or search text', () => {
    for (const [name, label] of [
      ['source_list_directory', 'Listing source files'],
      ['source_read_file', 'Reading TeamStation source'],
      ['source_search', 'Searching TeamStation source'],
      ['source_outline', 'Outlining source'],
      ['source_find_definition', 'Finding a definition']
    ])
      expect(
        stepLabel({ name, input: { path: 'untrusted', text: 'untrusted' } })
      ).equals(label)
  })
  it('names the registration tools without a cell, a name or an id', () => {
    for (const [name, label] of [
      ['read_text_attachment', READING_FILE],
      ['read_registration_rows', READING_REGISTRATIONS],
      ['preview_assessment_enrollment', PREVIEWING_REGISTRATIONS]
    ])
      for (const input of [
        { attachmentId: 'untrusted', text: 'untrusted', leagueId: 'untrusted' },
        {}
      ])
        expect(stepLabel({ name, input })).equals(label)
  })
  it('names the chat tools without a word of the chat, its search or a message', () => {
    for (const [name, label] of [
      ['chat_list', LISTING_CHATS],
      ['chat_read', READING_CHAT],
      ['chat_change', PREPARING_CHANGE]
    ])
      for (const input of [
        { query: 'untrusted', conversationId: 'untrusted', text: 'untrusted' },
        {}
      ])
        expect(stepLabel({ name, input })).equals(label)
  })

  it('names a read by the API document’s summary of its route', () => {
    const paths = openApiDocument('').paths as Record<
      string,
      { get?: { summary?: string } }
    >
    const games = paths['/teams/{teamId}/games'].get!.summary!
    expect(read('/teams/tem_hawks/games')).equals(`Reading: ${games}`)
    // Written with the prefix, a trailing slash, another case or a query.
    expect(read('/api/v1/teams/tem_hawks/games/')).equals(`Reading: ${games}`)
    expect(read('/TEAMS/tem_hawks/GAMES?division=sea_1')).equals(
      `Reading: ${games}`
    )
    // A fixed segment wins over a parameter in the same place.
    const summary = paths['/me/notifications/summary'].get!.summary!
    expect(summary).not.equals(paths['/me/notifications/{id}'].get!.summary)
    expect(read('/me/notifications/summary')).equals(`Reading: ${summary}`)
    expect(read('/me/notifications/ntf_1')).equals(
      `Reading: ${paths['/me/notifications/{id}'].get!.summary!}`
    )
  })

  it('falls back to "Reading the API" for a route it cannot name or a call it cannot read', () => {
    expect(read('/no/such/route')).equals(READING_API)
    expect(read(42)).equals(READING_API)
    expect(stepLabel({ name: 'api_get', input: null })).equals(READING_API)
    expect(stepLabel({ name: 'api_get', input: 'teams' })).equals(READING_API)
  })

  it('says what a refused call may not do, in the refusal’s first sentence', () => {
    expect(read('/me/api-keys')).equals(
      'Not allowed: Tess may not read, make or revoke API keys.'
    )
    expect(read('/me/account/age')).equals(
      "Not allowed: Tess may not read or set the person's own age."
    )
    expect(read('/users/usr_1/administration')).equals(
      "Not allowed: Tess may not read another person's account."
    )
    // A reason of one sentence without its stop gets one.
    expect(read('/teams/../me/account')).equals(
      'Not allowed: That path is not allowed.'
    )
    expect(read('https://example.test/teams')).equals(
      'Not allowed: Give a path under /api/v1, starting with /, such as /teams, not a URL.'
    )
    for (const [method, path, says] of [
      [
        'PUT',
        '/me/account/password',
        'Not allowed: Tess may not change or reset a password.'
      ],
      [
        'POST',
        '/director/events/gam_1/claim',
        "Not allowed: Tess may not act as TS Director's camera."
      ],
      ['DELETE', '/me/account', 'Not allowed: Tess may not delete an account.']
    ])
      expect(
        stepLabel({
          name: 'confirmChange',
          input: { method, path, summary: 'x' }
        })
      ).equals(says)
  })

  it('labels a proposed change, a play and a merge among them, and a tool there is not', () => {
    for (const path of [
      '/teams/tem_1/games',
      '/games/gam_1/events',
      '/games/gam_1/live-streams',
      '/me/merges'
    ])
      expect(
        stepLabel({
          name: 'confirmChange',
          input: { method: 'POST', path, summary: 'Add' }
        }),
        path
      ).equals(PREPARING_CHANGE)
    expect(
      stepLabel({ name: 'confirmChange', input: { method: 'GET', path: 1 } })
    ).equals(PREPARING_CHANGE)
    expect(stepLabel({ name: 'runSql', input: {} })).equals(NO_SUCH_TOOL)
  })

  it('never names an id, a query value or a body', () => {
    const secret = 'tem_secret_9f3c'
    for (const label of [
      read(`/teams/${secret}/games`, { division: 'sea_secret_9f3c' }),
      read(`/teams/${secret}/games?division=sea_secret_9f3c`),
      read(`/no/${secret}`),
      read(`/me/api-keys/${secret}`),
      stepLabel({
        name: 'confirmChange',
        input: {
          method: 'POST',
          path: '/me/merges',
          body: { email: 'casey@example.test', code: secret },
          summary: `Merge ${secret}`
        }
      }),
      stepLabel({
        name: 'confirmChange',
        input: {
          method: 'POST',
          path: `/teams/${secret}/games`,
          body: { name: secret },
          summary: `Add ${secret}`
        }
      }),
      stepLabel({ name: `tool_${secret}`, input: {} })
    ])
      expect(label).not.contains('secret')
  })
})
