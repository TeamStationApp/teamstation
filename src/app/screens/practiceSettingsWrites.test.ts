import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { TeamStationClient } from '../../common/api'
import type { PracticeSettings } from '../../common/practiceSettings'
import {
  everyPracticeSettingsSettled,
  practiceSettingsSettled,
  savePracticeDraft,
  waitForPracticeSettings
} from './practiceSettingsWrites'

const DRAFT: PracticeSettings = {
  fieldIds: [],
  blocks: [],
  blackouts: [],
  timedBlackouts: [],
  teamPreferences: {}
}

/** A client whose practice saves wait until the test answers each one. */
function heldClient(): {
  client: TeamStationClient
  answer: (index: number, failure?: Error) => void
} {
  const held: Array<{
    resolve: (settings: PracticeSettings) => void
    reject: (failure: Error) => void
    draft: PracticeSettings
  }> = []
  const client = {
    savePracticeSettings: async (
      _divisionId: string,
      draft: PracticeSettings
    ) =>
      await new Promise<PracticeSettings>((resolve, reject) => {
        held.push({ resolve, reject, draft })
      })
  } as unknown as TeamStationClient
  return {
    client,
    answer: (index, failure) => {
      const save = held[index]
      if (failure == null) save.resolve(save.draft)
      else save.reject(failure)
    }
  }
}

/** Lets every answer already given run its handlers. */
const flush = async (): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, 0))
}

/** Whether the promise has settled, either way, once answers have run. */
const settledYet = async (promise: Promise<unknown>): Promise<boolean> => {
  let done = false
  promise.then(
    () => (done = true),
    () => (done = true)
  )
  await flush()
  return done
}

describe('practiceSettingsSettled', () => {
  it('answers at once, with nothing, when no save is on its way, for a client that never saved or a division it did not', async () => {
    const { client, answer } = heldClient()
    expect(await practiceSettingsSettled(client, 'sea_a')).equals(undefined)
    savePracticeDraft(client, 'sea_b', DRAFT).catch(() => undefined)
    const settled = practiceSettingsSettled(client, 'sea_a')
    expect(await settledYet(settled)).equals(true)
    expect(await settled).equals(undefined)
    answer(0)
    await flush()
  })

  it('waits for the division’s save, and for one sent while it waits, and answers with what the last one stored', async () => {
    const { client, answer } = heldClient()
    savePracticeDraft(client, 'sea_a', DRAFT).catch(() => undefined)
    const settled = practiceSettingsSettled(client, 'sea_a')
    expect(await settledYet(settled)).equals(false)
    savePracticeDraft(client, 'sea_a', { ...DRAFT, fieldIds: ['fld'] }).catch(
      () => undefined
    )
    answer(0)
    expect(await settledYet(settled)).equals(false)
    answer(1)
    expect(await settledYet(settled)).equals(true)
    expect((await settled)?.fieldIds).deep.equals(['fld'])
    // Nothing is left for the build's reader.
    await waitForPracticeSettings(client, ['sea_a'])
  })

  it('answers with nothing when the last save fails, after one that stored', async () => {
    const { client, answer } = heldClient()
    savePracticeDraft(client, 'sea_a', DRAFT).catch(() => undefined)
    const settled = practiceSettingsSettled(client, 'sea_a')
    savePracticeDraft(client, 'sea_a', { ...DRAFT, fieldIds: ['fld'] }).catch(
      () => undefined
    )
    answer(0)
    await flush()
    answer(1, new Error('Practice settings could not be saved'))
    expect(await settled).equals(undefined)
    await waitForPracticeSettings(client, ['sea_a']).catch(() => undefined)
  })

  it('answers over a failed save and leaves the failure for the next reader', async () => {
    const { client, answer } = heldClient()
    const saving = savePracticeDraft(client, 'sea_a', DRAFT)
    saving.catch(() => undefined)
    const settled = practiceSettingsSettled(client, 'sea_a')
    answer(0, new Error('Practice settings could not be saved'))
    expect(await settled).equals(undefined)
    // Asked again, it still answers, and the failure is still stored.
    await practiceSettingsSettled(client, 'sea_a')
    let thrown: unknown
    await waitForPracticeSettings(client, ['sea_a']).catch(
      (failure: unknown) => {
        thrown = failure
      }
    )
    expect((thrown as Error).message).equals(
      'Practice settings could not be saved'
    )
    // That reader took it.
    await waitForPracticeSettings(client, ['sea_a'])
  })
})

describe('everyPracticeSettingsSettled', () => {
  it('waits for the save of every division, one that failed holding it up no longer', async () => {
    const { client, answer } = heldClient()
    await everyPracticeSettingsSettled(client)
    savePracticeDraft(client, 'sea_a', DRAFT).catch(() => undefined)
    savePracticeDraft(client, 'sea_b', DRAFT).catch(() => undefined)
    const settled = everyPracticeSettingsSettled(client)
    answer(0)
    expect(await settledYet(settled)).equals(false)
    answer(1, new Error('Practice settings could not be saved'))
    expect(await settledYet(settled)).equals(true)
    // The failure is still there for the build.
    await everyPracticeSettingsSettled(client)
    let thrown: unknown
    await waitForPracticeSettings(client, ['sea_a', 'sea_b']).catch(
      (failure: unknown) => {
        thrown = failure
      }
    )
    expect(thrown).instanceOf(Error)
  })
})
