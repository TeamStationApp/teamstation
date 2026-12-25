import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { endModalAnimations, onPlatform } from '../../test/heldSheets'
import { steadily } from '../../test/steadyClock'
import { Modal } from '../components/Modal'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { PlaceholderPlayersSheet } from './PlaceholderPlayersSheet'
import { emptyPlayerDraft } from './playerDraft'
import { PlayerEntrySheet } from './PlayerEntrySheet'
import { RosterFooterBar } from './RosterFooterBar'
import { ScoringButton, ScoringSheet } from './ScoringSheet'
import {
  type HeldContent,
  HeldSheet,
  HeldSheets,
  useHeldSheet,
  useLeavingModal
} from './useHeldSheet'

interface Content {
  key: string
}

let root: Root | undefined
let putBack: (() => void) | undefined
const held: Record<string, HeldContent<Content>> = {}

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
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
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

  for (const [name, buttons, sheet] of [
    [
      'a sheet',
      ['Dismiss sheet', 'Cancel', 'Agree'],
      (done: () => void) => (
        <ScoringSheet title="Question" onClose={done}>
          <ScoringButton label="Agree" onPress={done} />
        </ScoringSheet>
      )
    ],
    [
      'the player form',
      ['Save Player'],
      (done: () => void) => (
        <PlayerEntrySheet
          initialDraft={{
            ...emptyPlayerDraft(),
            firstName: 'Mookie',
            lastName: 'Betts'
          }}
          onAdd={done}
          onClose={() => undefined}
        />
      )
    ],
    [
      'the placeholder count',
      ['Create'],
      (done: () => void) => (
        <PlaceholderPlayersSheet
          onAdd={async () => {
            done()
          }}
          onClose={() => undefined}
        />
      )
    ],
    ...[true, false].map(
      edited =>
        [
          `the roster footer, ${edited ? 'edited' : 'clean'}`,
          [edited ? 'Cancel' : 'Back', 'Save Rosters'],
          (done: () => void) => (
            <Modal animationType="slide">
              <RosterFooterBar
                edited={edited}
                coach={false}
                savable
                sizes={{ save: 44, mic: 56 }}
                frame="phone"
                dictates={false}
                mic={undefined}
                drop={0}
                gap={0}
                onBack={done}
                onCancel={done}
                onSave={done}
              />
            </Modal>
          )
        ] as const
    )
  ] as const)
    it(`takes no press on ${name} once it is leaving, still drawn`, async function () {
      let presses = 0
      const element = sheet(() => {
        presses++
      })
      const press = async (): Promise<void> => {
        for (const label of buttons)
          await act(async () => {
            const found = document.querySelector<HTMLElement>(
              `[aria-label="${label}"]`
            )
            expect(found, label).not.equals(null)
            found!.click()
          })
      }
      await draw(<HeldSheet>{element}</HeldSheet>)
      await draw(<HeldSheet>{null}</HeldSheet>)
      await press()
      expect(presses).equals(0)
    })

  it('takes them while it is on show', async function () {
    let presses = 0
    await draw(
      <HeldSheet>
        <ScoringSheet
          title="Question"
          onClose={() => {
            presses++
          }}
        >
          <ScoringButton
            label="Agree"
            onPress={() => {
              presses++
            }}
          />
        </ScoringSheet>
      </HeldSheet>
    )
    for (const label of ['Dismiss sheet', 'Cancel', 'Agree'])
      await act(async () => {
        document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click()
      })
    expect(presses).equals(3)
  })

  it('opens content that came back while it was leaving once it has gone', async function () {
    await draw(<Sheet name="one" content={A} />)
    await draw(<Sheet name="one" content={null} />)
    await draw(<Sheet name="one" content={B} />)
    expect(drawn('one')).equals('a down')
    await dismiss('one')
    expect(drawn('one')).equals('b up')
  })

  it(
    'goes after the slide’s time on Android, which reports nothing',
    steadily(async () => {
      putBack = onPlatform('android')
      await draw(<Sheet name="one" content={A} />, { ms: 40 })
      await draw(<Sheet name="one" content={null} />)
      expect(drawn('one')).equals('a down')
      await wait(80)
      expect(drawn('one')).equals('nothing down')
    })
  )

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

  it(
    'goes, and lets the next one come, when no dismissal is ever reported',
    steadily(async () => {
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
  )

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

describe('a modal that leaves by a motion of its own', function () {
  let modal: ReturnType<typeof useLeavingModal>
  function Popup({ open }: { open: boolean }): null {
    modal = useLeavingModal(open, 100)
    return null
  }
  const popup = (): string =>
    !modal.drawn ? 'gone' : modal.visible ? 'up' : 'down'
  const view = (open: boolean, content: Content | null): React.ReactNode => (
    <>
      <Popup key="popup" open={open} />
      <Sheet key="one" name="one" content={content} />
    </>
  )

  afterEach(async function () {
    await act(async () => root?.unmount())
    root = undefined
    putBack?.()
    putBack = undefined
  })

  it(
    'has a sheet asked for as it closes come once it is dismissed',
    steadily(async () => {
      await draw(view(false, null))
      expect(popup()).equals('gone')
      await draw(view(true, null))
      expect(popup()).equals('up')
      await draw(view(false, A))
      expect(popup(), 'its motion').equals('up')
      expect(drawn('one')).equals('a down')
      await wait(120)
      expect(popup(), 'its dismissal').equals('down')
      expect(drawn('one')).equals('a down')
      await act(async () => {
        modal.onDismiss()
      })
      expect(popup()).equals('gone')
      expect(drawn('one')).equals('a up')
    })
  )

  it(
    'holds back a sheet on Android for its motion alone',
    steadily(async () => {
      putBack = onPlatform('android')
      await draw(view(true, null))
      await draw(view(false, A))
      expect(drawn('one')).equals('a down')
      await wait(120)
      expect(popup()).equals('gone')
      expect(drawn('one')).equals('a up')
    })
  )

  it(
    'holds back nothing once it is open again, or unmounted',
    steadily(async () => {
      await draw(view(true, null))
      await draw(view(false, A))
      expect(drawn('one')).equals('a down')
      await draw(view(true, A))
      await wait(120)
      expect(popup()).equals('up')
      expect(drawn('one')).equals('a up')
      await draw(view(true, null))
      await dismiss('one')
      await draw(view(false, B))
      expect(drawn('one')).equals('b down')
      await draw(<Sheet key="one" name="one" content={B} />)
      expect(drawn('one')).equals('b up')
    })
  )
})

/** A sheet as a screen mounts it only while it is open. */
function Overlay(props: {
  name: string
  children?: React.ReactNode
}): React.ReactElement {
  // What a scorer had got to in it, which a fresh one has not.
  const [touched, touch] = useState(false)
  return (
    <Modal visible transparent animationType="slide">
      <button
        data-testid={props.name}
        onClick={() => {
          touch(true)
        }}
      >
        {touched ? 'touched' : 'fresh'}
      </button>
      {props.children}
    </Modal>
  )
}

const overlay = (name: string): HTMLElement | null =>
  document.querySelector(`[data-testid="${name}"]`)
/** Whether an overlay is up, sliding out, or not drawn at all. */
const stands = (name: string): string => {
  const node = overlay(name)
  if (node == null) return 'gone'
  return node.closest('[aria-modal="true"]') == null || leaves(node)
    ? 'leaving'
    : 'up'
}
function leaves(node: HTMLElement): boolean {
  for (let at: HTMLElement | null = node; at != null; at = at.parentElement)
    if (getComputedStyle(at).pointerEvents === 'none') return true
  return false
}
async function endSlides(): Promise<void> {
  await act(async () => {
    endModalAnimations()
  })
}

describe('a held sheet mounted only while it is open', function () {
  afterEach(async function () {
    await act(async () => root?.unmount())
    root = undefined
    document.body.innerHTML = ''
  })

  it('stays drawn, taking no taps, until it has slid away, and says as it comes and goes', async function () {
    const said: boolean[] = []
    const view = (open: boolean): React.ReactNode => (
      <HeldSheet onDrawnChange={drawnNow => said.push(drawnNow)}>
        {open && <Overlay name="tags" />}
      </HeldSheet>
    )
    await draw(view(false))
    expect(said).deep.equals([])
    await draw(view(true))
    expect(stands('tags')).equals('up')
    expect(said).deep.equals([true])
    await draw(view(false))
    expect(stands('tags')).equals('leaving')
    expect(said).deep.equals([true])
    await endSlides()
    expect(stands('tags')).equals('gone')
    expect(said).deep.equals([true, false])
  })

  it('starts afresh when it is asked for again while it is leaving', async function () {
    const view = (open: boolean): React.ReactNode => (
      <HeldSheet>{open && <Overlay name="share" />}</HeldSheet>
    )
    await draw(view(true))
    await act(async () => {
      overlay('share')!.click()
    })
    expect(overlay('share')!.textContent).equals('touched')
    await draw(view(false))
    await draw(view(true))
    expect(stands('share'), 'the last one goes first').equals('leaving')
    expect(overlay('share')!.textContent).equals('touched')
    await endSlides()
    expect(stands('share')).equals('up')
    expect(overlay('share')!.textContent).equals('fresh')
  })

  it('has a child of another key come after the last has gone', async function () {
    await draw(
      <HeldSheet>
        <Overlay key="1" name="inning" />
      </HeldSheet>
    )
    await draw(
      <HeldSheet>
        <Overlay key="2" name="score" />
      </HeldSheet>
    )
    expect(stands('inning')).equals('leaving')
    expect(stands('score')).equals('gone')
    await endSlides()
    expect(stands('inning')).equals('gone')
    expect(stands('score')).equals('up')
  })

  const nested = (
    outer: boolean,
    inner: boolean,
    next = false
  ): React.ReactNode => (
    <>
      <HeldSheet>
        {outer && (
          <Overlay name="outer">
            <HeldSheet>{inner && <Overlay name="inner" />}</HeldSheet>
          </Overlay>
        )}
      </HeldSheet>
      <HeldSheet>{next && <Overlay name="next" />}</HeldSheet>
    </>
  )

  for (const [how, inner] of [
    ['closes both at once', false],
    ['takes the outer one away over an open one', true]
  ] as const)
    it(`has the inner sheet go first, then the outer, when one commit ${how}`, async function () {
      await draw(nested(true, true))
      expect([stands('outer'), stands('inner')]).deep.equals(['up', 'up'])
      // The next sheet waits for both.
      await draw(nested(false, inner, true))
      expect([stands('outer'), stands('inner')]).deep.equals(['up', 'leaving'])
      expect(stands('next')).equals('gone')
      await endSlides()
      expect(stands('inner')).equals('gone')
      expect(stands('outer')).equals('leaving')
      expect(stands('next')).equals('gone')
      await endSlides()
      expect(stands('outer')).equals('gone')
      expect(stands('next')).equals('up')
    })

  it('opens an inner sheet again in an outer one that opened again', async function () {
    await draw(nested(true, true))
    await draw(nested(false, false))
    await endSlides()
    await endSlides()
    await draw(nested(true, false))
    await draw(nested(true, true))
    expect([stands('outer'), stands('inner')]).deep.equals(['up', 'up'])
    // The inner one alone goes and leaves the outer up.
    await draw(nested(true, false))
    await endSlides()
    expect([stands('outer'), stands('inner')]).deep.equals(['up', 'gone'])
  })
})
