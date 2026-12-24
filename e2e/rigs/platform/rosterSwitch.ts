import { STILL_MS } from '../../core/typeInto'
import { label, type OfflinePhone, pauseMs } from './offlineScreens'

/**
 * What tells one team's side of Set Team Rosters from the other's, and a
 * screen at rest from one that is not there: a tap that is lost, or a side
 * that stays drawn, fails each of them.
 */

/** A player's card on the Roster tab, either side's, and his name. */
export const PLAYER_CARD =
  /^(.+?), (?:no jersey number|jersey .+?), .*edit settings$/
/** A batter's card on the Lineup tab, and his name. */
export const BATTER = /^Reorder (.+)$/

/**
 * Waits for `name`'s node to read the same frame on two reads `stillMs`
 * apart. A read that fails, or is without it, is not one of it at rest; one
 * that never rests fails.
 */
export async function heldStill(
  phone: OfflinePhone,
  name: RegExp,
  timeout = 15000,
  stillMs = STILL_MS
): Promise<void> {
  const end = Date.now() + timeout
  let last: string | undefined
  while (Date.now() < end) {
    const bounds = (await phone.find(name).catch(() => undefined))?.bounds
    const frame = bounds == null ? undefined : JSON.stringify(bounds)
    if (frame != null && frame === last) return
    last = frame
    await pauseMs(stillMs)
  }
  throw new Error(`${String(name)} never held still on screen`)
}

/** The players whose `card` is on screen; none when the read fails. */
async function namesOn(phone: OfflinePhone, card: RegExp): Promise<string[]> {
  return (await phone.nodes().catch(() => [])).flatMap(n => {
    const name = card.exec(label(n))?.[1]
    return name != null && phone.onScreen(n) ? [name] : []
  })
}

/**
 * Taps `side`: whether another team's players come, at least one `card` and
 * none of those there before. Both teams' cards read alike, so only their
 * names tell the sides apart.
 */
export async function tapForOtherTeam(
  phone: OfflinePhone,
  side: RegExp,
  card: RegExp,
  timeout = 10000
): Promise<boolean> {
  let was = await namesOn(phone, card)
  for (const end = Date.now() + timeout; was.length === 0;) {
    if (Date.now() > end) return false
    await pauseMs(100)
    was = await namesOn(phone, card)
  }
  await phone.tap(side)
  for (const end = Date.now() + timeout; Date.now() < end;) {
    const now = await namesOn(phone, card)
    if (now.length > 0 && !now.some(name => was.includes(name))) return true
    await pauseMs(100)
  }
  return false
}
