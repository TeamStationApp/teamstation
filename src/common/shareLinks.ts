import { asNumber, asObject, asString, type Cleaner } from 'cleaners'

/**
 * The two links that share a game, and what each carries.
 *
 * `/h/<key>` plays one highlight for anybody who has it. `/i/<code>` with a
 * code of six Base58 characters lets whoever is signed in into one game. A
 * longer code there is a group's invite.
 */

const GAME_CODE = /^[1-9A-HJ-NP-Za-km-z]{6}$/

/**
 * Whether `code` has the shape of a single game's invite: six characters of
 * the Base58 alphabet, which leaves out `0`, `O`, `I` and `l`. Capitals and
 * small letters are different characters.
 */
export function isGameCode(code: string): boolean {
  return GAME_CODE.test(code)
}

/** A play's index in its game, as the stored column holds it. */
const asAtBatIndex: Cleaner<number> = raw => {
  const index = asNumber(raw)
  if (!Number.isInteger(index) || index < 0 || index > 0x7fffffff)
    throw new TypeError('Expected the index of a play')
  return index
}

/** The highlight a link is asked for: its video, and its play in the game. */
export const asHighlightLinkBody = asObject({
  videoId: asString,
  atBatIndex: asAtBatIndex
})

const at = (origin: string, path: string): string =>
  origin.replace(/\/$/, '') + path

/** Where a shared highlight plays, on this site's origin. */
export function highlightLinkUrl(origin: string, key: string): string {
  return at(origin, `/h/${key}`)
}

/** Where a game's invite is opened, on this site's origin. */
export function gameInviteUrl(origin: string, code: string): string {
  return at(origin, `/i/${code}`)
}
