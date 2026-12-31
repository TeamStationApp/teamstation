import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  API_KEY_AREA_LABELS,
  API_KEY_AREAS,
  asApiKey,
  asApiKeyCreate,
  normalizePermissions,
  secretPreview
} from './apiKeys'

describe('API key permissions', function () {
  it('stores each write with its read, once each, in Account order', function () {
    expect(
      normalizePermissions([
        'team:write',
        'account:read',
        'team:read',
        'gameEvents:write'
      ])
    ).deep.equals([
      'account:read',
      'gameEvents:read',
      'gameEvents:write',
      'team:read',
      'team:write'
    ])
    expect(normalizePermissions([])).deep.equals([])
  })

  it('takes a trimmed name of 1 to 80 characters and at least one permission', function () {
    expect(
      asApiKeyCreate({ name: '  Agent ', permissions: ['umpire:write'] })
    ).deep.equals({
      name: 'Agent',
      permissions: ['umpire:read', 'umpire:write']
    })
    for (const body of [
      { name: '', permissions: ['team:read'] },
      { name: ' ', permissions: ['team:read'] },
      { name: 'x'.repeat(81), permissions: ['team:read'] },
      { name: 'Agent', permissions: [] },
      { name: 'Agent', permissions: ['team:admin'] },
      { name: 'Agent', permissions: 'team:read' },
      { name: 7, permissions: ['team:read'] }
    ])
      expect(() => asApiKeyCreate(body), JSON.stringify(body)).to.throw()
  })

  it('reads a key whose secret could not be opened', function () {
    const key = asApiKey({
      id: 'uak_1',
      name: 'Agent',
      secret: null,
      createdAt: '2026-10-28T00:00:00.000Z',
      permissions: ['team:read']
    })
    expect(key.secret).equals(null)
    expect(secretPreview(key.secret)).equals('Cannot be shown')
    expect(secretPreview('tsk_abcdefghijk')).equals('tsk_abcd…')
  })

  it('lists a key without a permission this build does not know', function () {
    const key = {
      id: 'uak_1',
      name: 'Agent',
      secret: null,
      createdAt: '2026-10-28T00:00:00.000Z'
    }
    expect(
      asApiKey({
        ...key,
        permissions: ['parking:write', 'venue:read', 'team:read', 7]
      }).permissions
    ).deep.equals(['team:read', 'venue:read'])
    expect(
      asApiKey({ ...key, permissions: ['parking:read'] }).permissions
    ).deep.equals([])
    expect(() => asApiKey({ ...key, permissions: 'team:read' })).to.throw()
    // A new key still refuses one: only the list is read this way.
    expect(() =>
      asApiKeyCreate({ name: 'Agent', permissions: ['parking:read'] })
    ).to.throw()
  })

  it('names every area, in the order Create API key lists them', function () {
    expect(Object.keys(API_KEY_AREA_LABELS)).deep.equals([...API_KEY_AREAS])
    expect(
      API_KEY_AREAS.map(area => {
        const { title, subtext } = API_KEY_AREA_LABELS[area]
        return [area, title, subtext]
      })
    ).deep.equals([
      [
        'account',
        'Account settings',
        'Name, email, photo, home, onboarding, and memberships'
      ],
      [
        'gameEvents',
        'Game events',
        'Scoring, lineups, roster, stats, RSVPs, game plans, guests, walk-up songs, and narration'
      ],
      ['schedule', 'Schedule', 'View and create games and events'],
      ['league', 'League details', undefined],
      ['division', 'Division details', undefined],
      ['team', 'Team details', undefined],
      ['umpire', 'Umpire management', undefined],
      [
        'people',
        'People and roles',
        'Add or remove people, roles, and invites'
      ],
      ['venue', 'Venues and fields', 'Venues, field claims, and places'],
      ['live', 'Live streaming', 'Stream keys and cameras for a game'],
      [
        'video',
        'Recorded video',
        'Watch, upload, download, and delete recordings'
      ],
      ['sponsor', 'Sponsors', 'League logos, reels, and sponsor rows'],
      ['social', 'Follows and notifications', undefined],
      [
        'merge',
        'Merge accounts',
        'Combine another account with yours, or two player records'
      ],
      [
        'import',
        'Import games',
        'Bring in games, their players, and their plays from another app, or replace the plays, for teams you score'
      ]
    ])
  })

  it('gives each area a read and a write', function () {
    for (const area of API_KEY_AREAS)
      expect(
        asApiKeyCreate({ name: 'Agent', permissions: [`${area}:write`] })
          .permissions
      ).deep.equals([`${area}:read`, `${area}:write`])
  })
})
