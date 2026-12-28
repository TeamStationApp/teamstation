import Module from 'node:module'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import type { focusAgain as FocusAgain } from './focusAgain.native'

/** Over a stand-in for React Native, which records the commands a field is sent. */
describe('a focused field given the focus again, on a phone', function () {
  const path = require.resolve('react-native')
  const saved = require.cache[path]
  const sent: unknown[] = []
  before(function () {
    const module = new Module(path)
    module.filename = path
    module.loaded = true
    module.exports = {
      codegenNativeCommands: ({
        supportedCommands
      }: {
        supportedCommands: string[]
      }) =>
        Object.fromEntries(
          supportedCommands.map(name => [
            name,
            (field: unknown) => {
              sent.push([name, field])
            }
          ])
        )
    }
    require.cache[path] = module
  })
  after(function () {
    if (saved == null) Reflect.deleteProperty(require.cache, path)
    else require.cache[path] = saved
    Reflect.deleteProperty(
      require.cache,
      require.resolve('./focusAgain.native')
    )
  })

  it('is sent the focus command itself, and nothing else', async function () {
    const { focusAgain } = await import('./focusAgain.native')
    const field: Parameters<typeof FocusAgain>[0] = Object.create(null)
    focusAgain(field)
    expect(sent).deep.equals([['focus', field]])
  })
})
