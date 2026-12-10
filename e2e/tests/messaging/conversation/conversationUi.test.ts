import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, describe, it } from 'mocha'

import { BlockedError } from '../../../core/result'
import type { HarnessContext } from '../../../core/spec'
import type { Chat2Fixture } from '../../../fixtures/chat2Fixture'
import { conversationUi, NO_ANDROID_IME_FRAME } from './conversationUi'

describe('conversationUi: the Android IME frame Mason does not report', function () {
  const runDir = mkdtempSync(join(tmpdir(), 'conversation-ui-'))
  after(function () {
    rmSync(runDir, { recursive: true, force: true })
  })

  it('blocks the IME read as mason-gap:android-ime-frame', async function () {
    const phone = {
      platformInfo: async () => ({ platform: 'android', physical: true })
    }
    const ctx = {
      runDir,
      stack: { origin: 'https://stack.example.test' },
      attached: (role: string) => {
        expect(role).equals('phone')
        return phone
      }
    } as unknown as HarnessContext
    const { ui } = await conversationUi(
      ctx,
      {} as unknown as Chat2Fixture,
      'android',
      'header-and-composer'
    )
    const observe = (
      ui as unknown as { observeAndroidIme: () => Promise<never> }
    ).observeAndroidIme
    const error = await observe().catch((caught: unknown) => caught)
    expect(error).instanceOf(BlockedError)
    expect((error as Error).message).equals(NO_ANDROID_IME_FRAME)
    expect(NO_ANDROID_IME_FRAME).match(
      /^mason-gap:android-ime-frame: needs the Android input method window’s frame and state/
    )
  })
})
