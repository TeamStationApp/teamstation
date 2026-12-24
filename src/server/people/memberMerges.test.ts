import { expect } from 'chai'
import { describe, it } from 'mocha'

import { memberMergeRefusal, type MergingRecord } from './memberMerges'

describe('why two player records may not be merged', function () {
  const both = { keepUserId: 'usr_one', closeUserId: 'usr_two' }
  const fine: MergingRecord = {
    seen: true,
    spokenForAs: 'guardian',
    merged: false,
    signsIn: false
  }
  const code = (change: Partial<MergingRecord>): Array<string | undefined> => {
    const other = { ...fine, ...change }
    // Whichever of the two it is.
    return [
      memberMergeRefusal(both, [fine, other])?.code,
      memberMergeRefusal(both, [other, fine])?.code
    ]
  }

  it('is nothing when the caller speaks for both and neither signs in', function () {
    expect(memberMergeRefusal(both, [fine, fine])).equals(undefined)
  })

  it('is each its own refusal, on either record', function () {
    expect(code({ seen: false })).deep.equals(['notFound', 'notFound'])
    expect(code({ spokenForAs: null })).deep.equals(['forbidden', 'forbidden'])
    expect(code({ merged: true })).deep.equals(['conflict', 'conflict'])
    expect(code({ signsIn: true })).deep.equals(['conflict', 'conflict'])
    expect(memberMergeRefusal(both, [fine])?.code).equals('notFound')
    expect(
      memberMergeRefusal({ keepUserId: 'usr_one', closeUserId: 'usr_one' }, [
        fine
      ])?.code
    ).equals('conflict')
  })

  it('is a refusal when the caller speaks for each in another way', function () {
    expect(code({ spokenForAs: 'staff' })).deep.equals([
      'forbidden',
      'forbidden'
    ])
    for (const spokenForAs of ['administrator', 'staff'] as const) {
      const record = { ...fine, spokenForAs }
      expect(memberMergeRefusal(both, [record, record])).equals(undefined)
    }
  })

  it('says nothing else about a record the caller cannot see, or speak for', function () {
    const hidden = {
      seen: false,
      spokenForAs: null,
      merged: true,
      signsIn: true
    }
    expect(code(hidden)).deep.equals(['notFound', 'notFound'])
    expect(code({ ...hidden, seen: true })).deep.equals([
      'forbidden',
      'forbidden'
    ])
  })
})
