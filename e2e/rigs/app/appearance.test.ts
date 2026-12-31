import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError } from '../../core/result'
import {
  APP_BACK,
  emulate,
  noteReading,
  onceMoreOnTimeout,
  putBack,
  readScheme,
  withRestore
} from './appearance'
import { phoneAppearance, withReadings } from './appearanceFake'

const caught = async (run: Promise<unknown>): Promise<any> =>
  await run.then(
    () => undefined,
    (error: unknown) => error
  )

describe("a phone's appearance", function () {
  it('reads a dark phone and a light one', async function () {
    expect(await readScheme(phoneAppearance({ scheme: 'dark' }))).equals('dark')
    expect(await readScheme(phoneAppearance({}))).equals('light')
  })

  it('throws for a phone that says neither, and never takes it for light', async function () {
    const away = async (): Promise<void> => {
      throw new Error('device is locked')
    }
    const error = await caught(
      readScheme({ assertDarkMode: away, assertLightMode: away })
    )
    expect(error).not.instanceOf(BlockedError)
    expect(error.message).equals('device is locked')
  })

  it('blocks when Mason cannot read, set or put back', async function () {
    const phone = phoneAppearance({ unsupported: true })
    for (const run of [
      readScheme(phone),
      emulate(phone, { 'prefers-color-scheme': 'dark' }),
      putBack(phone)
    ]) {
      const error = await caught(run)
      expect(error).instanceOf(BlockedError)
      expect(error.message).match(/^mason-gap:device-appearance: /)
    }
  })

  it('sends exactly the features asked, and passes any other error on', async function () {
    const phone = phoneAppearance({})
    await emulate(phone, { 'prefers-color-scheme': 'dark' })
    await putBack(phone)
    expect(phone.calls).deep.equals([
      'setDeviceEmulation {"prefers-color-scheme":"dark"}',
      'resetDeviceEmulation'
    ])
    const failure = new Error('Operation not supported on socket')
    const error = await caught(
      emulate(
        {
          setDeviceEmulation: async () => await Promise.reject(failure)
        },
        {}
      )
    )
    expect(error).equals(failure)
  })

  it('sends a command once more when the appearance read timed out, and says so', async function () {
    const phone = phoneAppearance({ timeouts: 1 })
    const reasons: string[] = []
    const lines = await withReadings(async () => {
      const again = onceMoreOnTimeout(phone, reason => reasons.push(reason))
      await emulate(again, { 'prefers-color-scheme': 'dark' })
      expect(await readScheme(again)).equals('dark')
    })
    expect(phone.calls).deep.equals([
      'setDeviceEmulation {"prefers-color-scheme":"dark"}',
      'setDeviceEmulation {"prefers-color-scheme":"dark"}',
      'assertDarkMode'
    ])
    const reason =
      "Mason timed out reading the phone's appearance; setDeviceEmulation was sent once more"
    expect(reasons).deep.equals([reason])
    expect(lines).deep.equals([`phone appearance: ${reason}`])
  })

  it('fails on a second timeout, and never takes one for light', async function () {
    const phone = phoneAppearance({ timeouts: 2 })
    const reasons: string[] = []
    await withReadings(async () => {
      const error = await caught(
        readScheme(onceMoreOnTimeout(phone, reason => reasons.push(reason)))
      )
      expect(error.message).match(/timed out after 20s$/)
    })
    expect(phone.calls).deep.equals(['assertDarkMode', 'assertDarkMode'])
    expect(reasons).length(1)
  })

  it('sends nothing twice on another error, nor another command', async function () {
    const timeout = new Error(
      'devicectl device info appearance --device 00000000-0000000000000001 timed out after 20s'
    )
    let sent = 0
    const reasons: string[] = []
    const refuse = (error: Error) => async () => {
      sent++
      throw error
    }
    const phone = onceMoreOnTimeout(
      {
        name: 'phone',
        setDeviceEmulation: refuse(new Error('swipe timed out after 20s')),
        setTextSize: refuse(timeout)
      },
      reason => reasons.push(reason)
    )
    expect(phone.name).equals('phone')
    expect((await caught(phone.setDeviceEmulation())).message).equals(
      'swipe timed out after 20s'
    )
    expect(await caught(phone.setTextSize())).equals(timeout)
    expect(sent).equals(2)
    expect(reasons).deep.equals([])
  })

  it('prints a reading in one line', async function () {
    const lines = await withReadings(async () => {
      noteReading('text size', 'before', 'large')
    })
    expect(lines).deep.equals(['phone appearance: text size before: large'])
  })

  /** Runs a failing or passing `work` and a failing `restore`; answers the error and the lines printed. */
  async function bothRun(
    work: { error: unknown } | undefined,
    restore: unknown,
    words?: Parameters<typeof withRestore>[2]
  ): Promise<{ error: any; lines: string[] }> {
    let error: unknown
    const lines = await withReadings(async () => {
      error = await caught(
        withRestore(
          async () => {
            if (work != null) throw work.error
          },
          async () => {
            throw restore
          },
          words
        )
      )
    })
    return { error, lines }
  }

  it('restores however the work went, and keeps both errors', async function () {
    const work = new Error('work')
    const restore = new Error('restore')
    const ok = async (): Promise<void> => {}
    expect(await caught(withRestore(ok, ok))).equals(undefined)
    expect(
      await caught(
        withRestore(async () => {
          throw work
        }, ok)
      )
    ).equals(work)
    expect(work.cause).equals(undefined)
    expect(await bothRun(undefined, restore)).deep.equals({
      error: restore,
      lines: []
    })
    const { error, lines } = await bothRun({ error: work }, restore)
    expect(error).equals(work)
    expect(work.cause).equals(restore)
    expect(lines).deep.equals(['the phone was not put back: Error: restore'])
  })

  it('keeps a failed restore on an error that has a cause already', async function () {
    const restore = new Error('restore')
    // The run's own cause stays its cause, the restore's failure after it.
    const refused = new Error('refused')
    const chained = new Error('work', { cause: refused })
    expect((await bothRun({ error: chained }, restore)).error).equals(chained)
    expect(chained.cause).equals(refused)
    expect(refused.cause).equals(restore)
    // Failing the same way twice adds nothing.
    await bothRun({ error: chained }, restore)
    expect(refused.cause).equals(restore)
    expect(restore.cause).equals(undefined)
    // A cause that can hold none of its own is kept beside the restore's.
    const worded = new Error('work', { cause: 'mine' })
    await bothRun({ error: worded }, restore)
    expect((worded.cause as AggregateError).errors).deep.equals([
      'mine',
      restore
    ])
    // Causes that lead back to the first error end the search.
    const looped = new Error('work')
    looped.cause = new Error('round', { cause: looped })
    expect((await bothRun({ error: looped }, restore)).error).equals(looped)
    // A thrown word holds no cause: the output alone keeps the restore's.
    expect(await bothRun({ error: 'a word' }, restore)).deep.equals({
      error: 'a word',
      lines: ['the phone was not put back: Error: restore']
    })
  })

  it('fails a Blocked run that left the phone changed', async function () {
    const restore = new Error('still dark')
    const chat = Object.assign(new Error('no such member'), {
      name: 'Chat2Blocked'
    })
    for (const blocked of [new BlockedError('no such page'), chat]) {
      const { error } = await bothRun({ error: blocked }, restore)
      expect(error).not.instanceOf(BlockedError)
      expect(error.message).includes('the phone was not put back')
      expect(error.message).includes(blocked.message)
      expect(error.cause).equals(blocked)
      expect(blocked.cause).equals(restore)
    }
    // A reset Mason refuses after the phone was changed is no Blocked either.
    const refusal = new BlockedError('mason-gap:device-appearance')
    const alone = (await bothRun(undefined, refusal)).error
    expect(alone).not.instanceOf(BlockedError)
    expect(alone.cause).equals(refusal)
    // Refused for something else after a set, the reset refused too: changed.
    const other = new BlockedError('no such page')
    const both = (await bothRun({ error: other }, refusal)).error
    expect(both).not.instanceOf(BlockedError)
    expect(both.cause).equals(other)
  })

  it('leaves a run Blocked when Mason refused the set and the reset', async function () {
    const phone = phoneAppearance({ unsupported: true })
    const set = await caught(emulate(phone, { 'prefers-color-scheme': 'dark' }))
    expect(set).instanceOf(BlockedError)
    const reset = await caught(putBack(phone))
    expect((await bothRun({ error: set }, reset)).error).equals(set)
    // One Mason set the phone back from by another fault is not known to be.
    expect(
      (await bothRun({ error: set }, new Error('gone'))).error
    ).not.instanceOf(BlockedError)
  })

  it('keeps a run as it ended when only its app did not come back', async function () {
    const blocked = new BlockedError('no such page')
    const { error, lines } = await bothRun(
      { error: blocked },
      new Error('crashed'),
      APP_BACK
    )
    expect(error).equals(blocked)
    expect(lines).deep.equals(['the app was not brought back: Error: crashed'])
    const refusal = new BlockedError('no launch')
    expect((await bothRun(undefined, refusal, APP_BACK)).error).equals(refusal)
  })

  it('names what was not put back in the words it is given', async function () {
    const { lines } = await bothRun({ error: new Error('work') }, 'secret', {
      failed: 'the page was not put back',
      text: () => 'redacted'
    })
    expect(lines).deep.equals(['the page was not put back: redacted'])
  })
})
