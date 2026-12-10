import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError } from '../../../core/result'
import type { HarnessContext } from '../../../core/spec'
import { DOCUMENT_MISSING, runNativeMode } from './nativeChatRun'

describe('nativeChatRun: the over-limit document no phone holds', function () {
  it('blocks picker-document-large as mason-gap:files-document-large before touching the phone', async function () {
    expect(DOCUMENT_MISSING).match(
      /^mason-gap:files-document-large: needs a document over the 100 MB attachment limit/
    )
    for (const surface of ['ios-app', 'android-app']) {
      const ctx = {
        surface,
        stack: { control: null },
        app: () => {
          throw new Error('no app is asked for before the block')
        },
        attached: () => {
          throw new Error('no device is attached before the block')
        }
      } as unknown as HarnessContext
      const error = await runNativeMode(ctx, 'picker-document-large').catch(
        (caught: unknown) => caught
      )
      expect(error, surface).instanceOf(BlockedError)
      expect((error as Error).message).equals(DOCUMENT_MISSING)
    }
  })
})
