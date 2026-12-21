import { deviceStorage } from '../platform/deviceStorage'

/** This device's choice of which home sections are open. */
export const HOME_LIST_EXPANDED_KEY = 'home.listExpanded'

export interface HomeListExpanded {
  teams: boolean
  /**
   * The Seasons section. Its own name: a 1.x app stored the Divisions
   * section's flag as `seasons`.
   */
  seasonList: boolean
  divisions: boolean
  leagues: boolean
}

/** Every section at its preview. */
export const collapsedHomeLists = (): HomeListExpanded => ({
  teams: false,
  seasonList: false,
  divisions: false,
  leagues: false
})

function flagsOf(raw: string | null): HomeListExpanded {
  if (raw == null) return collapsedHomeLists()
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed == null || typeof parsed !== 'object')
      return collapsedHomeLists()
    const record = parsed as Partial<HomeListExpanded> & { seasons?: unknown }
    return {
      teams: record.teams === true,
      seasonList: record.seasonList === true,
      // A 1.x app stored the Divisions section's flag under its old name.
      divisions: record.divisions === true || record.seasons === true,
      leagues: record.leagues === true
    }
  } catch {
    return collapsedHomeLists()
  }
}

/** The sections this device left open. Missing or unreadable storage is collapsed. */
export async function readHomeListExpanded(): Promise<HomeListExpanded> {
  try {
    return flagsOf(await deviceStorage.getItem(HOME_LIST_EXPANDED_KEY))
  } catch {
    return collapsedHomeLists()
  }
}

/** Remembers which sections are open on this device. */
export async function writeHomeListExpanded(
  flags: HomeListExpanded
): Promise<void> {
  try {
    await deviceStorage.setItem(HOME_LIST_EXPANDED_KEY, JSON.stringify(flags))
  } catch {
    // The lists stay as they are on screen. The next launch starts collapsed.
  }
}

/** Sign-out and account switch forget the choice. Another account starts collapsed. */
export async function clearHomeListExpanded(): Promise<void> {
  try {
    await deviceStorage.removeItem?.(HOME_LIST_EXPANDED_KEY)
  } catch {
    // A storage that will not forget still starts the next account collapsed
    // once the key can be read as empty.
  }
}
