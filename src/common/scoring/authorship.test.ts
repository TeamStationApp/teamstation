import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { ScoringAction } from './actions'
import {
  alignAuthors,
  asScoringAuthorship,
  authorshipForWire,
  emptyAuthorship,
  isEmptyAuthorship,
  SCORING_REMOVAL_LIMIT,
  stampAuthorship,
  type StoredAuthorship,
  storedAuthorship
} from './authorship'
import { newSetup } from './lineup'
import type { GameSetup } from './state'

const ball: ScoringAction = { type: 'pitch', call: 'B' }
const strike: ScoringAction = { type: 'pitch', call: 'C' }
const single: ScoringAction = { type: 'result', eventType: 'single' }
const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
/** Two teams of nine whose visitors bat in order, or with the last two swapped. */
const setup = (swapped = false): GameSetup => {
  const nine = (first: number): Array<{ gumboId: number; shortName: string }> =>
    Array.from({ length: 9 }, (_, i) => ({
      gumboId: first + i,
      shortName: `Player ${first + i}`
    }))
  const made = newSetup(
    {
      away: { id: 'team-away', name: 'Visitors' },
      home: { id: 'team-home', name: 'Hosts' }
    },
    { away: nine(101), home: nine(201) }
  )
  const order = made.sides.away.battingOrder
  if (swapped) order.push(...order.splice(-2).reverse())
  return made
}
/** Rosters a read or the server reconciled, which nobody scored. */
const roster: ScoringAction = { type: 'lineup', kind: 'roster', setup: setup() }
const otherRoster: ScoringAction = {
  type: 'lineup',
  kind: 'roster',
  setup: setup(true)
}
/** The roster of a scorer who changed the visitors' lineup. */
const marked: ScoringAction = {
  type: 'lineup',
  kind: 'roster',
  side: 'away',
  setup: setup(true),
  keepSlot: true
}

let ids = 0
const newId = (): string => `r${++ids}`
const at = (
  ...entries: Array<[number, ScoringAction[]]>
): Map<number, ScoringAction[]> => new Map(entries)
/** The author ids per at-bat, as a reader sees them. */
const authors = (stored: StoredAuthorship): Record<string, unknown[]> =>
  Object.fromEntries(
    Object.entries(stored.plays).map(([index, list]) => [
      index,
      list.map(author => (author == null ? null : stored.users[author]))
    ])
  )

describe('scoring authorship', () => {
  it('stamps only the new tail of an append', () => {
    const first = stampAuthorship(
      emptyAuthorship(),
      at(),
      at([0, [ball]]),
      'ann',
      newId
    )
    const second = stampAuthorship(
      first,
      at([0, [ball]]),
      at([0, [ball, strike]]),
      'bob',
      newId
    )
    expect(authors(second)).deep.equals({ 0: ['ann', 'bob'] })
    expect(second.removals).deep.equals([])
  })
  it('records an Undo of the last action as a removal by its scorer', () => {
    const first = stampAuthorship(
      emptyAuthorship(),
      at(),
      at([0, [ball, strike]]),
      'ann',
      newId
    )
    const undone = stampAuthorship(
      first,
      at([0, [ball, strike]]),
      at([0, [ball]]),
      'bob',
      newId
    )
    expect(authors(undone)).deep.equals({ 0: ['ann'] })
    expect(undone.removals).lengthOf(1)
    const [removal] = undone.removals
    expect(undone.users[removal.user]).equals('bob')
    expect(removal.atBatIndex).equals(0)
    expect(removal.actions).deep.equals([strike])
    expect(removal.sequence).equals(1)
  })
  it('keeps the prefix authors of a correction and stamps its new suffix', () => {
    const first = stampAuthorship(
      emptyAuthorship(),
      at(),
      at([0, [ball, strike, strike]]),
      'ann',
      newId
    )
    const corrected = stampAuthorship(
      first,
      at([0, [ball, strike, strike]]),
      at([0, [ball, ball, strike]]),
      'bob',
      newId
    )
    expect(authors(corrected)).deep.equals({ 0: ['ann', 'bob', 'bob'] })
    expect(corrected.removals[0].actions).deep.equals([strike, strike])
  })
  it('records every action of a deleted at-bat as removed', () => {
    const first = stampAuthorship(
      emptyAuthorship(),
      at(),
      at([0, [single, close]], [1, [ball]]),
      'ann',
      newId
    )
    const deleted = stampAuthorship(
      first,
      at([0, [single, close]], [1, [ball]]),
      at([0, [single, close]]),
      'ann',
      newId
    )
    expect(authors(deleted)).deep.equals({ 0: ['ann', 'ann'] })
    expect(deleted.removals).lengthOf(1)
    expect(deleted.removals[0]).include({ atBatIndex: 1 })
    expect(deleted.removals[0].actions).deep.equals([ball])
  })
  it('compares a reopened at-bat with its own earlier actions', () => {
    // `before` maps the at-bat from its retained row; `after` from the
    // current play the Undo reopened, which overrides it.
    const first = stampAuthorship(
      emptyAuthorship(),
      at(),
      at([0, [ball, single]]),
      'ann',
      newId
    )
    const reopened = stampAuthorship(
      first,
      at([0, [ball, single]]),
      at([0, [ball]]),
      'bob',
      newId
    )
    expect(authors(reopened)).deep.equals({ 0: ['ann'] })
    expect(reopened.removals[0].actions).deep.equals([single])
  })
  it('keeps alignment for a write no scorer made and records no removal', () => {
    const first = stampAuthorship(
      emptyAuthorship(),
      at(),
      at([0, [ball, strike]]),
      'ann',
      newId
    )
    const lineup: ScoringAction = { type: 'lineup', kind: 'roster' }
    const coach = stampAuthorship(
      first,
      at([0, [ball, strike]]),
      at([0, [ball, lineup]]),
      undefined,
      newId
    )
    expect(authors(coach)).deep.equals({ 0: ['ann', null] })
    expect(coach.removals).deep.equals([])
  })
  it('leaves a roster nobody scored to nobody when an Undo puts it back', () => {
    for (const back of [otherRoster, roster]) {
      const undone = stampAuthorship(
        { users: ['ann'], plays: { 0: [0, null] }, removals: [] },
        at([0, [ball, roster]]),
        at([0, [back]]),
        'bob',
        newId
      )
      expect(authors(undone)).deep.equals({ 0: [null] })
      expect(undone.removals).lengthOf(1)
      expect(undone.users[undone.removals[0].user]).equals('bob')
      expect(undone.removals[0].actions).deep.equals([ball])
    }
  })
  it('leaves a read’s roster saved with a scorer’s pitch to nobody', () => {
    const saved = stampAuthorship(
      { users: ['ann'], plays: { 0: [0] }, removals: [] },
      at([0, [ball]]),
      at([0, [ball, roster, strike]]),
      'bob',
      newId
    )
    expect(authors(saved)).deep.equals({ 0: ['ann', null, 'bob'] })
    expect(saved.removals).deep.equals([])
  })
  it('credits a roster a scorer changed, and keeps it in removals', () => {
    const changed = stampAuthorship(
      { users: ['ann'], plays: { 0: [0] }, removals: [] },
      at([0, [ball]]),
      at([0, [ball, marked]]),
      'bob',
      newId
    )
    expect(authors(changed)).deep.equals({ 0: ['ann', 'bob'] })
    const undone = stampAuthorship(
      changed,
      at([0, [ball, marked]]),
      at([0, [ball]]),
      'ann',
      newId
    )
    expect(authors(undone)).deep.equals({ 0: ['ann'] })
    expect(undone.removals).lengthOf(1)
    expect(undone.users[undone.removals[0].user]).equals('ann')
    expect(undone.removals[0].actions).deep.equals([marked])
  })
  it('takes the credit an older write gave a roster nobody scored', () => {
    for (const writer of ['bob', undefined]) {
      const next = stampAuthorship(
        { users: ['ann'], plays: { 0: [0, 0] }, removals: [] },
        at([0, [roster, ball]]),
        at([0, [roster, ball, strike]]),
        writer,
        newId
      )
      expect(authors(next)).deep.equals({ 0: [null, 'ann', writer ?? null] })
      // With nothing else of hers, Ann is no longer named at all.
      const alone = stampAuthorship(
        { users: ['ann'], plays: { 0: [0] }, removals: [] },
        at([0, [roster]]),
        at([0, [roster, ball]]),
        writer,
        newId
      )
      expect(authors(alone)).deep.equals({ 0: [null, writer ?? null] })
      expect(alone.users).deep.equals(writer == null ? [] : [writer])
    }
  })
  it('records no removal when only such a roster goes', () => {
    const first = stampAuthorship(
      { users: ['ann'], plays: { 0: [0, 0] }, removals: [] },
      at([0, [ball, strike]]),
      at([0, [ball]], [1, [roster]]),
      'bob',
      newId
    )
    expect(first.removals.map(removal => removal.sequence)).deep.equals([1])
    const gone = stampAuthorship(
      first,
      at([0, [ball]], [1, [roster]]),
      at([0, [ball]]),
      'bob',
      newId
    )
    expect(gone.removals.map(removal => removal.sequence)).deep.equals([1])
    const next = stampAuthorship(
      gone,
      at([0, [ball]]),
      at([0, []]),
      'bob',
      newId
    )
    expect(next.removals.map(removal => removal.sequence)).deep.equals([1, 2])
    expect(next.removals[1].actions).deep.equals([ball])
  })
  // As the server stamps them: without the fields that tell the two apart.
  const personal: ScoringAction = { type: 'lineup', kind: 'roster' }
  const automatic: ScoringAction = { type: 'lineup', kind: 'roster' }
  const putBack: ScoringAction = { type: 'lineup', kind: 'roster' }
  const isUnscored = (action: ScoringAction): boolean =>
    action === automatic || action === putBack
  it('records the removal of a scorer’s roster that one nobody scored replaces', () => {
    const undone = stampAuthorship(
      { users: ['ann'], plays: { 0: [0, 0, null] }, removals: [] },
      at([0, [ball, personal, automatic]]),
      at([0, [ball, putBack]]),
      'bob',
      newId,
      isUnscored
    )
    expect(authors(undone)).deep.equals({ 0: ['ann', null] })
    expect(undone.removals).lengthOf(1)
    expect(undone.users[undone.removals[0].user]).equals('bob')
    expect(undone.removals[0].actions).lengthOf(1)
    expect(undone.removals[0].actions[0]).equals(personal)
  })
  it('credits a scorer’s roster that replaces one nobody scored', () => {
    const changed = stampAuthorship(
      { users: ['ann'], plays: { 0: [0, null] }, removals: [] },
      at([0, [ball, automatic]]),
      at([0, [ball, personal]]),
      'bob',
      newId,
      isUnscored
    )
    expect(authors(changed)).deep.equals({ 0: ['ann', 'bob'] })
    expect(changed.removals).deep.equals([])
  })
  it('keeps the stamp of an action rebuilt with its properties reordered', () => {
    const first = stampAuthorship(
      emptyAuthorship(),
      at(),
      at([0, [ball]]),
      'ann',
      newId
    )
    const reordered = JSON.parse('{"call":"B","type":"pitch"}') as ScoringAction
    const again = stampAuthorship(
      first,
      at([0, [ball]]),
      at([0, [reordered, strike]]),
      'bob',
      newId
    )
    expect(authors(again)).deep.equals({ 0: ['ann', 'bob'] })
  })
  it(`keeps only the latest ${SCORING_REMOVAL_LIMIT} removals`, () => {
    let stored = emptyAuthorship()
    for (let i = 0; i < SCORING_REMOVAL_LIMIT + 5; i++) {
      stored = stampAuthorship(stored, at(), at([0, [ball]]), 'ann', newId)
      stored = stampAuthorship(stored, at([0, [ball]]), at(), 'bob', newId)
    }
    expect(stored.removals).lengthOf(SCORING_REMOVAL_LIMIT)
    expect(stored.removals.at(-1)!.sequence).equals(SCORING_REMOVAL_LIMIT + 5)
    expect(stored.removals[0].sequence).equals(6)
  })
  it('drops interned users nothing names any longer', () => {
    const first = stampAuthorship(
      emptyAuthorship(),
      at(),
      at([0, [ball]]),
      'ann',
      newId
    )
    const replaced = stampAuthorship(
      { ...first, removals: [] },
      at([0, [ball]]),
      at([0, [strike]]),
      undefined,
      newId
    )
    expect(replaced.users).deep.equals([])
    expect(isEmptyAuthorship(replaced)).equals(true)
  })
  it('stays aligned with every record over 300 seeded writes', () => {
    let seed = 3
    const next = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed / 2 ** 32
    }
    const pool = [ball, strike, single, close, roster]
    let records = new Map<number, ScoringAction[]>()
    let stored = emptyAuthorship()
    for (let step = 0; step < 300; step++) {
      const after = new Map<number, ScoringAction[]>()
      for (const [index, actions] of records)
        if (next() > 0.1)
          after.set(
            index,
            next() < 0.3
              ? actions.slice(0, Math.floor(next() * actions.length))
              : actions
          )
      const index = Math.floor(next() * 6)
      after.set(index, [
        ...(after.get(index) ?? []),
        pool[Math.floor(next() * pool.length)]
      ])
      const user = next() < 0.2 ? undefined : next() < 0.5 ? 'ann' : 'bob'
      stored = stampAuthorship(stored, records, after, user, newId)
      for (const [atBat, actions] of after)
        expect(stored.plays[String(atBat)], `step ${step}`).lengthOf(
          actions.length
        )
      for (const [atBat, actions] of after)
        actions.forEach((action, i) => {
          if (action === roster)
            expect(stored.plays[String(atBat)][i], `step ${step}`).equals(null)
        })
      for (const removal of stored.removals)
        expect(removal.actions, `step ${step}`).not.includes(roster)
      for (const author of Object.values(stored.plays).flat())
        if (author != null) expect(author).lessThan(stored.users.length)
      records = after
    }
  })
  it('reads only well-formed stored authorship', () => {
    expect(storedAuthorship(null)).deep.equals(emptyAuthorship())
    expect(storedAuthorship({ users: ['a', 3] })).deep.equals(emptyAuthorship())
    // A stale update stream from the text stream's development builds is not
    // authorship, and is ignored.
    expect(storedAuthorship({ updates: [{ lines: ['Ball'] }] })).deep.equals(
      emptyAuthorship()
    )
    expect(
      storedAuthorship({
        users: ['ann'],
        plays: { 0: [0, 5, null], x: [0], 1: 'no' },
        removals: [
          { id: 'r', sequence: 1, user: 0, atBatIndex: 0, actions: [ball] },
          { id: 'bad', sequence: 2, user: 9, atBatIndex: 0, actions: [] }
        ]
      })
    ).deep.equals({
      users: ['ann'],
      plays: { 0: [0, null, null] },
      removals: [
        { id: 'r', sequence: 1, user: 0, atBatIndex: 0, actions: [ball] }
      ]
    })
  })
  it('maps survivors and names for the wire, and reads the wire back', () => {
    const stored: StoredAuthorship = {
      users: ['old', 'bob'],
      plays: { 0: [0, 1, null] },
      removals: [
        { id: 'r', sequence: 1, user: 1, atBatIndex: 0, actions: [strike] }
      ]
    }
    const wire = authorshipForWire(
      stored,
      id => (id === 'old' ? 'ann' : id),
      new Map([['ann', 'Ann A.']])
    )
    expect(wire).deep.equals({
      plays: { 0: ['ann', 'bob', null] },
      removals: [
        {
          id: 'r',
          sequence: 1,
          userId: 'bob',
          atBatIndex: 0,
          actions: [strike]
        }
      ],
      names: { ann: 'Ann A.', bob: '' }
    })
    expect(asScoringAuthorship(JSON.parse(JSON.stringify(wire)))).deep.equals(
      wire
    )
    expect(() => asScoringAuthorship('nope')).throws(TypeError)
    expect(
      asScoringAuthorship({
        plays: { 0: ['a', 3], y: ['b'] },
        removals: [{ id: 1 }],
        names: { a: 'A', b: 2 }
      })
    ).deep.equals({
      plays: { 0: ['a', null] },
      removals: [],
      names: { a: 'A' }
    })
  })
  it('aligns one author per log action, none past the stored segments', () => {
    expect(
      alignAuthors(
        [
          { atBatIndex: 0, count: 2 },
          { atBatIndex: 1, count: 2 }
        ],
        { 0: ['ann', 'bob'], 1: ['bob'] },
        5
      )
    ).deep.equals(['ann', 'bob', 'bob', null, null])
    expect(
      alignAuthors([{ atBatIndex: 0, count: 3 }], undefined, 2)
    ).deep.equals([null, null])
  })
})
