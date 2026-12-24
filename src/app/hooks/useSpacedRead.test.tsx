import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { type SpacedRead, useSpacedRead } from './useSpacedRead'

const EVERY_MS = 200

let root: Root | undefined

function Reader(props: {
  read: SpacedRead
  onAsk: (ask: () => void) => void
}): null {
  props.onAsk(useSpacedRead(props.read, EVERY_MS))
  return null
}

/** Mounts the hook over `read`, and answers its `ask`. */
async function mount(read: SpacedRead): Promise<() => void> {
  let ask: (() => void) | undefined
  root = createRoot(document.createElement('div'))
  await act(async () => {
    root!.render(
      <Reader
        read={read}
        onAsk={given => {
          ask = given
        }}
      />
    )
  })
  return ask!
}

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

async function until(what: string, check: () => boolean): Promise<void> {
  const deadline = Date.now() + 10000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await sleep(5)
  }
}

/** Reads that answer when let go, and what each was told. */
function heldReads(): {
  read: SpacedRead
  sent: Array<{ at: number; first: boolean; answer: () => void }>
  shown: number[]
} {
  const sent: Array<{ at: number; first: boolean; answer: () => void }> = []
  const shown: number[] = []
  return {
    sent,
    shown,
    read: async (first, lands) => {
      const number = sent.length + 1
      await new Promise<void>(resolve => {
        sent.push({ at: Date.now(), first, answer: resolve })
      })
      if (lands()) shown.push(number)
    }
  }
}

describe('reads at most once a period', () => {
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
  })

  it('sends the first ask’s read at once, as the first, and joins those inside a period into one read at its end', async () => {
    const { read, sent } = heldReads()
    const ask = await mount(read)
    expect(sent, 'nothing is read unasked').deep.equals([])
    ask()
    await until('the first read', () => sent.length === 1)
    ask()
    await sleep(EVERY_MS / 4)
    ask()
    ask()
    await until('the second read', () => sent.length === 2)
    // A timer fires late on a loaded machine, never more than a moment early.
    expect(sent[1].at - sent[0].at).at.least(EVERY_MS - 5)
    await sleep(EVERY_MS * 1.5)
    expect(sent.map(({ first }) => first)).deep.equals([true, false])
    // The period is over: the next is sent at once.
    const asked = Date.now()
    ask()
    await until('the third read', () => sent.length === 3)
    expect(sent[2].at - asked).lessThan(EVERY_MS)
  })

  it('drops an answer that arrives after a later read’s, and shows those that arrive in turn', async () => {
    const { read, sent, shown } = heldReads()
    const ask = await mount(read)
    for (const count of [1, 2, 3]) {
      ask()
      await until(`read ${count}`, () => sent.length === count)
    }
    sent[1].answer()
    await sleep(0)
    sent[0].answer()
    await sleep(0)
    expect(shown).deep.equals([2])
    sent[2].answer()
    await sleep(0)
    expect(shown).deep.equals([2, 3])
  })

  it('lets a read that fails go: an older answer still lands, and the next ask reads', async () => {
    const held = heldReads()
    let reads = 0
    const ask = await mount(async (first, lands) => {
      if (++reads === 2) throw new Error('no signal')
      await held.read(first, lands)
    })
    ask()
    await until('the first read', () => reads === 1)
    ask()
    await until('the failed read', () => reads === 2)
    held.sent[0].answer()
    await sleep(0)
    expect(held.shown).deep.equals([1])
    ask()
    await until('the read after it', () => reads === 3)
  })

  it('runs nothing after the screen has gone', async () => {
    const { read, sent, shown } = heldReads()
    const ask = await mount(read)
    ask()
    await until('the first read', () => sent.length === 1)
    ask()
    await act(async () => {
      root?.unmount()
    })
    sent[0].answer()
    ask()
    await sleep(EVERY_MS * 1.5)
    expect(sent, 'the read that waited').has.length(1)
    expect(shown, 'the answer still out').deep.equals([])
  })
})
