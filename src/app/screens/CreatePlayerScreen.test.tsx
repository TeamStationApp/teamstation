/* eslint-disable @typescript-eslint/unbound-method -- Retain accessibility functions for restoration. */
import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Platform, TextInput } from 'react-native'

import { TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import { BASEBALL_GAME_RULES } from '../../common/gameRules/forGame'
import type { GameRules } from '../../common/gameRules/types'
import type { NewRosterPlayer } from '../../common/playerSettings'
import { mintedRosterEntry } from '../../test/mintedRosterEntry'
import { ipride } from '../../test/softballRules'
import {
  createModalPresence,
  type ModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { SceneTopProvider } from '../components/sceneTop'
import {
  TessOverlayProvider,
  type TessOverlaySlot,
  useTessOverlay
} from '../tess/TessOverlay'
import { ThemeProvider } from '../theme/ThemeContext'
import { bodyOf, CreatePlayerScreen } from './CreatePlayerScreen'

let root: Root | undefined
const node = (label: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
const text = (): string => document.body.textContent ?? ''
async function type(label: string, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(node(label), value)
    node(label)!.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}
async function click(label: string): Promise<void> {
  const found = node(label)
  expect(found, label).not.equals(null)
  await act(async () => {
    found!.click()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}

/** Puts back what a test changed. */
let restore: Array<() => void> = []

/** As the iOS and Android apps, until the test ends. */
function onPhone(): void {
  const saved = Object.getOwnPropertyDescriptor(Platform, 'OS')!
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' })
  // The browser's `State` has no such call.
  const state = TextInput.State as unknown as Record<string, unknown>
  state.currentlyFocusedInput = () =>
    document.activeElement === document.body ? null : document.activeElement
  restore.push(() => {
    Object.defineProperty(Platform, 'OS', saved)
    delete state.currentlyFocusedInput
  })
}

/** Holds every animation frame until `run`, until the test ends. */
function heldFrames(): { run: () => Promise<void> } {
  const { requestAnimationFrame, cancelAnimationFrame } = globalThis
  let waiting = new Map<number, FrameRequestCallback>()
  let last = 0
  globalThis.requestAnimationFrame = callback => {
    waiting.set(++last, callback)
    return last
  }
  globalThis.cancelAnimationFrame = frame => {
    if (frame != null) waiting.delete(frame)
  }
  restore.push(() => {
    globalThis.requestAnimationFrame = requestAnimationFrame
    globalThis.cancelAnimationFrame = cancelAnimationFrame
  })
  return {
    run: async () => {
      await act(async () => {
        const frames = waiting
        waiting = new Map()
        for (const callback of frames.values()) callback(performance.now())
      })
    }
  }
}

/** With Reduce Motion off and every view laid out 20 points tall, until the test ends. */
function inMotion(): void {
  const { isReduceMotionEnabled, addEventListener } = AccessibilityInfo
  AccessibilityInfo.isReduceMotionEnabled = async () => false
  AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
  const proto = window.HTMLElement.prototype
  const parent = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
  const height = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')!
  Object.defineProperty(proto, 'offsetParent', {
    configurable: true,
    get: () => document.body
  })
  Object.defineProperty(proto, 'offsetHeight', {
    configurable: true,
    get: () => 20
  })
  restore.push(() => {
    AccessibilityInfo.isReduceMotionEnabled = isReduceMotionEnabled
    AccessibilityInfo.addEventListener = addEventListener
    Object.defineProperty(proto, 'offsetParent', parent)
    Object.defineProperty(proto, 'offsetHeight', height)
  })
}

/** Each focus First name takes from here on: whether it could be typed in. */
function focuses(): boolean[] {
  const taken: boolean[] = []
  const field = node('First name') as HTMLInputElement
  field.addEventListener('focus', () => {
    taken.push(!field.readOnly)
  })
  return taken
}

async function pause(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

/** A create that waits to be answered. */
function pending(): {
  create: () => Promise<void>
  answer: (refusal?: Error) => Promise<void>
} {
  let settle: (refusal?: Error) => void = () => undefined
  return {
    create: async () => {
      await new Promise<void>((resolve, reject) => {
        settle = refusal => {
          if (refusal == null) resolve()
          else reject(refusal)
        }
      })
    },
    answer: async refusal => {
      await act(async () => {
        settle(refusal)
        await new Promise(resolve => setTimeout(resolve, 0))
      })
    }
  }
}

async function open(
  create: (teamId: string, body: NewRosterPlayer) => Promise<void> = async () =>
    undefined,
  rules: GameRules = BASEBALL_GAME_RULES.rules
): Promise<{
  sent: unknown[]
  created: Array<[string, boolean]>
  /** Draws it again under another screen, or under Tess. */
  under: (over: 'screen' | 'tess') => Promise<void>
  /** The shell's count of the dialogs on show. */
  modals: ModalPresence
  /** Where Tess opens a table at full size, over the form beside her column. */
  overlay: () => TessOverlaySlot
}> {
  const sent: unknown[] = []
  const created: Array<[string, boolean]> = []
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  client.teamRules = async () => ({ rules })
  client.createRosterPlayer = async (teamId, body) => {
    sent.push({ teamId, body })
    await create(teamId, body)
    return mintedRosterEntry(body)
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  const modals = createModalPresence()
  let slot: TessOverlaySlot | null = null
  function Beside(): null {
    slot = useTessOverlay()
    return null
  }
  const draw = async (over?: 'screen' | 'tess'): Promise<void> => {
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <ModalPresenceProvider presence={modals}>
            <TessOverlayProvider>
              <Beside />
              <SceneTopProvider value={over !== 'screen'}>
                <CreatePlayerScreen
                  client={client}
                  teamId="tem_falcons"
                  covered={over === 'tess'}
                  onCreated={(name, another) => created.push([name, another])}
                />
              </SceneTopProvider>
            </TessOverlayProvider>
          </ModalPresenceProvider>
        </ThemeProvider>
      )
    })
  }
  await draw()
  return { sent, created, under: draw, modals, overlay: () => slot! }
}

describe('team settings Create Player', function () {
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.innerHTML = ''
    for (const put of restore.reverse()) put()
    restore = []
  })

  it('offers SF to a team that fields ten and saves it, and not to a Baseball team', async function () {
    const { sent } = await open(undefined, ipride())
    await type('First name', 'Mookie')
    await type('Last name', 'Betts')
    await click('Player position SF')
    await click('Create Player')
    expect(sent).has.length(1)
    expect((sent[0] as { body: NewRosterPlayer }).body.positions).deep.equals([
      'SF'
    ])
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.innerHTML = ''
    await open()
    expect(node('Player position SF')).equals(null)
  })

  it('creates the player from the form, and says so on the way back', async () => {
    const { sent, created } = await open()
    expect(text()).includes('Create Player')
    expect((node('First name') as HTMLInputElement).value).equals('')
    expect(node('Throws Right')!.getAttribute('aria-checked')).equals('true')
    expect(node('Bats Right')!.getAttribute('aria-checked')).equals('true')
    await type('First name', 'Walker')
    await type('Last name', 'Buehler')
    await type('Jersey number', '21')
    await click('Player position P')
    await click('Create Player')
    expect(sent).deep.equals([
      {
        teamId: 'tem_falcons',
        body: {
          firstName: 'Walker',
          lastName: 'Buehler',
          jersey: '21',
          bats: 'right',
          throws: 'right',
          positions: ['P']
        }
      }
    ])
    expect(created).deep.equals([['Walker Buehler', false]])
  })

  it('creates and starts again at First name for another', async () => {
    const { sent, created } = await open()
    await type('First name', 'Max')
    await type('Last name', 'Muncy')
    await type('Jersey number', '13')
    await click('Player position 3B')
    let focused = false
    node('First name')!.addEventListener('focus', () => {
      focused = true
    })
    await click('Create Player and Add Another')
    expect(sent).has.length(1)
    expect(created).deep.equals([['Max Muncy', true]])
    expect((node('First name') as HTMLInputElement).value).equals('')
    expect((node('Jersey number') as HTMLInputElement).value).equals('')
    expect(node('Player position 3B')!.getAttribute('aria-selected')).equals(
      'false'
    )
    expect(focused).equals(true)
  })

  it('asks for a name first, and keeps the form over a refusal', async () => {
    const { sent, created } = await open(async () => {
      throw new HttpError('conflict', 'That jersey number is taken')
    })
    await click('Create Player')
    expect(text()).includes('Enter a player name.')
    expect(sent).has.length(0)
    await type('First name', 'Mookie')
    await type('Jersey number', '50')
    await click('Create Player')
    expect(text()).includes('That jersey number is taken')
    expect((node('First name') as HTMLInputElement).value).equals('Mookie')
    expect(created).has.length(0)
    // Nothing the client can say: the general line.
    await act(async () => {
      root!.unmount()
    })
    document.body.innerHTML = ''
    await open(async () => {
      throw new Error('')
    })
    await type('First name', 'Mookie')
    await click('Create Player and Add Another')
    expect(text()).includes('Unable to create the player. Please try again.')
  })

  it('focuses First name again on a phone only once it can be typed in', async () => {
    onPhone()
    const { created } = await open()
    await type('First name', 'Max')
    const taken = focuses()
    await click('Create Player and Add Another')
    await pause(50)
    expect(created).deep.equals([['Max', true]])
    expect(taken).deep.equals([true])
    expect(document.activeElement).equals(node('First name'))
  })

  it('sends that focus two frames after the form is back, never in its commit or with it', async () => {
    onPhone()
    const frames = heldFrames()
    const { create, answer } = pending()
    await open(create)
    await type('First name', 'Max')
    const taken = focuses()
    await click('Create Player and Add Another')
    const field = node('First name') as HTMLInputElement
    expect(field.readOnly).equals(true)
    await frames.run()
    expect(taken).deep.equals([])
    await answer()
    expect(field.value).equals('')
    expect(field.readOnly).equals(false)
    expect(taken, 'before a frame').deep.equals([])
    await frames.run()
    expect(taken, 'in the frame that brings it back').deep.equals([])
    await frames.run()
    expect(taken).deep.equals([true])
  })

  it('leaves focus alone on a refusal, and moves it on the next success', async () => {
    onPhone()
    let refuse = true
    await open(async () => {
      if (refuse) throw new HttpError('conflict', 'That jersey number is taken')
    })
    await type('First name', 'Mookie')
    const taken = focuses()
    await click('Create Player and Add Another')
    await pause(50)
    expect(text()).includes('That jersey number is taken')
    expect((node('First name') as HTMLInputElement).value).equals('Mookie')
    expect(taken).deep.equals([])
    refuse = false
    await click('Create Player and Add Another')
    await pause(50)
    expect(taken).deep.equals([true])
  })

  it('never focuses First name for Create Player, nor once it has gone', async () => {
    onPhone()
    await open()
    await type('First name', 'Max')
    const plain = focuses()
    await click('Create Player')
    await pause(50)
    expect(plain).deep.equals([])

    // Gone with a frame still waiting, the first or the second.
    const frames = heldFrames()
    await type('First name', 'Max')
    const waiting = focuses()
    await click('Create Player and Add Another')
    await act(async () => {
      root!.unmount()
    })
    await frames.run()
    await frames.run()
    expect(waiting).deep.equals([])

    document.body.innerHTML = ''
    await open()
    await type('First name', 'Max')
    const second = focuses()
    await click('Create Player and Add Another')
    await frames.run()
    await act(async () => {
      root!.unmount()
    })
    await frames.run()
    expect(second).deep.equals([])

    // Gone with the request still out.
    document.body.innerHTML = ''
    const { create, answer } = pending()
    await open(create)
    await type('First name', 'Max')
    const out = focuses()
    await click('Create Player and Add Another')
    await act(async () => {
      root!.unmount()
    })
    await answer()
    await frames.run()
    await frames.run()
    expect(out).deep.equals([])
  })

  for (const over of ['screen', 'tess'] as const) {
    it(`leaves focus alone once ${over === 'tess' ? 'Tess' : 'another screen'} is over the form`, async () => {
      onPhone()
      // Over it while the request is out.
      const { create, answer } = pending()
      const { under } = await open(create)
      await type('First name', 'Max')
      const taken = focuses()
      await click('Create Player and Add Another')
      await under(over)
      await answer()
      await pause(50)
      expect((node('First name') as HTMLInputElement).value).equals('')
      expect(taken).deep.equals([])
    })

    it(`drops the waiting focus when ${over === 'tess' ? 'Tess' : 'another screen'} comes over the form`, async () => {
      onPhone()
      const frames = heldFrames()
      const { under } = await open()
      await type('First name', 'Max')
      const taken = focuses()
      await click('Create Player and Add Another')
      await under(over)
      await frames.run()
      await frames.run()
      expect(taken).deep.equals([])
    })
  }

  for (const kind of ['show', 'claim'] as const)
    it(`leaves focus alone behind a dialog (${kind})`, async () => {
      onPhone()
      const { create, answer } = pending()
      const { modals } = await open(create)
      await type('First name', 'Max')
      const taken = focuses()
      await click('Create Player and Add Another')
      const gone = modals[kind]()
      await answer()
      await pause(50)
      expect(taken).deep.equals([])
      // The next create, with the dialog gone.
      gone()
      await type('First name', 'Mookie')
      await click('Create Player and Add Another')
      await answer()
      await pause(50)
      expect(taken).deep.equals([true])
    })

  it('leaves focus alone under a table Tess opened at full size, and takes it once that is closed', async () => {
    onPhone()
    const { create, answer } = pending()
    const { overlay } = await open(create)
    await type('First name', 'Max')
    const taken = focuses()
    await click('Create Player and Add Another')
    await act(async () => {
      overlay().show({
        key: 'table',
        draw: () => <></>,
        close: () => undefined,
        from: () => undefined
      })
    })
    await answer()
    await pause(50)
    expect(taken).deep.equals([])
    await act(async () => {
      overlay().hide('table')
    })
    await type('First name', 'Mookie')
    await click('Create Player and Add Another')
    await answer()
    await pause(50)
    expect(taken).deep.equals([true])
  })

  it('leaves the focus in a field of another part of the window', async () => {
    onPhone()
    const { create, answer } = pending()
    await open(create)
    await type('First name', 'Max')
    const taken = focuses()
    await click('Create Player and Add Another')
    // Tess's composer, beside the screen on a wide window.
    const composer = document.createElement('input')
    document.body.append(composer)
    composer.focus()
    await answer()
    await pause(50)
    expect(taken).deep.equals([])
    expect(document.activeElement).equals(composer)
  })

  it('focuses First name afresh when it never lost the focus', async () => {
    // As on Android, where a disabled field keeps it without its keyboard.
    onPhone()
    await open()
    await type('First name', 'Max')
    const field = node('First name') as HTMLInputElement
    await act(async () => {
      field.focus()
    })
    const taken = focuses()
    await click('Create Player and Add Another')
    expect(document.activeElement).equals(field)
    await pause(50)
    expect(taken).deep.equals([true])
    expect(document.activeElement).equals(field)
  })

  it('focuses First name in a browser at once, and only once', async () => {
    const frames = heldFrames()
    await open()
    await type('First name', 'Max')
    const taken = focuses()
    await click('Create Player and Add Another')
    expect(taken).has.length(1)
    await frames.run()
    expect(taken).has.length(1)
  })

  it('takes the refusal away as it came, out of a screen reader’s way at once', async () => {
    inMotion()
    await open()
    await pause(0)
    await click('Create Player')
    await pause(300)
    const line = (): HTMLElement | undefined =>
      [...document.querySelectorAll<HTMLElement>('[role="alert"]')].find(
        found => found.textContent === 'Enter a player name.'
      )
    expect(line()!.closest('[aria-hidden="true"]')).equals(null)
    await type('First name', 'Max')
    expect(line(), 'still drawn as it goes').not.equals(undefined)
    expect(line()!.closest('[aria-hidden="true"]')).not.equals(null)
    await pause(500)
    expect(line()).equals(undefined)
  })

  it('stores no jersey for an empty field, and right hands when unknown', () => {
    expect(
      bodyOf({
        firstName: ' Will ',
        lastName: ' Smith ',
        jersey: ' ',
        throws: null,
        bats: null,
        positions: ['C']
      })
    ).deep.equals({
      firstName: 'Will',
      lastName: 'Smith',
      jersey: null,
      bats: 'right',
      throws: 'right',
      positions: ['C']
    })
  })
})
