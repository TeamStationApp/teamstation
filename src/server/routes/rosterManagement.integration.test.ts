import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { rosterEditFixture } from '../../../e2e/fixtures/scoringRosterEditFixture'
import { asRosterEntry } from '../../common/api'
import { managesRoster } from '../../common/roles'
import { userIdOfGumbo } from '../../common/userId'
import { testDatabaseUrl } from '../../migrate/testDatabase'

describe('the roster-edit fixture’s databases', function () {
  this.timeout(60000)
  it('never show one test what another wrote, side by side or later', async function () {
    type Fixture = Awaited<ReturnType<typeof rosterEditFixture>>
    const player = userIdOfGumbo(100)
    const jerseyIn = async (fixture: Fixture): Promise<string | null> => {
      const response = await fetch(
        `${fixture.backendUrl}/api/v1/teams/away/roster?includeFullNames=true`
      )
      expect(response.status).equals(200)
      const entries = ((await response.json()) as unknown[]).map(asRosterEntry)
      return entries.find(row => row.userId === player)?.jersey ?? null
    }
    const written = await rosterEditFixture('http://127.0.0.1:1', 0)
    let first: string | null
    try {
      const beside = await rosterEditFixture('http://127.0.0.1:1', 0)
      try {
        for (const fixture of [written, beside])
          await fixture.roles(['scorekeeper'])
        first = await jerseyIn(written)
        expect(first).not.equals('77')
        const saved = await fetch(
          `${written.backendUrl}/api/v1/teams/away/players/${player}/settings`,
          {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              jersey: '77',
              bats: 'switch',
              throws: 'left',
              positions: ['SS']
            })
          }
        )
        expect(saved.status).equals(200)
        expect(await jerseyIn(written)).equals('77')
        expect(await jerseyIn(beside)).equals(first)
      } finally {
        await beside.close()
      }
    } finally {
      await written.close()
    }
    const later = await rosterEditFixture('http://127.0.0.1:1', 0)
    try {
      await later.roles(['scorekeeper'])
      expect(await jerseyIn(later)).equals(first)
    } finally {
      await later.close()
    }
  })

  it('fail with the database’s own error when none can be made, not with the cleanup’s', async () => {
    // In a process of its own: the cluster's address is read as it starts.
    const url = new URL(testDatabaseUrl)
    url.pathname = '/teamstation_no_such_database'
    const fixture =
      require.resolve('../../../e2e/fixtures/scoringRosterEditFixture')
    const { stdout, stderr } = await promisify(execFile)(
      process.execPath,
      [
        '-r',
        'sucrase/register',
        '-r',
        './src/test/scoringDomSetup.cjs',
        '-e',
        `require(${JSON.stringify(fixture)})
          .rosterEditFixture('http://127.0.0.1:1', 0)
          .then(() => 'made one', error => error.message)
          .then(said => { console.log(said); process.exit(0) })`
      ],
      {
        env: { ...process.env, TS_TEST_DATABASE_URL: url.href },
        timeout: 50000
      }
    )
    expect(stdout.trim()).equals(
      'database "teamstation_no_such_database" does not exist'
    )
    expect(stderr).includes('Fixture cleanup failed')
  })
})

describe('scorekeeper roster-management exception', function () {
  this.timeout(60000)
  it('authorizes settings/full names independently of coaching and preserves basic names', async function () {
    const fixture = await rosterEditFixture('http://127.0.0.1:1', 0)
    const get = async (query: string): Promise<Response> =>
      await fetch(fixture.backendUrl + '/api/v1/teams/away/roster' + query)
    const put = async (team: string, userId = 100): Promise<Response> =>
      await fetch(
        fixture.backendUrl +
          `/api/v1/teams/${team}/players/${userIdOfGumbo(userId)}/settings`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jersey: '12',
            bats: 'switch',
            throws: 'left',
            positions: ['SS', '2B']
          })
        }
      )
    try {
      for (const scope of ['division', 'league'] as const) {
        await fixture.roles(['scorekeeper'], scope)
        expect((await get('?includeFullNames=true')).status).equals(200)
        expect((await put('away')).status).equals(200)
      }
      for (const role of ['scorekeeper', 'coach', 'admin'] as const) {
        await fixture.roles([role])
        expect(managesRoster({ teams: { away: [role] } }, 'away')).equals(true)
        const result = await get('?includeFullNames=true')
        expect(result.status).equals(200)
        const entries = ((await result.json()) as unknown[]).map(asRosterEntry)
        expect(
          entries.find(row => row.userId === userIdOfGumbo(100))?.nameDetails
            ?.displayName
        ).equals('Mookie Betts')
        expect((await put('away')).status).equals(200)
        expect((await put('other')).status).equals(404)
        expect((await put('away', 900)).status).equals(404)
      }
      for (const role of ['songkeeper', 'videographer'] as const) {
        await fixture.roles([role])
        expect((await get('?includeFullNames=true')).status).equals(404)
        expect((await put('away')).status).equals(404)
      }
      await fixture.roles(['scorekeeper'])
      for (const query of ['', '?includeFullNames=false']) {
        const entries = (await (await get(query)).json()) as Array<
          Record<string, unknown>
        >
        // The scorekeeper may read the player in full, so the basic read
        // names him so, the public label beside it, with no name details.
        expect(
          entries.find(row => row.userId === userIdOfGumbo(100))
        ).to.include({ shortName: 'Mookie Betts', compactName: 'Mookie B' })
        expect(entries.every(row => row.nameDetails == null)).equals(true)
      }
      for (const query of [
        '?includeFullNames=1',
        '?includeFullNames=true&includeFullNames=false'
      ])
        expect((await get(query)).status).equals(400)
      await fixture.roles([])
      expect((await get('?includeFullNames=true')).status).equals(404)
      expect((await put('away')).status).equals(404)
      expect(managesRoster(undefined, 'away')).equals(false)
      expect(
        managesRoster({ teams: { away: ['scorekeeper'] } }, 'other')
      ).equals(false)
      expect(managesRoster({ teams: {} }, undefined)).equals(false)
    } finally {
      await fixture.close()
    }
  })
})
