import { expect } from 'chai'
import { describe, it } from 'mocha'

import { type AnimatedDevice, withoutAnimations } from './androidAnimations'

const REMOVE =
  'setDeviceEmulation {"mediaFeatures":{"prefers-reduced-motion":"reduce"}}'
const RESET = 'resetDeviceEmulation {}'

/** A phone that records each command it is sent, and fails those `refuses` names. */
function phone(
  refuses: Record<string, Error> = {}
): AnimatedDevice & { sent: string[] } {
  const sent: string[] = []
  return {
    sent,
    command: async (name, args) => {
      sent.push(`${name} ${JSON.stringify(args)}`)
      if (refuses[name] != null) throw refuses[name]
    }
  }
}

async function thrownBy(run: Promise<unknown>): Promise<unknown> {
  try {
    await run
  } catch (error) {
    return error
  }
  throw new Error('nothing was thrown')
}

describe("a phone's animations, removed for a while", () => {
  it('removes them before the action and puts them back after it', async () => {
    const m = phone()
    await withoutAnimations(m, async () => {
      m.sent.push('action')
    })
    expect(m.sent).deep.equals([REMOVE, 'action', RESET])
  })

  it('puts them back after an action that fails, with its failure', async () => {
    const m = phone()
    const lost = new Error('lost')
    const run = withoutAnimations(m, async () => {
      throw lost
    })
    expect(await thrownBy(run)).equals(lost)
    expect(m.sent).deep.equals([REMOVE, RESET])
  })

  it('puts them back after a removal that fails, and never runs the action', async () => {
    const late = new Error('timed out')
    const m = phone({ setDeviceEmulation: late })
    const run = withoutAnimations(m, async () => {
      m.sent.push('action')
    })
    expect(await thrownBy(run)).equals(late)
    expect(m.sent).deep.equals([REMOVE, RESET])
  })

  it('fails when they cannot be put back', async () => {
    const stuck = new Error('stuck')
    const m = phone({ resetDeviceEmulation: stuck })
    expect(await thrownBy(withoutAnimations(m, async () => undefined))).equals(
      stuck
    )
  })
})
