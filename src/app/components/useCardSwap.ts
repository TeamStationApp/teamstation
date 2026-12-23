import { useRef } from 'react'

import { useMotionPreference } from './useMotionPreference'

/**
 * The `CrossFade` id of a card in the middle of the screen, whose size
 * follows what it `holds`. With motion on it stays the one card, whose parts
 * move. With Reduce Motion on a card that grew would jump, as it does so from
 * its middle: each change of what it holds draws a new one, so the card as it
 * was fades out where it stood and the new one fades in at its own size.
 */
export function useCardSwap(holds: string): string {
  const reduced = useMotionPreference(true)
  const card = useRef({ holds, swaps: 0 })
  if (card.current.holds !== holds)
    card.current = { holds, swaps: card.current.swaps + (reduced ? 1 : 0) }
  return String(card.current.swaps)
}
