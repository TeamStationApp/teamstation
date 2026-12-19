import { expect } from 'chai'
import { describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

import {
  type UmpireLeaveGuard,
  useUmpireLeaveGuard
} from './useUmpireLeaveGuard'

describe('the umpire schedule’s leave guard', function () {
  async function mounted(): Promise<{
    guard: UmpireLeaveGuard
    done: () => Promise<void>
  }> {
    let guard: UmpireLeaveGuard | undefined
    function Harness(): null {
      guard = useUmpireLeaveGuard()
      return null
    }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => {
      root.render(<Harness />)
    })
    return {
      guard: guard!,
      done: async () => {
        await act(async () => {
          root.unmount()
        })
        host.remove()
      }
    }
  }

  it('lets a move go with no check held, and holds one until the check accepts', async function () {
    const { guard, done } = await mounted()
    try {
      const moves: string[] = []
      expect(guard.guard(() => moves.push('free'))).equals(false)
      let decide: ((accepted: boolean) => void) | undefined
      const release = guard.register(
        async () => await new Promise<boolean>(resolve => (decide = resolve))
      )
      expect(guard.guard(() => moves.push('held'))).equals(true)
      expect(guard.pending()).equals(true)
      decide!(true)
      await act(async () => undefined)
      expect(moves).deep.equals(['held'])
      expect(guard.pending()).equals(false)
      release()
      expect(guard.current()).equals(undefined)
    } finally {
      await done()
    }
  })

  it('says while a question is with the reader, and not while a check saves', async function () {
    const { guard, done } = await mounted()
    try {
      let decide: ((accepted: boolean) => void) | undefined
      const check = async (): Promise<boolean> =>
        await new Promise<boolean>(resolve => (decide = resolve))
      for (const [register, asks] of [
        [guard.registerQuestion, true],
        [guard.register, false]
      ] as const) {
        const release = register(check)
        expect(guard.current()).equals(check)
        expect(guard.asking()).equals(false)
        guard.guard(() => undefined)
        expect(guard.asking()).equals(asks)
        decide!(false)
        await act(async () => undefined)
        expect(guard.asking()).equals(false)
        release()
      }
    } finally {
      await done()
    }
  })

  it('refuses a second move while the check decides, and tells its caller', async function () {
    const { guard, done } = await mounted()
    try {
      const moves: string[] = []
      const refused: string[] = []
      let decide: ((accepted: boolean) => void) | undefined
      guard.register(
        async () => await new Promise<boolean>(resolve => (decide = resolve))
      )
      guard.guard(
        () => moves.push('chevron'),
        () => refused.push('chevron')
      )
      // Android's Back, delivered as a history step while the save decides.
      expect(
        guard.guard(
          () => moves.push('hardware'),
          () => refused.push('hardware')
        )
      ).equals(true)
      expect(refused).deep.equals(['hardware'])
      decide!(true)
      await act(async () => undefined)
      expect(moves).deep.equals(['chevron'])
      expect(refused).deep.equals(['hardware'])
    } finally {
      await done()
    }
  })

  it('refuses the move when the check declines, fails, or is let go meanwhile', async function () {
    const { guard, done } = await mounted()
    try {
      const refused: string[] = []
      guard.register(async () => false)
      guard.guard(
        () => undefined,
        () => refused.push('declined')
      )
      await act(async () => undefined)
      guard.register(async () => {
        throw new Error('Save refused')
      })
      guard.guard(
        () => undefined,
        () => refused.push('failed')
      )
      await act(async () => undefined)
      let decide: ((accepted: boolean) => void) | undefined
      const release = guard.register(
        async () => await new Promise<boolean>(resolve => (decide = resolve))
      )
      guard.guard(
        () => undefined,
        () => refused.push('let go')
      )
      release()
      decide!(true)
      await act(async () => undefined)
      expect(refused).deep.equals(['declined', 'failed', 'let go'])
    } finally {
      await done()
    }
  })

  it('lets a move go at once while the check says it holds nothing, and holds it while it does', async function () {
    const { guard, done } = await mounted()
    try {
      const moves: string[] = []
      let saving = false
      let asked = 0
      let decide: ((accepted: boolean) => void) | undefined
      guard.register(
        async () => {
          asked++
          return await new Promise<boolean>(resolve => (decide = resolve))
        },
        () => saving
      )
      expect(guard.holds()).equals(false)
      expect(guard.guard(() => moves.push('idle'))).equals(false)
      expect(asked).equals(0)
      saving = true
      expect(guard.holds()).equals(true)
      expect(guard.guard(() => moves.push('saving'))).equals(true)
      expect(guard.pending()).equals(true)
      saving = false
      // Still deciding: a second move is refused, not let through.
      expect(guard.guard(() => moves.push('again'))).equals(true)
      decide!(true)
      await act(async () => undefined)
      expect(moves).deep.equals(['saving'])
      expect(asked).equals(1)
      // The browser's Back while a move waits is refused, and a move while
      // the browser's Back waits.
      saving = true
      expect(guard.guard(() => moves.push('chevron'))).equals(true)
      expect(await guard.check()).equals(false)
      decide!(true)
      await act(async () => undefined)
      let back: boolean | undefined
      guard.check().then(
        accepted => (back = accepted),
        () => undefined
      )
      expect(guard.guard(() => moves.push('tab'))).equals(true)
      decide!(true)
      await act(async () => undefined)
      expect(back).equals(true)
      expect(moves).deep.equals(['saving', 'chevron'])
    } finally {
      await done()
    }
  })
})
