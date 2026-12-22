import type { TeamStationClient } from '../../common/api'
import type {
  FieldRanks,
  RankKind
} from '../../common/autoScheduler/fieldRanks'
import type { SetupDivision } from '../../common/divisionScheduling'
import {
  practiceSettingsSettled,
  savePracticeDraft,
  waitForPracticeSettings
} from './practiceSettingsWrites'

const writes = new WeakMap<TeamStationClient, Promise<void>>()

/**
 * Runs one change's saves after every one asked before it, whether or not the
 * screen that asked is still open.
 */
export async function queueRankWrite(
  client: TeamStationClient,
  write: () => Promise<void>
): Promise<void> {
  const next = fieldRanksSettled(client).then(write)
  writes.set(
    client,
    next.catch(() => undefined)
  )
  await next
}

/**
 * Waits until no field priority is on its way to the server, for what reads
 * the league's setup or builds from it.
 */
export async function fieldRanksSettled(
  client: TeamStationClient
): Promise<void> {
  await writes.get(client)
}

/**
 * Saves one division's numbers, its other settings as they are stored now: read
 * just before, for a save sends them all, and somebody else may have changed
 * them since the screen read its setup.
 */
export async function saveDivisionRanks(
  client: TeamStationClient,
  kind: RankKind,
  division: Pick<SetupDivision, 'id'>,
  fieldRanks: FieldRanks
): Promise<void> {
  if (kind === 'games') {
    const { settings } = await client.scheduleSettings(division.id)
    await client.saveScheduleSettings(division.id, { ...settings, fieldRanks })
    return
  }
  const settled = await practiceSettingsSettled(client, division.id)
  const { selectedFields: _listed, ...settings } =
    settled == null
      ? await client.practiceSettings(division.id)
      : { ...settled, selectedFields: undefined }
  try {
    await savePracticeDraft(
      client,
      division.id,
      { ...settings, fieldRanks },
      []
    )
  } catch (error) {
    // The save's failure is told here: the next practice build is not to
    // stop for it too.
    await waitForPracticeSettings(client, [division.id]).catch(() => undefined)
    throw error
  }
}
