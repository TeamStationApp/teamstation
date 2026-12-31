import { expect } from 'chai'
import { AccessibilityInfo, Platform } from 'react-native'

import { watchReducedTransparency } from './reducedTransparency'
import { watchReducedTransparency as watchNative } from './reducedTransparency.native'

describe('the one answer for reduced transparency', () => {
  /** Every way the app could ask the system, each reporting the setting on. */
  const reads = [
    [window, 'matchMedia'],
    [AccessibilityInfo, 'isReduceTransparencyEnabled'],
    [AccessibilityInfo, 'isHighTextContrastEnabled'],
    [AccessibilityInfo, 'addEventListener']
  ] as const
  const originals = [...reads, [Platform, 'OS'] as const].map(
    ([target, key]) => ({
      target,
      key,
      descriptor: Object.getOwnPropertyDescriptor(target, key)
    })
  )
  let asked: string[] = []

  beforeEach(() => {
    asked = []
    const answers: Record<(typeof reads)[number][1], unknown> = {
      matchMedia: { matches: true, addEventListener: () => {} },
      isReduceTransparencyEnabled: Promise.resolve(true),
      isHighTextContrastEnabled: Promise.resolve(true),
      addEventListener: { remove: () => {} }
    }
    for (const [target, key] of reads)
      Object.defineProperty(target, key, {
        configurable: true,
        writable: true,
        value: () => {
          asked.push(key)
          return answers[key]
        }
      })
  })
  afterEach(() => {
    for (const { target, key, descriptor } of originals) {
      if (descriptor == null) Reflect.deleteProperty(target, key)
      else Object.defineProperty(target, key, descriptor)
    }
  })

  for (const [where, os, watch] of [
    ['the web', 'web', watchReducedTransparency],
    ['an iPhone', 'ios', watchNative],
    ['an Android phone', 'android', watchNative]
  ] as const)
    it(`is off at once on ${where}, and nothing asks the system`, async () => {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: os })
      const answers: boolean[] = []
      const stop = watch(value => answers.push(value))
      expect(answers).deep.equals([false])
      await new Promise<void>(resolve => setImmediate(resolve))
      stop()
      expect(answers).deep.equals([false])
      expect(asked).deep.equals([])
    })
})
