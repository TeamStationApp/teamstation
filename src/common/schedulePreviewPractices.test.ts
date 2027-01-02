import { mock } from 'node:test'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { ScheduleOption } from './autoScheduler/types'
import type {
  PlannedPractice,
  PracticeShortfall
} from './practiceScheduler/types'
import {
  asPreparedPreview,
  asPreviewRequest,
  asPreviewResult,
  asPublication,
  asSchedulePreview,
  editedPractices,
  playingGroups,
  type SchedulePreview,
  withPracticesOf
} from './schedulePreviews'

const practice = (key: string): PlannedPractice => ({
  key,
  divisionId: 'sea_west',
  teamId: 'tem_hawks',
  fieldId: 'fld_one',
  startAt: '2027-03-01T16:00:00.000Z',
  endAt: '2027-03-01T17:30:00.000Z'
})
const shortfall: PracticeShortfall = {
  divisionId: 'sea_west',
  teamId: 'tem_hawks',
  weekOf: '2027-03-01',
  part: 'weekdays',
  wanted: 1,
  placed: 0,
  cause: 'noFieldTime'
}
const games: ScheduleOption = {
  games: [],
  fairness: [],
  reasons: [],
  unmet: [],
  score: []
}
/** A preview as a server from before practices answers it. */
const plain = {
  id: 'spv_one',
  leagueId: 'lea_west',
  mode: 'full',
  existing: 'replace',
  status: 'open',
  createdAt: '2027-01-01T00:00:00.000Z',
  options: [games],
  blocking: null,
  edits: { option: 0, rejectedGameKeys: [], addedGames: [] },
  replacing: 0,
  publishedOption: null,
  publishedAt: null,
  teams: [],
  divisions: [],
  fields: []
}

describe('a build that asks for practices', () => {
  it('says so only when the app sends it', () => {
    const request = { mode: 'full' }
    expect(asPreviewRequest(request)).not.have.property('practices')
    expect(
      asPreviewRequest({ ...request, practices: false })
    ).not.have.property('practices')
    expect(asPreviewRequest({ ...request, practices: true })).deep.include({
      practices: true
    })
  })

  it('has the groups of the divisions that play games, without one left alone', () => {
    const group = (
      id: string,
      ...divisionIds: string[]
    ): {
      id: string
      divisionIds: string[]
      interleagueGames: Record<string, number>
    } => ({
      id,
      divisionIds,
      interleagueGames: Object.fromEntries(
        divisionIds.map(division => [division, 2])
      )
    })
    const groups = [group('three', 'a', 'b', 'c'), group('two', 'a', 'c')]
    expect(playingGroups(groups, () => true)).deep.equals(groups)
    expect(playingGroups(groups, id => id !== 'c')).deep.equals([
      group('three', 'a', 'b')
    ])
  })
})

describe('a preview’s practices on the wire', () => {
  it('reads one without them as before, with no key of theirs', () => {
    const read = asSchedulePreview(plain)
    expect(read).not.any.keys(
      'replacingPractices',
      'practiceFields',
      'joinedTeams',
      'sharedCoaches'
    )
    expect(read.edits).not.have.property('displacedPracticeKeys')
    expect(read.options).deep.equals([games])
  })

  it('reads each option’s practices, or that they failed, and what the page shows of them', () => {
    const option = {
      ...games,
      practices: [practice('one')],
      shortfalls: [shortfall],
      joinedTeamIds: { one: ['tem_owls'] },
      bookedOver: { one: { league: 'Eastside', kind: 'game' as const } }
    }
    const sent = {
      ...plain,
      options: [option, { ...games, practicesFailed: true as const }],
      edits: { ...plain.edits, displacedPracticeKeys: ['one'] },
      replacingPractices: 3,
      practiceFields: [
        {
          id: 'fld_one',
          name: 'Practice area',
          venueName: 'Example Park',
          byVenue: false,
          timezone: 'UTC'
        }
      ],
      joinedTeams: [{ id: 'tem_owls', name: 'Owls' }],
      sharedCoaches: [
        { divisionIds: ['sea_west'], teams: [['tem_hawks', 'tem_owls']] }
      ],
      divisions: [
        {
          id: 'sea_west',
          name: 'Majors',
          timezone: 'UTC',
          gameMinutes: 90,
          bufferMinutes: 20,
          startsOn: '2027-03-01',
          participants: ['tem_hawks'],
          fieldIds: [],
          playsGames: false
        }
      ]
    }
    const read = asSchedulePreview(sent)
    expect(read.options).deep.equals(sent.options)
    expect(read).deep.include({
      edits: sent.edits,
      replacingPractices: 3,
      practiceFields: sent.practiceFields,
      joinedTeams: sent.joinedTeams,
      sharedCoaches: sent.sharedCoaches
    })
    expect(read.divisions[0]).include({ playsGames: false, bufferMinutes: 20 })
  })

  it('reads the server’s own practices as plain fields, and refuses ones of another shape', () => {
    const read = (practices: unknown, shortfalls: unknown = []): unknown =>
      asSchedulePreview({
        ...plain,
        options: [{ ...games, practices, shortfalls }]
      }).options[0]
    const parsed = mock.method(Date, 'parse')
    try {
      expect(read([practice('one'), practice('two')])).deep.include({
        practices: [practice('one'), practice('two')]
      })
      // The server checked every time before it stored it.
      expect(parsed.mock.callCount()).equals(0)
    } finally {
      parsed.mock.restore()
    }
    const late = { ...shortfall, timeLimit: true as const }
    expect(read([], [late, { ...shortfall, timeLimit: false }])).deep.include({
      shortfalls: [late, shortfall]
    })
    for (const wrong of [{}, [null], [{ ...practice('one'), startAt: 5 }]])
      expect(() => read(wrong)).throws(TypeError)
    for (const wrong of [{}, [{ ...shortfall, cause: 'weather' }]])
      expect(() => read([], wrong)).throws(TypeError)
  })

  it('reads practices sent without their shortfalls as short of none', () => {
    const [option] = asSchedulePreview({
      ...plain,
      options: [{ ...games, practices: [practice('one')] }]
    }).options
    expect(option.shortfalls).deep.equals([])
  })

  it('counts a publication’s practices only when the server does', () => {
    const counts = { preview: plain, scheduled: 1, awaiting: 0, removed: 0 }
    expect(asPublication(counts)).not.have.property('practices')
    expect(
      asPublication({ ...counts, practices: { scheduled: 4, removed: 2 } })
        .practices
    ).deep.equals({ scheduled: 4, removed: 2 })
  })
})

describe('an option’s practices after its edits', () => {
  const practices = [practice('one'), practice('two')]
  const option = { practices, shortfalls: [] }
  it('are its own when no key is displaced', () => {
    expect(editedPractices(option, { option: 0 }, 0)).deep.equals(practices)
    expect(
      editedPractices(option, { option: 0, displacedPracticeKeys: [] }, 0)
    ).deep.equals(practices)
  })
  it('leave out the displaced ones of the edited option, and of no other', () => {
    const edits = { option: 0, displacedPracticeKeys: ['one'] }
    expect(editedPractices(option, edits, 0)).deep.equals([practices[1]])
    expect(editedPractices(option, edits, 1)).deep.equals(practices)
  })
  it('are none for an option whose practices failed, or built without any', () => {
    expect(
      editedPractices({ practices, practicesFailed: true }, { option: 0 }, 0)
    ).deep.equals([])
    expect(editedPractices({}, { option: 0 }, 0)).deep.equals([])
  })
})

describe('the answer to an edit or a publication', () => {
  const held = {
    ...games,
    practices: [practice('one')],
    shortfalls: [shortfall],
    joinedTeamIds: { one: ['tem_owls'] },
    bookedOver: { one: { league: 'Eastside', kind: 'game' as const } }
  }
  const previewOf = (
    options: SchedulePreview['options'],
    id = 'spv_one'
  ): SchedulePreview => ({ ...asSchedulePreview({ ...plain, id }), options })
  const before = previewOf([held, { ...games, practices: [], shortfalls: [] }])

  it('takes each option’s practices from the preview it changed', () => {
    const answer = previewOf([{ ...games, reasons: ['Later'] }, games])
    expect(withPracticesOf(answer, before).options).deep.equals([
      { ...held, reasons: ['Later'] },
      before.options[1]
    ])
  })
  it('keeps practices it has, and an option whose practices failed', () => {
    const own = { ...games, practices: [practice('two')], shortfalls: [] }
    const failed = { ...games, practicesFailed: true as const }
    const answer = previewOf([own, failed])
    expect(withPracticesOf(answer, before)).deep.equals(answer)
  })
  it('stays as answered for games alone, or from another preview', () => {
    const answer = previewOf([games, games, games])
    expect(withPracticesOf(answer, previewOf([games]))).deep.equals(answer)
    expect(withPracticesOf(answer, undefined)).equals(answer)
    expect(withPracticesOf(answer, previewOf([held], 'spv_two'))).equals(answer)
  })
})

describe('a prepared build and its result', () => {
  it('has each league’s input, the limit they share and what may stay', () => {
    const prepared = { id: 'spv_one', input: {}, solverLimitMs: 60_000 }
    expect(asPreparedPreview(prepared)).deep.equals(prepared)
    const both = {
      ...prepared,
      practices: [{ leagueId: 'lea_west', name: 'Westside', input: {} }],
      practiceLimitMs: 90_000,
      keep: { games: [], practices: [practice('one')] }
    }
    expect(asPreparedPreview(both)).deep.equals(both)
  })

  const result = { options: [games, games], blocking: null }
  const placed = { practices: [practice('one')], shortfalls: [shortfall] }
  it('is the same without practices as it always was', () => {
    // The stored fingerprint of a result is of this text.
    expect(JSON.stringify(asPreviewResult(result))).equals(
      JSON.stringify(result)
    )
    expect(
      Object.keys(asPreviewResult({ ...result, provenOptimal: false }))
    ).deep.equals(['options', 'blocking', 'provenOptimal'])
  })
  it('takes an entry of practices for each option, and that one failed', () => {
    expect(
      asPreviewResult({ ...result, practices: [placed, { failed: true }] })
        .practices
    ).deep.equals([placed, { failed: true }])
  })
  it('refuses another number of entries, and lists that are none or too long', () => {
    for (const [practices, message] of [
      ['none', 'Submit the practices of each schedule option'],
      [[placed], 'Submit the practices of each schedule option'],
      [[placed, null], 'Submit the practices of each schedule option'],
      [[placed, { practices: [] }], 'Submit a bounded list of practices'],
      [
        [placed, { practices: new Array(20001).fill(0), shortfalls: [] }],
        'Submit a bounded list of practices'
      ]
    ] as const)
      expect(() => asPreviewResult({ ...result, practices })).throws(
        TypeError,
        message
      )
  })
})
