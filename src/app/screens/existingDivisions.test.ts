import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  type ExistingDivision,
  rankExistingDivisions,
  searchExistingDivisions
} from './existingDivisions'

const division = (
  id: string,
  startsOn: string | null,
  seasonName: string | null = null
): ExistingDivision => ({
  id,
  name: id,
  startsOn,
  endsOn: null,
  seasonName
})

describe('existing divisions', () => {
  it('ranks undated divisions first, then newest to oldest', () => {
    const ranked = rankExistingDivisions([
      division('10U 2024', '2024-03-01'),
      division('Majors', null),
      division('10U 2026', '2026-03-01', 'Spring 2026'),
      division('AAA', null),
      division('11U 2025', '2025-03-01')
    ])
    expect(ranked.map(d => d.id)).deep.equals([
      'AAA',
      'Majors',
      '10U 2026',
      '11U 2025',
      '10U 2024'
    ])
  })

  it('keeps every match in rank order, by name or season, every word', () => {
    const ranked = rankExistingDivisions([
      division('10U', '2026-03-01', 'Spring 2026'),
      division('10U', '2025-03-01', 'Spring 2025'),
      division('Majors', '2026-03-01', 'Spring 2026')
    ])
    expect(searchExistingDivisions(ranked, '')).has.length(3)
    expect(
      searchExistingDivisions(ranked, '10u').map(d => d.seasonName)
    ).deep.equals(['Spring 2026', 'Spring 2025'])
    expect(
      searchExistingDivisions(ranked, 'spring 2026').map(d => d.name)
    ).deep.equals(['10U', 'Majors'])
    expect(searchExistingDivisions(ranked, 'AAA')).deep.equals([])
  })

  it('breaks a tie of start dates by name, and ranks nothing as nothing', () => {
    expect(
      rankExistingDivisions([
        division('Minors', '2026-03-01'),
        division('Majors', '2026-03-01'),
        division('AA', '2026-03-01')
      ]).map(d => d.id)
    ).deep.equals(['AA', 'Majors', 'Minors'])
    for (const startsOn of ['2026-03-01', null])
      expect(
        rankExistingDivisions(
          ['Majors', '10U', '8U', '12U'].map(id => division(id, startsOn))
        ).map(d => d.id)
      ).deep.equals(['8U', '10U', '12U', 'Majors'])
    expect(rankExistingDivisions([])).deep.equals([])
    expect(searchExistingDivisions([], 'majors')).deep.equals([])
    expect(searchExistingDivisions([], '   ')).deep.equals([])
  })
})
