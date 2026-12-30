/**
 * The iPhone's appearance for one conversation sweep, set through Mason and
 * put back by `restore`. Light or dark is read from the phone before, during
 * and after. The text size is Mason's answer: it keeps its own record of a
 * physical iPhone's, which no command reads.
 */
import assert from 'node:assert/strict'

import type { NativeVariant } from '../../../../src/test/chat2Ui'
import {
  appearanceCommand,
  emulate,
  noteReading,
  putSchemeBack,
  readScheme,
  restoreFailed,
  setCommand
} from '../../../rigs/app/appearance'

/** The largest text size that is not one of iOS's accessibility sizes. */
const LARGE_TEXT = 'extraExtraExtraLarge'

/** What Mason answers to `setTextSize` and `resetTextSize`. */
interface TextSize {
  size?: string
  previous?: string
  scope?: string
  appId?: string
}

function textSize(answer: any): TextSize {
  return answer?.data ?? answer ?? {}
}

/**
 * Sets an iPhone or a simulator to a variant by its name. A set that fails
 * part way is put back before its error is thrown.
 */
export function iphoneVariant(
  handset: any,
  appId: string
): (name: string) => Promise<NativeVariant> {
  const scheme = async (asked: 'dark' | 'light'): Promise<NativeVariant> => {
    const before = await readScheme(handset)
    noteReading('scheme', 'before', before)
    await undoneOnFailure(
      async () => {
        await emulate(handset, { 'prefers-color-scheme': asked })
        const now = await readScheme(handset)
        noteReading('scheme', 'set', now)
        assert.equal(now, asked, 'the phone took the appearance')
      },
      async () => await putSchemeBack(handset, before)
    )
    return {
      environment: { before, set: asked },
      leftApp: false,
      restore: async () => ({ after: await putSchemeBack(handset, before) })
    }
  }

  const largeText = async (): Promise<NativeVariant> => {
    let set: TextSize | undefined
    const reset = async (): Promise<TextSize> => {
      const back = textSize(
        await appearanceCommand(() => handset.resetTextSize())
      )
      noteReading('text size', 'after', String(back.size))
      // A set that threw may have taken, and never said what was there.
      if (set != null)
        assert.equal(back.size, set.previous, 'the text size is back')
      return back
    }
    await undoneOnFailure(async () => {
      set = textSize(
        await setCommand(() => handset.setTextSize({ size: LARGE_TEXT, appId }))
      )
      noteReading('text size', 'before', String(set.previous))
      noteReading('text size', 'set', String(set.size))
      assert.equal(set.size, LARGE_TEXT, 'Mason set the text size asked')
      assert(
        set.scope === 'simulator' ||
          (set.scope === 'app' && set.appId === appId),
        'Mason set the text size of the app under test'
      )
    }, reset)
    return {
      environment: { ...set },
      // A physical iPhone's app is started again, on Home.
      leftApp: true,
      relaunchKeepsSetting: set?.scope === 'simulator',
      restore: async () => ({ ...(await reset()) })
    }
  }

  return async name => {
    if (name === 'light' || name === 'dark') return await scheme(name)
    if (name === 'large-text') return await largeText()
    throw new Error('No iPhone setting for the variant ' + name)
  }
}

/** Runs `set`; when it fails, `undo` runs and the set's error is thrown. */
async function undoneOnFailure(
  set: () => Promise<void>,
  undo: () => Promise<unknown>
): Promise<void> {
  try {
    await set()
  } catch (error) {
    try {
      await undo()
    } catch (undoing) {
      throw restoreFailed({ error }, undoing)
    }
    throw error
  }
}
