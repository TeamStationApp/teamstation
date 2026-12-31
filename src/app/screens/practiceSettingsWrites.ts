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
  divisionId: string,
  draft: PracticeSettings,
  addedFieldIds?: string[]
): Promise<PracticeSettings> {
  const divisions =
    writes.get(client) ?? new Map<string, Promise<PracticeSettings>>()
  writes.set(client, divisions)
  const previous = divisions.get(divisionId)
  const save = async (): Promise<PracticeSettings> =>
    await client.savePracticeSettings(divisionId, draft, addedFieldIds)
  const current = previous == null ? save() : previous.then(save, save)
  divisions.set(divisionId, current)
  current.then(
    () => {
      if (divisions.get(divisionId) === current) divisions.delete(divisionId)
    },
    () => {
      // Keep the failure until the next reader sees it or a later snapshot saves.
    }
  )
  return await current
}

/**
 * Waits until no save of the division's practice settings is on its way, for a
 * screen that shows what was saved. Answers with the settings the last save
 * stored, or undefined when there was no save to wait for or the last one
 * failed, for the screen to read them itself. A save that failed is left
 * stored, so the next build, or the practices screen as it opens,
 * still learns of it from `waitForPracticeSettings`.
 */
export async function practiceSettingsSettled(
  client: TeamStationClient,
  divisionId: string
): Promise<PracticeSettings | undefined> {
  const divisions = writes.get(client)
  if (divisions == null) return undefined
  let saved: PracticeSettings | undefined
  for (;;) {
    const current = divisions.get(divisionId)
    if (current == null) return saved
    saved = await current.catch(() => undefined)
    // Still the same save: it failed, and stays for its reader. A later
    // save sent meanwhile is waited for too.
    if (divisions.get(divisionId) === current) return undefined
  }
}

/**
 * Waits until no division's practice settings are on their way, for what
 * reads a league's setup, which says who has practice dates. A save that
 * failed holds it up no longer, and stays for its reader.
 */
export async function everyPracticeSettingsSettled(
  client: TeamStationClient
): Promise<void> {
  await Promise.all(
    [...(writes.get(client)?.keys() ?? [])].map(
      async divisionId => await practiceSettingsSettled(client, divisionId)
    )
  )
}

export async function waitForPracticeSettings(
  client: TeamStationClient,
  divisionIds: string[]
): Promise<void> {
  const divisions = writes.get(client)
  if (divisions == null) return
  await Promise.all(
    divisionIds.map(async divisionId => {
      for (;;) {
        const current = divisions.get(divisionId)
        if (current == null) return
        try {
          await current
        } catch (error) {
          if (
            divisions.has(divisionId) &&
            divisions.get(divisionId) !== current
          )
            continue
          divisions.delete(divisionId)
          throw error
        }
      }
    })
  )
}
