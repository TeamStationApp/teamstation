import { expect } from 'chai'
import { describe, it } from 'mocha'

import { stubGlobal } from './stubGlobal'

describe('stubGlobal', function () {
  it('stands in for a read-only global and puts it back', function () {
    const name = 'stubGlobalReadOnly'
    Object.defineProperty(globalThis, name, {
      configurable: true,
      value: 'original'
    })
    try {
      const restore = stubGlobal(name, 'stand-in')
      expect((globalThis as any)[name]).equals('stand-in')
      ;(globalThis as any)[name] = 'changed'
      expect((globalThis as any)[name]).equals('changed')
      restore()
      expect((globalThis as any)[name]).equals('original')
      expect(
        Object.getOwnPropertyDescriptor(globalThis, name)?.writable
      ).equals(false)
    } finally {
      Reflect.deleteProperty(globalThis, name)
    }
  })

  it('removes a global that was not there before', function () {
    const name = 'stubGlobalAbsent'
    const restore = stubGlobal(name, 1)
    expect((globalThis as any)[name]).equals(1)
    restore()
    expect(Object.hasOwn(globalThis, name)).equals(false)
  })
})
