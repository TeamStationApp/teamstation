import type { TeamStationClient } from '../../common/api'
import type { PracticeSettings } from '../../common/practiceSettings'

const writes = new WeakMap<
  TeamStationClient,
  Map<string, Promise<PracticeSettings>>
>()

/**
 * Serialize complete settings snapshots across editor and navigation
 * lifetimes. `addedFieldIds`, the fields the screen added since its last
 * answer, go with the snapshot, for the server to tell them from a field
 * another admin turned off since the screen read.
 */
export async function savePracticeDraft(
  client: TeamStationClient,
  seasonId: string,
  draft: PracticeSettings,
  addedFieldIds?: string[]
): Promise<PracticeSettings> {
  const seasons =
    writes.get(client) ?? new Map<string, Promise<PracticeSettings>>()
  writes.set(client, seasons)
  const previous = seasons.get(seasonId)
  const save = async (): Promise<PracticeSettings> =>
    await client.savePracticeSettings(seasonId, draft, addedFieldIds)
  const current = previous == null ? save() : previous.then(save, save)
  seasons.set(seasonId, current)
  current.then(
    () => {
      if (seasons.get(seasonId) === current) seasons.delete(seasonId)
    },
    () => {
      // Keep the failure until the next reader sees it or a later snapshot saves.
    }
  )
  return await current
}

/**
 * Waits until no save of the season's practice settings is on its way, for a
 * screen that shows what was saved. Answers with the settings the last save
 * stored, or undefined when there was no save to wait for or the last one
 * failed, for the screen to read them itself. A save that failed is left
 * stored, so the next practice build, or the practices screen as it opens,
 * still learns of it from `waitForPracticeSettings`.
 */
export async function practiceSettingsSettled(
  client: TeamStationClient,
  seasonId: string
): Promise<PracticeSettings | undefined> {
  const seasons = writes.get(client)
  if (seasons == null) return undefined
  let saved: PracticeSettings | undefined
  for (;;) {
    const current = seasons.get(seasonId)
    if (current == null) return saved
    saved = await current.catch(() => undefined)
    // Still the same save: it failed, and stays for its reader. A later
    // save sent meanwhile is waited for too.
    if (seasons.get(seasonId) === current) return undefined
  }
}

export async function waitForPracticeSettings(
  client: TeamStationClient,
  seasonIds: string[]
): Promise<void> {
  const seasons = writes.get(client)
  if (seasons == null) return
  await Promise.all(
    seasonIds.map(async seasonId => {
      for (;;) {
        const current = seasons.get(seasonId)
        if (current == null) return
        try {
          await current
        } catch (error) {
          if (seasons.has(seasonId) && seasons.get(seasonId) !== current)
            continue
          seasons.delete(seasonId)
          throw error
        }
      }
    })
  )
}
