import { expect } from 'chai'
import { describe, it } from 'mocha'

import { asGameChoices, asStoredGameRules } from './stored'

describe('stored game rules', function () {
  it('keeps a valid preset, overrides and choices', function () {
    expect(
      asStoredGameRules({
        preset: 'ipride.C',
        overrides: { homeRunLimit: 2, extraInningRunner: { fromInning: 8 } },
        choices: { homeRuns: 'home', runLimit: false }
      })
    ).deep.equals({
      preset: 'ipride.C',
      overrides: { homeRunLimit: 2, extraInningRunner: { fromInning: 8 } },
      choices: { homeRuns: 'home', runLimit: false }
    })
  })

  it('keeps a null on a switch that takes one, and drops it on one that does not', function () {
    expect(
      asStoredGameRules({
        overrides: { homeRunLimit: null, strikesForOut: null, stealing: null }
      })
    ).deep.equals({ overrides: { homeRunLimit: null } })
  })

  it('drops unknown keys, bad values and an unknown preset', function () {
    expect(
      asStoredGameRules({
        preset: 'ipride.F',
        overrides: {
          homeRunLimit: -1,
          fielders: 12,
          stealing: 'no',
          nextYear: true,
          tiesAllowed: false
        },
        teamColour: 'red'
      })
    ).deep.equals({ overrides: { tiesAllowed: false } })
  })

  it('leaves out empty overrides and choices', function () {
    expect(
      asStoredGameRules({
        preset: 'baseball',
        overrides: { stealing: 'no' },
        choices: { homeRuns: 'choose' }
      })
    ).deep.equals({ preset: 'baseball' })
  })

  it('reads a value that is not an object as nothing', function () {
    for (const raw of [null, undefined, [], 'ipride.C', 7]) {
      expect(asStoredGameRules(raw), String(raw)).deep.equals({})
    }
  })

  it('drops prototype names without throwing', function () {
    expect(
      asStoredGameRules(
        JSON.parse(
          '{"preset":"toString","overrides":{"__proto__":1,"constructor":1}}'
        )
      )
    ).deep.equals({})
  })

  it('leaves out nested overrides and choices that are not objects, without throwing', function () {
    for (const nested of [null, ['stealing'], 'stealing']) {
      expect(
        asStoredGameRules({
          preset: 'ipride.C',
          overrides: nested,
          choices: nested
        }),
        JSON.stringify(nested)
      ).deep.equals({ preset: 'ipride.C' })
    }
  })

  it('keeps valid game choices only', function () {
    for (const homeRuns of ['own', 'home', 'lower', 'higher'] as const) {
      expect(asGameChoices({ homeRuns })).deep.equals({ homeRuns })
    }
    expect(asGameChoices({ runLimit: true })).deep.equals({ runLimit: true })
    expect(
      asGameChoices({ homeRuns: 'choose', runLimit: 'yes', inning: 3 })
    ).deep.equals({})
    expect(asGameChoices(null)).deep.equals({})
    expect(asGameChoices('x')).deep.equals({})
  })
})
