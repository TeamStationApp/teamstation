import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  API_KEY_AREAS,
  type ApiKeyPermission,
  holdsEveryPermission
} from '../../common/apiKeys'
import {
  asMergeProof,
  type MergedAwayAccount,
  refusalToMerge
} from './mergeAccounts'

describe('the proof an account merge takes', function () {
  it('takes a key, or an address and its code', function () {
    expect(asMergeProof({ apiKey: ' tsk_one ' })).deep.equals({
      apiKey: 'tsk_one'
    })
    expect(
      asMergeProof({ email: ' Casey@Example.test ', code: ' 123456 ' })
    ).deep.equals({ email: 'casey@example.test', code: '123456' })
  })

  it('takes exactly one of them', function () {
    for (const body of [
      {},
      { apiKey: 'tsk_one', email: 'casey@example.test', code: '123456' },
      { apiKey: 'tsk_one', code: '123456' }
    ])
      expect(() => asMergeProof(body), JSON.stringify(body)).throws(
        'Give either apiKey, or email and the code sent to it, and not both'
      )
    for (const body of [
      { email: 'casey@example.test' },
      { code: '123456' },
      { apiKey: 5 },
      null
    ])
      expect(() => asMergeProof(body), JSON.stringify(body)).throws()
  })
})

describe('a key that proves an account', function () {
  // Import is not one anybody may give, so no key is short for want of it.
  const all = API_KEY_AREAS.filter(area => area !== 'import').flatMap(
    (area): ApiKeyPermission[] => [`${area}:read`, `${area}:write`]
  )

  it('holds every permission there is', function () {
    expect(holdsEveryPermission(all)).equals(true)
    expect(holdsEveryPermission([...all].reverse())).equals(true)
    expect(
      holdsEveryPermission([...all, 'import:read', 'import:write'])
    ).equals(true)
  })

  it('is short with any one of them missing', function () {
    for (const missing of all)
      expect(
        holdsEveryPermission(all.filter(held => held !== missing)),
        missing
      ).equals(false)
    expect(holdsEveryPermission([])).equals(false)
  })
})

describe('the account a merge closes', function () {
  const now = new Date('2026-06-15T12:00:00Z')
  const open: MergedAwayAccount = {
    isAdmin: false,
    loginEnabled: true,
    disabledAt: null,
    mergedInto: null,
    birthYear: null,
    birthMonth: null,
    isAdult: false
  }
  const code = (change: Partial<MergedAwayAccount>): string | undefined =>
    refusalToMerge({ ...open, ...change }, now)?.code

  it('may be of an unknown age, a teenager’s or an adult’s', function () {
    expect(code({})).equals(undefined)
    expect(code({ birthYear: 2012, birthMonth: 1 })).equals(undefined)
    expect(code({ isAdult: true })).equals(undefined)
  })

  it('may not be a child’s, a site administrator’s, closed or merged', function () {
    expect(code({ birthYear: 2016, birthMonth: 1 })).equals('forbidden')
    expect(code({ isAdmin: true })).equals('forbidden')
    expect(code({ loginEnabled: false })).equals('conflict')
    expect(code({ disabledAt: now })).equals('conflict')
    expect(code({ mergedInto: 'usr_other' })).equals('conflict')
  })
})
