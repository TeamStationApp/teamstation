import { mock } from 'node:test'

import { expect } from 'chai'
import { type CompiledQuery, type RawBuilder, sql } from 'kysely'
import { describe, it } from 'mocha'

import { forbidden } from '../../common/errors'
import {
  assignedScore,
  compareMatches,
  type MatchScore,
  matchScore,
  ownWords,
  wordsOf
} from '../../common/search/match'
import type { SearchAsk } from '../../common/search/types'
import { withQueryReplies } from '../../test/queryReplies'
<<<<<<< origin/develop
import * as access from '../access'
import * as rights from '../groups/rights'
=======
import type { Actor } from '../auth/sessions'
>>>>>>> paul/schedulingImprovements
import { shownMatchWords } from '../users/rosterCandidates'
import {
  gather,
  keepsPerson,
  nameWords,
  PER_KIND,
  personScore,
  storedHits,
  storedNamesFound
} from './gather'
import type { ReaderReads } from './readerCache'

describe('a search for the leagues the reader administers', function () {
  const actor = { userId: 'reader', scopes: [], isAdmin: false }
  const reach = {
    teamIds: new Set<string>(),
    divisionIds: new Set<string>(),
    leagueIds: new Set<string>()
  }
  const search = async (
    leagueIds: ReadonlySet<string> | null,
    text = 'side',
    reader: Actor | null = actor
  ): Promise<{ names: string[]; queries: CompiledQuery[] }> => {
    const queries: CompiledQuery[] = []
    let names: string[] = []
    await withQueryReplies(
      query => {
        queries.push(query)
        return Array.from({ length: 30 }, (_, index) => ({
          id: `lea_${index}`,
          name: `Side ${index}`,
          city: null,
          region: null,
          country: null,
          inside: true,
          miles: null
        }))
      },
      async db => {
        const found = await gather(
          db,
          reader,
          { text, location: null, mode: 'adminLeagues' },
          {
            reader: {
              reach: async () => reach,
              adminLeagueIds: async () => leagueIds
            } as unknown as ReaderReads
          }
        )
        expect(
          found.candidates.every(e => e.candidate.kind === 'league')
        ).equals(true)
        names = found.candidates.map(entry => entry.candidate.name)
      }
    )
    return { names, queries }
  }

  it('reads leagues alone, only those they administer, and answers at most a kind’s most', async function () {
    const { names, queries } = await search(new Set(['lea_a', 'lea_b']))
    expect(names).length(PER_KIND)
    expect(queries).length(1)
    expect(queries[0].sql).includes('from leagues l where l.id = any(')
    // Whether each has a season comes in the same read.
    expect(queries[0].sql).includes('z.league_id = f.id) as has_season')
    expect(queries[0].parameters).deep.include(['lea_a', 'lea_b'])
  })

  it('reads every league for a site administrator', async function () {
    const { queries } = await search(null)
    expect(queries).length(1)
    expect(queries[0].sql).not.includes('l.id = any(')
  })

  it('reads nothing for somebody who administers none, with nothing typed, or signed out', async function () {
    expect((await search(new Set())).queries).length(0)
    expect((await search(new Set(['lea_a']), ' ')).queries).length(0)
    expect((await search(new Set(['lea_a']), 'side', null)).queries).length(0)
  })
})

describe('a search of everything, signed out', function () {
  it('reads every kind of organization once each, and tells its caller', async function () {
    const queries: CompiledQuery[] = []
    const told: number[] = []
    await withQueryReplies(
      query => {
        queries.push(query)
        return []
      },
      async db => {
        const found = await gather(
          db,
          null,
          { text: 'side', location: null, mode: 'all' },
          {
            onGroups: groups => told.push(groups.length),
            reader: { reach: async () => ({}) } as unknown as ReaderReads
          }
        )
        expect(found.candidates).deep.equals([])
      }
    )
    expect(
      queries.some(({ sql }) => sql.includes('from seasons z where'))
    ).equals(false)
    for (const table of ['from leagues l', 'from divisions s', 'from teams t'])
      expect(queries.filter(({ sql }) => sql.includes(table))).length(1)
    expect(told).deep.equals([0])
  })
})

describe('keepsPerson', function () {
  it('keeps for Add Existing Player only somebody every typed word found', function () {
    // "Jose Ramirez": "jose" finds Jose Altuve, "ramirez" finds nobody.
    expect(keepsPerson(['jose', 'ramirez'], ['jose'], true)).equals(false)
    expect(keepsPerson(['jose', 'ramirez'], [], true)).equals(false)
    expect(keepsPerson(['jose', 'ramirez'], ['jose', 'ramirez'], true)).equals(
      true
    )
  })

  it('keeps for Add Existing Player somebody one typed word alone found', function () {
    expect(keepsPerson(['jose'], ['jose'], true)).equals(true)
    expect(keepsPerson(['jose'], [], true)).equals(false)
  })

  it('keeps everybody listed with nothing typed', function () {
    expect(keepsPerson([], [], true)).equals(true)
    expect(keepsPerson([], [], false)).equals(true)
  })

  it('keeps for the search elsewhere anybody one typed word found', function () {
    expect(keepsPerson(['jose', 'ramirez'], ['jose'], false)).equals(true)
    expect(keepsPerson(['jose', 'ramirez'], [], false)).equals(false)
  })
})

/** `part` as Postgres is sent it, selected. */
async function compiledSql(
  part: RawBuilder<unknown>
): Promise<{ text: string; parameters: readonly unknown[] }> {
  let out = { text: '', parameters: [] as readonly unknown[] }
  await withQueryReplies([], async db => {
    const query = sql`select ${part}`.compile(db)
    out = { text: query.sql, parameters: query.parameters }
  })
  return out
}

describe('storedNamesFound', function () {
  async function compiled(
    typed: string[],
    every: boolean
  ): Promise<{ text: string; parameters: readonly unknown[] }> {
    return await compiledSql(storedNamesFound(typed, every))
  }

  it('asks for everybody with no typed word', async function () {
    for (const every of [true, false]) {
      const { text, parameters } = await compiled([], every)
      expect(text).equals('select true')
      expect(parameters).deep.equals([])
    }
  })

  it('asks for Add Existing Player only rows every typed word is in, so a search no row matches in full reads one empty page', async function () {
    // "jose r": "r" is in most stored names, "jose" in few. Asking for any
    // word filled every page with rows keepsPerson then dropped.
    const { text, parameters } = await compiled(['jose', 'r'], true)
    expect(text.match(/ like /g)).lengthOf(2)
    expect(text).includes(' and ')
    expect(text).not.includes(' or ')
    expect(parameters).deep.equals(['jose', 'r'])
  })

  it('asks for the search elsewhere rows any one typed word is in', async function () {
    const { text, parameters } = await compiled(['jose', 'r'], false)
    expect(text.match(/ like /g)).lengthOf(2)
    expect(text).includes(' or ')
    expect(text).not.includes(' and ')
    expect(parameters).deep.equals(['jose', 'r'])
  })

  it('asks for a typed % or _ as itself', async function () {
    const { parameters } = await compiled(['50%_'], true)
    expect(parameters).deep.equals(['50\\%\\_'])
  })
})

describe('storedHits', function () {
  it('counts for the search elsewhere the typed words in each row', async function () {
    const { text, parameters } = await compiledSql(
      storedHits(['jose', 'r'], false)
    )
    expect(text.match(/ like /g)).lengthOf(2)
    expect(text).includes(' + ')
    expect(parameters).deep.equals(['jose', 'r'])
  })

  it('counts nothing for Add Existing Player, whose every row holds every typed word', async function () {
    const { text, parameters } = await compiledSql(
      storedHits(['jose', 'r'], true)
    )
    expect(text).equals('select 0')
    expect(parameters).deep.equals([])
  })

  it('counts nothing with no typed word', async function () {
    expect((await compiledSql(storedHits([], false))).text).equals('select 0')
  })
})

describe('ownWords', function () {
  // Manny Machado, read with no display name repeating his names.
  const manny = ['manny', 'machado']

  it('finds Manny Machado for Add Existing Player by "ma manny", the surname begun first', function () {
    // "ma" ties on manny and machado; taking manny would leave "manny" none.
    const found = ownWords(['ma', 'manny'], manny)
    expect(found).deep.equals(['ma', 'manny'])
    expect(keepsPerson(['ma', 'manny'], found, true)).equals(true)
  })

  it('finds him by "manny ma" too', function () {
    const found = ownWords(['manny', 'ma'], manny)
    expect(found).deep.equals(['manny', 'ma'])
    expect(keepsPerson(['manny', 'ma'], found, true)).equals(true)
  })

  it('gives each typed word a name word of its own: "ma ma" does not find one "ma" name', function () {
    const found = ownWords(['ma', 'ma'], ['manny', 'ramirez'])
    expect(found).deep.equals(['ma'])
    expect(keepsPerson(['ma', 'ma'], found, true)).equals(false)
  })

  it('finds a typed word inside a name word, as the ranking does', function () {
    expect(ownWords(['rez'], ['ramirez'])).deep.equals(['rez'])
  })

  it('lists for the search elsewhere the words that found somebody', function () {
    const found = ownWords(['jose', 'ramirez'], ['jose', 'altuve'])
    expect(found).deep.equals(['jose'])
    expect(keepsPerson(['jose', 'ramirez'], found, false)).equals(true)
    expect(keepsPerson(['jose', 'ramirez'], found, true)).equals(false)
  })

  it('finds nothing with nothing typed or no name', function () {
    expect(ownWords([], manny)).deep.equals([])
    expect(ownWords(['ma'], [])).deep.equals([])
  })
})

describe('nameWords', function () {
  it('reads a display name that repeats the first and last names once', function () {
    // As a roster player is stored: display name "First Last".
    expect(nameWords('Manny', 'Machado', 'Manny Machado')).deep.equals([
      'manny',
      'machado'
    ])
    expect(nameWords('Manny', 'Machado', '')).deep.equals(['manny', 'machado'])
  })

  it('keeps the display name words the first and last names do not hold', function () {
    expect(nameWords('Manuel', 'Machado', 'Manny Machado')).deep.equals([
      'manuel',
      'machado',
      'manny'
    ])
    expect(nameWords(null, null, 'Manny Machado')).deep.equals([
      'manny',
      'machado'
    ])
  })

  it('lets no typed word take a name word the display name only repeats', function () {
    // "man" and "manny" both want manny; machado holds neither.
    for (const display of ['Manny Machado', '']) {
      const found = ownWords(
        ['man', 'manny'],
        nameWords('Manny', 'Machado', display)
      )
      expect(found).deep.equals(['man'])
      expect(keepsPerson(['man', 'manny'], found, true)).equals(false)
    }
    const found = ownWords(
      ['ma', 'manny'],
      nameWords('Manny', 'Machado', 'Manny Machado')
    )
    expect(keepsPerson(['ma', 'manny'], found, true)).equals(true)
  })
})

describe('assignedScore', function () {
  it('scores the typed words each on a name word of its own, best first', function () {
    // matchScore gives "ma" manny and leaves "manny" none.
    expect(assignedScore(['ma', 'manny'], ['manny', 'machado'])).deep.equals({
      matched: 2,
      points: 5,
      coverage: 7 / 12,
      words: ['prefix', 'perfect']
    })
  })

  it('matches as many typed words as ownWords does', function () {
    for (const [typed, names] of [
      [
        ['man', 'manny'],
        ['manny', 'machado']
      ],
      [
        ['ma', 'ma'],
        ['manny', 'ramirez']
      ],
      [
        ['jose', 'ramirez'],
        ['jose', 'altuve']
      ],
      [[], ['manny']],
      [['ma'], []]
    ]) {
      expect(assignedScore(typed, names).matched).equals(
        ownWords(typed, names).length
      )
    }
  })
})

describe('personScore', function () {
  interface Ranked {
    candidate: { id: string; name: string }
    score: MatchScore
  }
  const typed = ['ma', 'manny']
  /** Manny Machado, read in full, with this display name. */
  const machado = (display: string): Ranked => ({
    candidate: { id: 'usr_machado', name: 'Manny Machado' },
    score: personScore(
      typed,
      wordsOf('Manny Machado'),
      { first_name: 'Manny', last_name: 'Machado', display_name: display },
      true,
      true
    )
  })
  // Manuel Margot, read in full, who goes by Manny: kept for "ma manny" too.
  const margot = (): Ranked => ({
    candidate: { id: 'usr_margot', name: 'Manuel Margot' },
    score: personScore(
      typed,
      wordsOf('Manuel Margot'),
      {
        first_name: 'Manuel',
        last_name: 'Margot',
        display_name: 'Manny Margot'
      },
      true,
      true
    )
  })

  it('ranks Add Existing Player alike whatever the display name', function () {
    const plain = machado('').score
    for (const display of ['Manny Machado', 'M. Machado']) {
      const score = machado(display).score
      expect(score.matched).equals(plain.matched)
      expect(score.points).equals(plain.points)
      expect(score.words).deep.equals(plain.words)
    }
    expect(machado('Manny Machado').score).deep.equals(plain)
  })

  it('ranks Manny Machado first for "ma manny", whatever his display name', function () {
    for (const display of ['', 'Manny Machado', 'M. Machado']) {
      const ranked = [margot(), machado(display)].sort(compareMatches)
      expect(ranked.map(each => each.candidate.id)).deep.equals([
        'usr_machado',
        'usr_margot'
      ])
    }
  })

  it('ranks Jo Adell, his surname hidden and both names typed whole, as if read in full', function () {
    const words = ['jo', 'adell']
    const adell = { first_name: 'Jo', last_name: 'Adell', display_name: '' }
    const hidden = personScore(
      words,
      wordsOf('Jo A.'),
      adell,
      false,
      true,
      shownMatchWords(words, 'Jo A.', adell)
    )
    expect(hidden).deep.equals(
      personScore(words, wordsOf('Jo Adell'), adell, true, true)
    )
    expect(hidden.matched).equals(words.length)
  })

  it('ranks the search elsewhere as before, on all three names', function () {
    const row = {
      first_name: 'Manny',
      last_name: 'Machado',
      display_name: 'Manny Machado'
    }
    expect(
      personScore(typed, wordsOf('Manny Machado'), row, true, false)
    ).deep.equals(
      matchScore(typed, { name: wordsOf('Manny Machado Manny Machado') })
    )
  })
})

describe('people search reach', () => {
  it('uses managing and active participant teams to resolve people within the caller’s reachable league', async () => {
    const wards = mock.method(access, 'guardedRows', async () => [])
    try {
      await withQueryReplies(
        [
          ['own_teams', [{ kind: 'league', id: 'own-league' }]],
          [
            'inside_teams',
            [],
            query => {
              expect(query.parameters).to.deep.include(['own-league'])
              expect(query.sql).includes('from division_team_parents')
              expect(query.sql).includes('where active and division_id')
            }
          ]
        ],
        async db => {
          const result = await gather(
            db,
            { userId: 'organizer', scopes: [], isAdmin: false },
            { mode: 'people', text: 'Runner', location: null }
          )
          expect(result.candidates).deep.equals([])
        }
      )
    } finally {
      wards.mock.restore()
    }
  })
})

describe('league people search', () => {
  const organizer = { userId: 'organizer', scopes: [], isAdmin: false }
  const ask = (more: Partial<SearchAsk> = {}): SearchAsk => ({
    mode: 'people',
    text: 'Runner',
    location: null,
    forLeague: 'league',
    ...more
  })
  const reach: [string, unknown[]] = ['own_teams', []]

  it("finds the league's players or sign-in assessors in place of the reach and wards", async () => {
    const admin = mock.method(rights, 'canAdminister', async () => true)
    const wards = mock.method(access, 'guardedRows', async () => [])
    try {
      for (const [role, account] of [
        ['player', false],
        ['assessor', true]
      ] as const)
        await withQueryReplies(
          [
            reach,
            [
              'shown as',
              [],
              query => {
                expect(query.sql).includes('league_pool_identities')
                expect(query.sql).not.includes('inside_teams')
                expect(query.sql.includes('user_emails')).equals(account)
                expect(query.parameters).includes('league')
              }
            ]
          ],
          async db => {
            const found = await gather(db, organizer, ask({ leagueRole: role }))
            expect(found.candidates).deep.equals([])
          }
        )
      expect(wards.mock.callCount()).equals(0)
      expect(admin.mock.calls[0].arguments[2]).deep.equals({
        kind: 'league',
        id: 'league'
      })
    } finally {
      mock.restoreAll()
    }
  })

  it('finds nobody for a reader who may not administer the league', async () => {
    for (const refusal of [
      async () => false,
      async () => {
        throw forbidden('Sign in to manage organizations')
      }
    ]) {
      mock.method(rights, 'canAdminister', refusal)
      try {
        await withQueryReplies([reach], async db => {
          expect((await gather(db, organizer, ask())).candidates).deep.equals(
            []
          )
        })
      } finally {
        mock.restoreAll()
      }
    }
  })

  it('fails the search when the administrator check itself fails', async () => {
    mock.method(rights, 'canAdminister', async () => {
      throw new Error('the database is gone')
    })
    try {
      // The search fails whether or not the reach was read by then.
      await withQueryReplies(
        () => [],
        async db => {
          let failed: unknown
          await gather(db, organizer, ask()).catch((error: unknown) => {
            failed = error
          })
          expect(String(failed)).includes('the database is gone')
        }
      )
    } finally {
      mock.restoreAll()
    }
  })
})
