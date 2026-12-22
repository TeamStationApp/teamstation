import { Animated } from 'react-native'

/**
 * Has React Native's `Animated.timing` take its time. The test page's own
 * jumps to the end at once. The function returned puts the page's own
 * back.
 */
export function takeTime(): () => void {
  const own = Object.getOwnPropertyDescriptor(Animated, 'timing')!
  // As Animated has it, a value's next timing ends the one under way.
  const under = new Map<unknown, () => void>()
  const timing: typeof Animated.timing = (value, config) => {
    const moved = value as Animated.Value & { __getValue: () => number }
    const { toValue, duration = 500, easing = (at: number) => at } = config
    let timer: ReturnType<typeof setInterval> | undefined
    let told: ((result: { finished: boolean }) => void) | null | undefined
    const end = (finished: boolean): void => {
      if (timer == null) return
      clearInterval(timer)
      timer = undefined
      under.delete(value)
      told?.({ finished })
    }
    const stop = (): void => {
      end(false)
    }
    return {
      start: callback => {
        under.get(value)?.()
        under.set(value, stop)
        told = callback
        const from = moved.__getValue()
        const began = Date.now()
        timer = setInterval(() => {
          const at = Math.min((Date.now() - began) / duration, 1)
          moved.setValue(from + (Number(toValue) - from) * easing(at))
          if (at === 1) end(true)
        }, 8)
      },
      stop,
      reset: stop
    }
  }
  Object.defineProperty(Animated, 'timing', { ...own, value: timing })
  return () => {
    for (const stop of [...under.values()]) stop()
    Object.defineProperty(Animated, 'timing', own)
  }
}
