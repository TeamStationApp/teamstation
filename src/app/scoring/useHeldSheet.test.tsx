import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { onPlatform } from '../../test/heldSheets'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { type HeldSheet, HeldSheets, useHeldSheet } from './useHeldSheet'

interface Content {
  key: string
}

let root: Root | undefined
let putBack: (() => void) | undefined
const held: Record<string, HeldSheet<Content>> = {}

function Sheet(props: {
  name: string
  content: Content | null
  shown?: boolean
  apart?: boolean
}): null {
  held[props.name] = useHeldSheet(props.content, {
    shown: props.shown,
    apart: props.apart
  })
  return null
}

/** What a sheet draws, and whether it is up. */
const drawn = (name: string): string =>
  `${held[name].content?.key ?? 'nothing'} ${held[name].visible ? 'up' : 'down'}`

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

async function dismiss(name: string): Promise<void> {
  await act(async () => {
    held[name].onDismiss()
  })
}

/** Draws sheets under a shell whose modals take `ms` to go. */
async function draw(
  sheets: React.ReactNode,
  { ms = 1000, together = true }: { ms?: number; together?: boolean } = {}
): Promise<void> {
  if (root == null) {
    root = createRoot(document.createElement('div'))
    presence = createModalPresence(ms)
  }
  await act(async () => {
    root!.render(
      <ModalPresenceProvider presence={presence}>
        {together ? <HeldSheets>{sheets}</HeldSheets> : sheets}
      </ModalPresenceProvider>
    )
  })
}
let presence = createModalPresence()

const A = { key: 'a' }
const B = { key: 'b' }

describe('a held sheet', function () {
  afterEach(async function () {
    await act(async () => root?.unmount())
    root = undefined
    putBack?.()
    putBack = undefined
  })

  it('goes on drawing its last content, not visible, until it is dismissed', async function () {
    await draw(<Sheet name="one" content={null} />)
    expect(drawn('one')).equals('nothing down')
    await draw(<Sheet name="one" content={A} />)
    expect(drawn('one')).equals('a up')
    // Another content in the open sheet takes the first's place.
    await draw(<Sheet name="one" content={B} />)
    expect(drawn('one')).equals('b up')
    await draw(<Sheet name="one" content={null} />)
    expect(drawn('one')).equals('b down')
    await dismiss('one')
    expect(drawn('one')).equals('nothing down')
    // A dismissal nobody waits for changes nothing.
    await dismiss('one')
    expect(drawn('one')).equals('nothing down')
  })

  it('opens content that came back while it was leaving once it has gone', async function () {
    await draw(<Sheet name="one" content={A} />)
    await draw(<Sheet name="one" content={null} />)
    await draw(<Sheet name="one" content={B} />)
    expect(drawn('one')).equals('a down')
    await dismiss('one')
    expect(drawn('one')).equals('b up')
  })

  it('goes after the slide’s time on Android, which reports nothing', async function () {
    putBack = onPlatform('android')
    await draw(<Sheet name="one" content={A} />, { ms: 40 })
    await draw(<Sheet name="one" content={null} />)
    expect(drawn('one')).equals('a down')
    await wait(80)
    expect(drawn('one')).equals('nothing down')
  })

  it('waits for another of the screen’s sheets to be dismissed', async function () {
    const sheets = (
      one: Content | null,
      two: Content | null
    ): React.ReactNode => (
      <>
        <Sheet name="one" content={one} />
        <Sheet name="two" content={two} />
      </>
    )
    await draw(sheets(A, null))
    await draw(sheets(null, B))
    expect(drawn('two')).equals('b down')
    await dismiss('one')
    expect(drawn('two')).equals('b up')
    // And the other way: the one drawn first waits for the later one.
    await draw(sheets(A, null))
    expect(drawn('one')).equals('a down')
    await dismiss('two')
    expect(drawn('one')).equals('a up')
  })

  it('does not wait for a sheet that was unmounted', async function () {
    await draw(
      <>
        <Sheet key="one" name="one" content={A} />
        <Sheet key="two" name="two" content={null} />
      </>
    )
    await draw(
      <>
        <Sheet key="one" name="one" content={null} />
        <Sheet key="two" name="two" content={B} />
      </>
    )
    expect(drawn('two')).equals('b down')
    await draw(<Sheet key="two" name="two" content={B} />)
    expect(drawn('two')).equals('b up')
    // One unmounted while it is up holds back nothing either.
    await draw(<Sheet key="three" name="three" content={A} />)
    expect(drawn('three')).equals('a up')
  })

  it('lets content taken away while its sheet is hidden go at once', async function () {
    const sheets = (
      one: Content | null,
      shown: boolean,
      two: Content | null
    ): React.ReactNode => (
      <>
        <Sheet name="one" content={one} shown={shown} />
        <Sheet name="two" content={two} />
      </>
    )
    await draw(sheets(A, true, null))
    await draw(sheets(A, false, null))
    expect(drawn('one')).equals('a down')
    await dismiss('one')
    // Hidden, it is still drawn.
    expect(drawn('one')).equals('a down')
    await draw(sheets(null, false, B))
    expect(drawn('one')).equals('nothing down')
    expect(drawn('two')).equals('b up')
  })

  it('goes, and lets the next one come, when no dismissal is ever reported', async function () {
    const sheets = (
      one: Content | null,
      two: Content | null
    ): React.ReactNode => (
      <>
        <Sheet name="one" content={one} />
        <Sheet name="two" content={two} />
      </>
    )
    await draw(sheets(A, null), { ms: 20 })
    await draw(sheets(null, B))
    expect(drawn('one')).equals('a down')
    await wait(30)
    expect(drawn('two'), 'four times the slide').equals('b down')
    await wait(100)
    expect(drawn('one')).equals('nothing down')
    expect(drawn('two')).equals('b up')
  })

  it('opens, leaves and opens again where no screen gives its sheets turns', async function () {
    const alone = { together: false }
    await draw(<Sheet name="one" content={A} />, alone)
    expect(drawn('one')).equals('a up')
    await draw(<Sheet name="one" content={null} />, alone)
    await dismiss('one')
    expect(drawn('one')).equals('nothing down')
    await draw(<Sheet name="one" content={B} />, alone)
    expect(drawn('one')).equals('b up')
  })

  it('has one content leave before the next comes, asked to keep them apart', async function () {
    await draw(<Sheet name="one" content={A} apart />)
    await draw(<Sheet name="one" content={B} apart />)
    expect(drawn('one')).equals('a down')
    await dismiss('one')
    expect(drawn('one')).equals('b up')
  })
})
