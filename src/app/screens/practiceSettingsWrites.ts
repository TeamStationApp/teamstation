import type { TeamStationClient } from '../../common/api'
import type { PracticeSettings } from '../../common/practiceSettings'

const writes = new WeakMap<
  TeamStationClient,
  Map<string, Promise<PracticeSettings>>
>()

/** Serialize complete settings snapshots across editor and navigation lifetimes. */
export async function savePracticeDraft(
  client: TeamStationClient,
  seasonId: string,
  draft: PracticeSettings
): Promise<PracticeSettings> {
  const seasons =
    writes.get(client) ?? new Map<string, Promise<PracticeSettings>>()
  writes.set(client, seasons)
  const previous = seasons.get(seasonId)
  const save = async (): Promise<PracticeSettings> =>
    await client.savePracticeSettings(seasonId, draft)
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
