import React, { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { Platform, View } from 'react-native'

import { Expanding } from './Expanding'
import { ENTER_MS, REDUCED_MS, STALL_MS, useStateMotion } from './stateMotion'

/** The longest a browser takes to report the layout of a row it has drawn. */
const LAYOUT_CAP_MS = 150

/** How long after a row has joined its list it has surely grown in. */
export function useGrownMs(): number {
  const { reducedMotion } = useStateMotion()
  return (reducedMotion ? REDUCED_MS : ENTER_MS) + STALL_MS
}

/**
 * A row of a long list that comes and goes in place, as in a
 * `MotionListCard`, and is drawn plain while it rests: an `Expanding` a row
 * makes each letter typed over the list wait for all of theirs, and on a
 * phone each stays in Reanimated's registry, which every later commit of the
 * screen copies.
 *
 * It is put in an `Expanding` once it is taken away, first an open one, which
 * shuts when that has been laid out and knows what it collapses: a phone's
 * measures itself two frames on, and a browser's learns its height from its
 * layout event, which `onLayout`, on what it holds, hears just before it. A
 * row that joins the list (`appear`) grows in one from the start, and with
 * `settles` is drawn plain again once it has: that draws what it holds anew,
 * so it is for rows that hold no state and take no press. The one row that a
 * change takes away next may be `poised`: kept in its `Expanding`, it shuts
 * at once, together with what else the change moves.
 *
 * A row that comes back as another goes, in one column, moves what lies below
 * both: with `gentle` the one opens as slowly at first as the other closes,
 * and with `closesAsItOpens` the other closes in the time the one opens in.
 */
export function EasingRow({
  open,
  appear,
  settles = false,
  poised = false,
  gentle = false,
  closesAsItOpens = false,
  height,
  children
}: {
  open: boolean
  appear: boolean
  settles?: boolean
  poised?: boolean
  /** Whether it opens on an ease in and out too, as it always closes. */
  gentle?: boolean
  /** Whether it closes in the time a row takes to open, not the shorter exit. */
  closesAsItOpens?: boolean
  /**
   * Its height at rest, where the list knows it: taken away, it shuts in the
   * same frame as what else the change moves, and waits for no layout.
   */
  height?: number
  children: React.ReactNode
}): React.ReactElement {
  const grownMs = useGrownMs()
  const [step, setStep] = useState<
    'plain' | 'growing' | 'open' | 'laidOut' | 'ready'
  >(appear ? 'growing' : poised ? 'ready' : 'plain')
  const onLayout = useCallback((): void => {
    setStep(now => (now === 'open' ? 'laidOut' : now))
  }, [])
  // Before the next frame is drawn: an open `Expanding` first, then one that
  // shuts.
  useLayoutEffect(() => {
    if (open || height === undefined) return
    if (step === 'plain') setStep('open')
    else if (step === 'open' || step === 'laidOut') setStep('ready')
  }, [step, open, height])
  useEffect(() => {
    if (step === 'plain') {
      if (!open || poised) setStep('open')
      return
    }
    if (step === 'growing' || step === 'ready') {
      if (!settles || !open || poised) return
      const grown = setTimeout(() => {
        setStep('plain')
      }, grownMs)
      return () => {
        clearTimeout(grown)
      }
    }
    if (step === 'open' && Platform.OS === 'web') {
      const cap = setTimeout(onLayout, LAYOUT_CAP_MS)
      return () => {
        clearTimeout(cap)
      }
    }
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        setStep('ready')
      })
    })
    return () => {
      cancelAnimationFrame(frame)
    }
  }, [step, open, settles, poised, grownMs, onLayout])
  if (step === 'plain') return <>{children}</>
  const shuts = step === 'growing' || step === 'ready'
  return (
    <Expanding
      open={open || !shuts}
      appear={step === 'growing'}
      gentle={gentle}
      gentleClose
      closesAsItOpens={closesAsItOpens}
      // One growing in learns its own, as any other does.
      height={step === 'growing' ? undefined : height}
    >
      <View onLayout={shuts ? undefined : onLayout}>{children}</View>
    </Expanding>
  )
}
