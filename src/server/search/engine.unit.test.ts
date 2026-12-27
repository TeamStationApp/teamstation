import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { SearchGroupResult } from '../../common/search/types'
import { withQueryReplies } from '../../test/queryReplies'
import type { SpaceSettings } from '../media/spacesHls'
import { searchOnce } from './engine'
import type { ReaderCache } from './readerCache'

const actor = { userId: 'reader', scopes: [], isAdmin: false }
const none = {
  teamIds: new Set<string>(),
  divisionIds: new Set<string>(),
  leagueIds: new Set<string>()
}
/** What a socket keeps of a reader who administers two leagues. */
const reader = {
  of: () => ({
    reach: async () => none,
    adminLeagueIds: async () => new Set(['lea_a', 'lea_b'])
  })
} as unknown as ReaderCache

describe('the leagues a reader administers, as a search answers them', () => {
  /** Each league found, with what the database says of its seasons. */
  const search = async (
    mode: 'all' | 'adminLeagues',
    hasSeason: Array<boolean | null>
  ): Promise<SearchGroupResult[]> => {
    let results: SearchGroupResult[] = []
    await withQueryReplies(
      ({ sql }) =>
        sql.includes('from leagues l')
          ? hasSeason.map((has, index) => ({
              id: `lea_${'ab'[index]}`,
              name: `Side ${index}`,
              city: 'Demo City',
              region: 'Ohio',
              country: 'US',
              logo_path: null,
              league_logo_path: null,
              inside: true,
              miles: null,
              has_season: has
            }))
          : [],
      async db => {
        const answer = await searchOnce(
          db,
          mode === 'all' ? null : actor,
          { text: 'side', location: null, mode },
          { space: {} as unknown as SpaceSettings, jevBaseUrl: '', reader }
        )
        results = answer.results as SearchGroupResult[]
        if (mode === 'adminLeagues') expect(answer.locations).deep.equals([])
      }
    )
    return results
  }

  it('say whether each has a season to schedule', async () => {
    const found = await search('adminLeagues', [true, false])
    expect(found.map(row => [row.id, row.hasSeason])).deep.equals([
      ['lea_a', true],
      ['lea_b', false]
    ])
  })

  it('say it in no other search', async () => {
    const [found] = await search('all', [null])
    expect(found.id).equals('lea_a')
    expect(found).not.have.property('hasSeason')
  })
})
