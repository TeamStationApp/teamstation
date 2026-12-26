/** Measurement only, on helper branches: never merged. */
import type React from 'react'
import { useEffect } from 'react'
import {
  makeMutable,
  measure,
  type SharedValue,
  useAnimatedRef,
  useFrameCallback,
  useScrollOffset
} from 'react-native-reanimated'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

const on = makeMutable(false)
const frames = makeMutable<number[][]>([])
let said: Array<[number, string, ...unknown[]]> = []
let going = false
let seq = 0
let last = 0

/** Something JavaScript did, with its time. */
export function say(what: string, ...rest: unknown[]): void {
  if (!going) return
  said.push([
    Date.now(),
    what,
    ...rest.map(one =>
      typeof one === 'number' ? Math.round(one * 10) / 10 : one
    )
  ])
}

function jsLoop(): void {
  if (!going) return
  const now = Date.now()
  if (last > 0 && now - last > 24) say('js-was-busy', now - last)
  last = now
  requestAnimationFrame(jsLoop)
}

function tell(all: number[][]): void {
  going = false
  const id = ++seq
  const text = JSON.stringify({ frames: all, said })
  let { benchApi } = globalThis as { benchApi?: string }
  if (benchApi == null) return
  if (!benchApi.includes('://'))
    benchApi =
      (globalThis as unknown as { location: { origin: string } }).location
        .origin + benchApi
  const base =
    benchApi.replace('://', '://pages.').replace(/\/api\/v1.*$/, '') + '/send?'
  const PART = 1500
  const parts = Math.ceil(text.length / PART)
  for (let i = 0; i < parts; i++)
    fetch(
      `${base}s=${id}&i=${i}&of=${parts}&d=${encodeURIComponent(text.slice(i * PART, (i + 1) * PART))}`
    ).catch(() => undefined)
}

/** Send was pressed: two seconds of every frame, and all that JavaScript says. */
export function traceSend(ms = 2000): void {
  if (going) {
    say('send-again')
    return
  }
  said = []
  last = 0
  going = true
  say('send')
  requestAnimationFrame(jsLoop)
  scheduleOnUI(() => {
    'worklet'
    frames.value = []
    on.value = true
  })
  setTimeout(() => {
    scheduleOnUI(() => {
      'worklet'
      on.value = false
      scheduleOnRN(tell, [...frames.value])
    })
  }, ms)
}

/** A line for each frame: time, inset, the offset drawn, content, band, freeze. */
export function useSendTrace(
  list: () => unknown,
  inner: () => unknown,
  inset: SharedValue<number> | undefined,
  freeze: SharedValue<boolean> | undefined
): void {
  const scroll = useAnimatedRef<any>()
  const content = useAnimatedRef<any>()
  const offset = useScrollOffset(scroll)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const attach = (): void => {
      const [a, b] = [list(), inner()]
      if (a == null || b == null) {
        timer = setTimeout(attach, 200)
        return
      }
      scroll(a as any)
      content(b as any)
    }
    attach()
    return () => {
      clearTimeout(timer)
    }
  }, [])
  useFrameCallback(() => {
    'worklet'
    if (!on.value) return
    const box = measure(content)
    const line = [
      Date.now(),
      Math.round((inset?.value ?? -1) * 10) / 10,
      Math.round(offset.value * 10) / 10,
      Math.round((box?.height ?? -1) * 10) / 10,
      Math.round((box?.pageY ?? -1) * 10) / 10,
      freeze?.value === true ? 1 : 0
    ]
    frames.modify(all => {
      'worklet'
      all.push(line)
      return all
    }, false)
  })
}

export type Unused = React.ReactElement
