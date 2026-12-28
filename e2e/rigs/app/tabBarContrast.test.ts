import { expect } from 'chai'
import { describe, it } from 'mocha'

import { REDUCED_TRANSPARENCY_GAP } from '../../core/masonGap'
import { BlockedError } from '../../core/result'
import { fakeWeb, meshSession } from '../umpires/web.test'
import { verifyWebTransparency } from './tabBarContrast'

describe('the web tab bar’s transparency check', function () {
  it('is Blocked on a Mason browser by the reduced transparency gap, before any read', async function () {
    const session = meshSession(fakeWeb(''))
    const error = await verifyWebTransparency(session).catch(
      (caught: unknown) => caught
    )
    expect(error).instanceOf(BlockedError)
    expect((error as Error).message).equals(REDUCED_TRANSPARENCY_GAP)
    expect(session.calls).deep.equals([])
  })

  it('reads the bar with transparency reduced, then not, and clears the emulation', async function () {
    const sent: unknown[] = []
    const waited: unknown[] = []
    const page = {
      createCDPSession: async () => ({
        send: async (_method: string, params: { features: unknown[] }) => {
          sent.push(params.features)
        },
        detach: async () => undefined
      }),
      waitForSelector: async () => ({ dispose: async () => undefined }),
      waitForFunction: async (
        _read: unknown,
        _options: unknown,
        _root: unknown,
        reduced: boolean
      ) => {
        waited.push(reduced)
      }
    }
    await verifyWebTransparency({ page } as any)
    const name = 'prefers-reduced-transparency'
    expect(sent).deep.equals([
      [{ name, value: 'reduce' }],
      [{ name, value: 'no-preference' }],
      []
    ])
    expect(waited).deep.equals([true, false])
  })
})
