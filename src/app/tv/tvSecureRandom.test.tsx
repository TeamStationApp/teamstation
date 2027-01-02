import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import { NativeModules } from 'react-native'

import { SecureRandomUnavailable } from '../../common/secureRandomSource'
import { uuidAfter } from '../../test/secureSource'
import { tvUuid } from './tvSecureRandom'

describe('the TV’s secure ids', function () {
  const original: unknown = NativeModules.TVSession
  afterEach(() => {
    NativeModules.TVSession = original
  })

  it('are made of sixteen bytes its native module gives', function () {
    const asked: number[] = []
    NativeModules.TVSession = {
      secureRandomBytes: (length: number) => {
        asked.push(length)
        return new Array<number>(length).fill(0xff)
      }
    }
    expect(tvUuid()).equals('ffffffff-ffff-4fff-bfff-ffffffffffff')
    expect(tvUuid()).match(uuidAfter(''))
    expect(asked).deep.equals([16, 16])
  })

  it('are refused when it gives nothing, too few, or has no such method', function () {
    for (const module of [
      undefined,
      {},
      { secureRandomBytes: () => null },
      { secureRandomBytes: () => [1, 2, 3] },
      {
        secureRandomBytes: () => {
          throw new Error('Not ready')
        }
      }
    ]) {
      NativeModules.TVSession = module
      expect(() => tvUuid()).throws(SecureRandomUnavailable)
    }
  })
})
