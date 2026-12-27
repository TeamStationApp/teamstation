import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Platform } from 'react-native'

import {
  type GameDetail,
  type GameLineupsResponse,
  type SaveLineupsBody,
  TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import type { GameSocketEvent } from '../../common/gameSocket'
import { propsAround } from '../../test/drawnProps'
import {
  find,
  mount,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { cameIn, frame, leftNoCopy, wentOut } from '../../test/motionDom'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { Reveal } from '../components/Reveal'
import { SceneShownProvider } from '../components/sceneShown'
import { Sheet } from '../components/Sheet'
import { EXIT_MS } from '../components/stateMotion'
import { CachingClient } from '../sync/cachingClient'
import { ScopedThemeProvider, type Theme } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { tsDark } from '../theme/tsDark'
import { gameFixture } from './isUnscoredGame.test'
import {
  BOTH_SIDES_TBD,
  CHOOSE_TEAM,
  LINEUP_AGAINST_TBD,
  ONE_SIDE_TBD,
  OPEN_SIDE_CANCEL,
  OPEN_SIDE_OFFLINE,
  OPEN_SIDE_TEXT,
  OpenSideGate,
  type OpenSideGateProps,
  SCORE_AGAINST_TBD
} from './OpenSideGate'
import type { GameChanges } from './rosterLive'
import { scoringSheetTheme } from './scoringSheetTheme'

const awayOpen: GameDetail = {
  ...gameFixture,
  awayTeamId: null,
  awayTeamName: 'TBD'
}
const bothOpen: GameDetail = {
  ...awayOpen,
  homeTeamId: null,
  homeTeamName: 'TBD'
}

const LINEUPS = {
  digest: 'read-digest'
} as unknown as GameLineupsResponse

/**
 * A client whose lineups reads and saves, and game reads, are counted. The
 * server holds the game as `server` until a lineup is saved, and filled
 * after.
 */
function client(
  save?: () => Promise<void>,
  server: GameDetail = awayOpen
): {
  client: TeamStationClient
  calls: string[]
  saved: SaveLineupsBody[]
} {
  const answer = {
    client: new TeamStationClient({ baseUrl: '/api/v1' }),
    calls: [] as string[],
    saved: [] as SaveLineupsBody[]
  }
  answer.client.gameLineups = async gameId => {
    answer.calls.push(`lineups ${gameId}`)
    return LINEUPS
  }
  answer.client.saveLineups = async (gameId, body, options) => {
    // Now or not at all: a phone never keeps it to send later.
    expect(options).deep.equals({ unqueued: true })
    answer.calls.push(`save ${gameId}`)
    answer.saved.push(body)
    await save?.()
    return LINEUPS
  }
  answer.client.game = async gameId => {
    answer.calls.push(`game ${gameId}`)
    return answer.saved.length > 0 ? { ...gameFixture } : server
  }
  return answer
}

/** The sheet, while it is drawn. */
const card = (): HTMLElement | null =>
  document.querySelector('[data-testid="openSideGate"]')
/** A button of the sheet's, by its words; the scrim says Cancel too. */
const button = (label: string): HTMLElement =>
  [...card()!.querySelectorAll<HTMLElement>('[role="button"]')].find(
    node => (node.getAttribute('aria-label') ?? node.textContent) === label
  )!
const scrim = (): HTMLElement =>
  [
    ...document.querySelectorAll<HTMLElement>(
      `[role="button"][aria-label="${OPEN_SIDE_CANCEL}"]`
    )
  ].find(node => !card()!.contains(node))!
const tap = async (node: HTMLElement): Promise<void> => {
  await act(async () => {
    node.click()
  })
}
const title = (): HTMLElement => card()!.querySelector('[role="heading"]')!
/** Whether the sheet is up, rather than on its way out. */
const up = (): boolean =>
  card() != null && card()!.getAttribute('aria-hidden') !== 'true'

/**
 * The sheet has had its way in or out. jsdom runs no CSS animation: the end of
 * each is announced by hand.
 */
async function animationsEnd(): Promise<void> {
  await settle(EXIT_MS + 60)
  await act(async () => {
    for (const node of document.body.querySelectorAll('div'))
      for (const name of ['animationend', 'webkitAnimationEnd'])
        node.dispatchEvent(new window.Event(name, { bubbles: true }))
  })
  await settle(0)
}
const escape = async (): Promise<void> => {
  await act(async () => {
    const event = new window.Event('keyup', { bubbles: true })
    Object.defineProperty(event, 'key', { value: 'Escape' })
    document.dispatchEvent(event)
  })
}
/** Back on Android: the modal's own `onRequestClose`. */
const back = async (): Promise<void> => {
  await act(async () => {
    ;(propsAround(card()!, 'onRequestClose')!.onRequestClose as () => void)()
  })
}

/** The game socket, as a test sends to it. */
class FakeSocket implements GameChanges {
  readonly listeners = new Set<(event: GameSocketEvent) => void>()
  subscribe(
    _gameId: string,
    listener: (event: GameSocketEvent) => void
  ): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  async emit(event: { type: string; kind?: string }): Promise<void> {
    await act(async () => {
      for (const listener of [...this.listeners])
        listener({ gameId: 'g1', ...event } as unknown as GameSocketEvent)
    })
    await settle(0)
  }
}

/**
 * The gate over a game, its ways out kept in `events`. `dismissMs` is the
 * time the shell gives a modal's way out.
 */
async function gate(
  props: Partial<OpenSideGateProps> & Pick<OpenSideGateProps, 'client'>,
  { dismissMs = 0, theme }: { dismissMs?: number; theme?: Theme } = {}
): Promise<string[]> {
  const events: string[] = []
  const view = (
    <ModalPresenceProvider presence={createModalPresence(dismissMs)}>
      <OpenSideGate
        game={awayOpen}
        purpose="score"
        onChooseTeam={() => events.push('settings')}
        onFilled={() => events.push('filled')}
        onCancel={() => events.push('cancel')}
        {...props}
      />
    </ModalPresenceProvider>
  )
  await mount(
    theme == null ? (
      view
    ) : (
      <ScopedThemeProvider theme={theme}>{view}</ScopedThemeProvider>
    )
  )
  return events
}

function luminance([r, g, b]: number[]): number {
  const [red, green, blue] = [r, g, b].map(value => {
    const channel = value / 255
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4
  })
  return red * 0.2126 + green * 0.7152 + blue * 0.0722
}
const channels = (color: string): number[] =>
  (/\(([^)]*)\)/.exec(color)?.[1] ?? '').split(',').map(Number)
function contrast(a: string, b: string): number {
  const [low, high] = [a, b]
    .map(color => luminance(channels(color)))
    .sort((x, y) => x - y)
  return (high + 0.05) / (low + 0.05)
}

const disabled = (label: string): boolean =>
  find(label)?.getAttribute('aria-disabled') === 'true'

describe('the open-side gate', () => {
  afterEach(async () => {
    await unmount()
  })

  it('says the opponent is TBD, and Score against TBD saves the open side’s empty lineup on the digest read', async () => {
    const held = client()
    const events: string[] = []
    await mount(
      <OpenSideGate
        client={held.client}
        game={awayOpen}
        purpose="score"
        onChooseTeam={() => events.push('settings')}
        onFilled={() => events.push('filled')}
        onCancel={() => events.push('cancel')}
      />
    )
    expect(text()).includes(ONE_SIDE_TBD)
    expect(text()).not.includes(BOTH_SIDES_TBD)
    expect(text()).includes(OPEN_SIDE_TEXT.score)
    expect(find(LINEUP_AGAINST_TBD)).equals(undefined)
    await press(SCORE_AGAINST_TBD)
    await settle(0)
    // The game read as the sheet comes up, then online by the write, still
    // open, then filled and read again.
    expect(held.calls).deep.equals([
      'game g1',
      'game g1',
      'lineups g1',
      'save g1',
      'game g1'
    ])
    expect(held.saved).deep.equals([
      {
        side: 'away',
        base: 'read-digest',
        players: [],
        battingOrder: [],
        defense: {},
        openSides: ['away']
      }
    ])
    expect(events).deep.equals(['filled'])
  })

  it('says both teams are TBD and saves the home side first', async () => {
    const held = client(undefined, bothOpen)
    await mount(
      <OpenSideGate
        client={held.client}
        game={bothOpen}
        purpose="score"
        onFilled={() => undefined}
        onCancel={() => undefined}
      />
    )
    expect(text()).includes(BOTH_SIDES_TBD)
    // Without a way to Game Settings, no Choose team.
    expect(find(CHOOSE_TEAM)).equals(undefined)
    await press(SCORE_AGAINST_TBD)
    expect(held.saved.map(body => body.side)).deep.equals(['home'])
    expect(held.saved[0].openSides).deep.equals(['home', 'away'])
  })

  it('shows a refusal’s message and does not open the game', async () => {
    const held = client(async () => {
      throw new HttpError(
        'forbidden',
        'Only a scorekeeper of this game may start scoring it'
      )
    })
    const events: string[] = []
    await mount(
      <OpenSideGate
        client={held.client}
        game={awayOpen}
        purpose="score"
        onFilled={() => events.push('filled')}
        onCancel={() => undefined}
      />
    )
    await press(SCORE_AGAINST_TBD)
    expect(text()).includes(
      'Only a scorekeeper of this game may start scoring it'
    )
    expect(events).deep.equals([])
    // Pressed again, the write is tried again.
    expect(disabled(SCORE_AGAINST_TBD)).equals(false)
  })

  it('says to retry a failure with no message', async () => {
    const held = client(async () => {
      throw new Error('')
    })
    await mount(
      <OpenSideGate
        client={held.client}
        game={awayOpen}
        purpose="score"
        onFilled={() => undefined}
        onCancel={() => undefined}
      />
    )
    await press(SCORE_AGAINST_TBD)
    expect(text()).includes('That did not work. Retry.')
  })

  it('for a lineup, says so and saves the lineup it is given, on the digest read', async () => {
    const held = client()
    const events: string[] = []
    const home: SaveLineupsBody = {
      side: 'home',
      base: '',
      players: [{ gumboId: 201, fullName: 'Hawk 1', jersey: '1' }],
      battingOrder: [0],
      defense: { P: 0 }
    }
    await mount(
      <OpenSideGate
        client={held.client}
        game={awayOpen}
        purpose="lineup"
        lineup={async base => ({ ...home, base })}
        onFilled={() => events.push('filled')}
        onCancel={() => undefined}
      />
    )
    expect(text()).includes(OPEN_SIDE_TEXT.lineup)
    expect(find(SCORE_AGAINST_TBD)).equals(undefined)
    await press(LINEUP_AGAINST_TBD)
    await settle(0)
    expect(held.saved).deep.equals([
      { ...home, base: 'read-digest', openSides: ['away'] }
    ])
    expect(events).deep.equals(['filled'])
  })

  it('saves nothing on a game filled or named since this screen read it, and opens it', async () => {
    // Another phone filled it and set its lineups: a lineup saved now, on
    // the digest read now, would replace them.
    const held = client()
    const events = await gate({
      client: held.client,
      purpose: 'lineup',
      lineup: async () => {
        throw new Error('a lineup was asked for')
      }
    })
    held.client.game = async gameId => {
      held.calls.push(`game ${gameId}`)
      return { ...gameFixture }
    }
    await press(LINEUP_AGAINST_TBD)
    await settle(0)
    expect(held.calls).deep.equals(['game g1', 'game g1', 'lineups g1'])
    expect(held.saved).deep.equals([])
    expect(events).deep.equals(['filled'])
  })

  it('opens the game as another coach left it when he fills it between the read and the save', async () => {
    // The server refuses the save: it is not the one that fills the side.
    const held = client(async () => {
      throw new HttpError('conflict', 'The teams changed', {
        sidesSettled: true
      })
    })
    const events = await gate({ client: held.client, purpose: 'lineup' })
    await press(LINEUP_AGAINST_TBD)
    await settle(0)
    expect(held.saved).has.length(1)
    // The game read again, so its stored copy holds the sides he filled.
    expect(held.calls.at(-1)).equals('game g1')
    expect(text()).not.includes('The teams changed')
    expect(events).deep.equals(['filled'])
  })

  it('asks again when one of two open sides was named between the read and the save', async () => {
    const held = client(async () => {
      held.client.game = async () => awayOpen
      if (held.saved.length === 1)
        throw new HttpError('conflict', 'The teams changed', {
          sidesSettled: true
        })
    }, bothOpen)
    const events = await gate({ client: held.client, game: bothOpen })
    expect(text()).includes(BOTH_SIDES_TBD)
    await press(SCORE_AGAINST_TBD)
    await settle(0)
    expect(events).deep.equals([])
    expect(title().textContent).equals(ONE_SIDE_TBD)
    expect(text()).includes('The teams changed')
    await press(SCORE_AGAINST_TBD)
    await settle(0)
    expect(held.saved.map(body => body.openSides)).deep.equals([
      ['home', 'away'],
      ['away']
    ])
    expect(events).deep.equals(['filled'])
  })

  it('shows any other conflict, and leaves the game as it is', async () => {
    const held = client(async () => {
      throw new HttpError('conflict', 'The game changed while saving', {
        retry: true
      })
    })
    const events = await gate({ client: held.client })
    await press(SCORE_AGAINST_TBD)
    await settle(0)
    expect(text()).includes('The game changed while saving')
    expect(events).deep.equals([])
  })

  it('opens a game filled since it was read though its lineups cannot be read', async () => {
    const held = client()
    const events = await gate({ client: held.client })
    held.client.game = async () => ({ ...gameFixture })
    held.client.gameLineups = async () => {
      throw new HttpError('internal', 'No lineups')
    }
    await press(SCORE_AGAINST_TBD)
    await settle(0)
    expect(text()).not.includes('No lineups')
    expect(events).deep.equals(['filled'])
  })

  it('reads the game and its lineups at once', async () => {
    const held = client()
    await gate({ client: held.client })
    held.calls.length = 0
    held.client.game = async gameId => {
      held.calls.push(`game ${gameId}`)
      return await new Promise<never>(() => undefined)
    }
    await press(SCORE_AGAINST_TBD)
    expect(held.calls).to.have.members(['game g1', 'lineups g1'])
  })

  it('offline, disables the write and says to go online', async () => {
    const held = client()
    const phone = Object.create(CachingClient.prototype) as CachingClient
    Object.defineProperty(phone, 'offline', { value: true })
    phone.subscribeOffline = () => () => undefined
    phone.game = async () => awayOpen
    phone.gameLineups = async () => {
      held.calls.push('lineups')
      return LINEUPS
    }
    await mount(
      <OpenSideGate
        client={phone}
        game={awayOpen}
        purpose="score"
        onFilled={() => undefined}
        onCancel={() => undefined}
      />
    )
    expect(text()).includes(OPEN_SIDE_OFFLINE)
    expect(disabled(SCORE_AGAINST_TBD)).equals(true)
    await press(SCORE_AGAINST_TBD)
    expect(held.calls).deep.equals([])
  })

  for (const [name, theme] of [
    ['light', tsBallpark],
    ['dark', tsDark],
    ['scoring sheet', scoringSheetTheme(tsBallpark)]
  ] as const)
    for (const [purpose, label] of [
      ['score', SCORE_AGAINST_TBD],
      ['lineup', LINEUP_AGAINST_TBD]
    ] as const)
      it(`asks in one bottom sheet, its one filled action red (${purpose}, ${name} theme) (U1)`, async () => {
        await gate({ client: client().client, purpose }, { theme })
        expect(title().textContent).equals(ONE_SIDE_TBD)
        expect(card()!.textContent).equals(
          [
            ONE_SIDE_TBD,
            OPEN_SIDE_TEXT[purpose],
            label,
            CHOOSE_TEAM,
            OPEN_SIDE_CANCEL
          ].join('')
        )
        const buttons = [...card()!.querySelectorAll('[role="button"]')]
        expect(buttons.map(node => node.textContent)).deep.equals([
          label,
          CHOOSE_TEAM,
          OPEN_SIDE_CANCEL
        ])
        const [fill, choose, cancel] = buttons.map(node =>
          getComputedStyle(node)
        )
        const words = (at: number): string =>
          getComputedStyle(buttons[at].firstElementChild!).color
        expect(channels(fill.backgroundColor).slice(0, 3)).deep.equals([
          0x99, 0x1b, 0x1b
        ])
        expect(contrast(words(0), fill.backgroundColor)).at.least(4.5)
        const surface = getComputedStyle(card()!).backgroundColor
        expect(choose.backgroundColor).not.equals(surface)
        expect(choose.backgroundColor).not.equals(fill.backgroundColor)
        expect(channels(cancel.backgroundColor)[3]).equals(0)
        expect(words(2)).equals(
          `rgb(${[1, 3, 5]
            .map(at =>
              Number.parseInt(theme.linkTextColor.slice(at, at + 2), 16)
            )
            .join(', ')})`
        )
      })

  for (const [way, go, event] of [
    [
      'Cancel',
      async () => {
        await tap(button(OPEN_SIDE_CANCEL))
      },
      'cancel'
    ],
    [
      'the scrim',
      async () => {
        await tap(scrim())
      },
      'cancel'
    ],
    ['Escape', escape, 'cancel'],
    ['Back', back, 'cancel'],
    [
      'Choose team',
      async () => {
        await tap(button(CHOOSE_TEAM))
      },
      'settings'
    ]
  ] as const)
    it(`hides on ${way}, and leaves once it has gone (U2)`, async () => {
      const held = client()
      const events = await gate({ client: held.client }, { dismissMs: 120 })
      await animationsEnd()
      await go()
      expect(up()).equals(false)
      expect(events).deep.equals([])
      // Every way out, tapped as it leaves, does nothing more.
      await tap(button(OPEN_SIDE_CANCEL))
      await tap(button(CHOOSE_TEAM))
      await tap(button(SCORE_AGAINST_TBD))
      expect(events).deep.equals([])
      await animationsEnd()
      expect(card()).equals(null)
      expect(events).deep.equals([event])
      // The time the sheet is given has passed too: still once.
      await settle(500)
      expect(events).deep.equals([event])
      expect(held.saved).deep.equals([])
    })

  it('keeps its choices below words that scroll, no taller than the window', async () => {
    await gate({ client: client().client })
    const sheet = card()!
    expect(getComputedStyle(sheet).maxHeight).equals('95%')
    const scrolls = [...sheet.querySelectorAll('div')].filter(
      node => getComputedStyle(node).overflowY === 'auto'
    )
    expect(scrolls).has.length(1)
    expect(scrolls[0].contains(title())).equals(true)
    expect(scrolls[0].textContent).includes(OPEN_SIDE_TEXT.score)
    for (const label of [SCORE_AGAINST_TBD, CHOOSE_TEAM, OPEN_SIDE_CANCEL])
      expect(scrolls[0].contains(button(label)), label).equals(false)
  })

  it('leaves after its time when nothing says the sheet has gone, once (U2)', async () => {
    const events = await gate({ client: client().client }, { dismissMs: 25 })
    await tap(button(OPEN_SIDE_CANCEL))
    expect(events).deep.equals([])
    await settle(160)
    expect(events).deep.equals(['cancel'])
    await animationsEnd()
    expect(events).deep.equals(['cancel'])
  })

  it('takes no way out once unmounted (U2)', async () => {
    const events = await gate({ client: client().client }, { dismissMs: 10 })
    await tap(button(OPEN_SIDE_CANCEL))
    await unmount()
    await settle(100)
    expect(events).deep.equals([])
  })

  it('on Android, which says nothing of a dialog that has gone, leaves once it has slid down (U2)', async () => {
    const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    Object.defineProperty(Platform, 'OS', { ...os, value: 'android' })
    try {
      const events = await gate({ client: client().client }, { dismissMs: 500 })
      await tap(button(OPEN_SIDE_CANCEL))
      expect(up()).equals(false)
      expect(events).deep.equals([])
      await settle(EXIT_MS + 60)
      expect(events).deep.equals(['cancel'])
    } finally {
      Object.defineProperty(Platform, 'OS', os)
    }
  })

  it('while the write is out is busy and cannot be left, and a refusal is an alert the next try clears (U3)', async () => {
    let refuse: ((error: Error) => void) | undefined
    const held = client(async () => {
      await new Promise<void>((_resolve, reject) => {
        refuse = reject
      })
    })
    // The server's game stays open: the write was refused.
    held.client.game = async () => awayOpen
    const events = await gate({ client: held.client })
    await animationsEnd()
    const [fill, choose, cancel] = [
      SCORE_AGAINST_TBD,
      CHOOSE_TEAM,
      OPEN_SIDE_CANCEL
    ].map(button)
    await tap(fill)
    await settle(0)
    expect(fill.getAttribute('aria-busy')).equals('true')
    expect(choose.getAttribute('aria-disabled')).equals('true')
    expect(cancel.getAttribute('aria-disabled')).equals('true')
    await tap(scrim())
    await back()
    await escape()
    expect(up()).equals(true)
    const alert = (): Element | null => card()!.querySelector('[role="alert"]')
    expect(alert()).equals(null)
    await act(async () => {
      refuse!(new HttpError('forbidden', 'Not yours to score'))
    })
    expect(alert()?.textContent).equals('Not yours to score')
    expect(propsAround(alert()!, Reveal)).include({ shown: true })
    expect(fill.getAttribute('aria-busy')).equals('false')
    expect(up()).equals(true)
    await tap(fill)
    await settle(0)
    expect(alert()).equals(null)
    expect(events).deep.equals([])
  })

  it('offline shows its line, and works again once back online (U4)', async () => {
    let tell: ((offline: boolean) => void) | undefined
    const phone = Object.create(CachingClient.prototype) as CachingClient
    let offline = true
    Object.defineProperty(phone, 'offline', { get: () => offline })
    phone.subscribeOffline = listener => {
      tell = listener
      return () => undefined
    }
    phone.game = async () => awayOpen
    await gate({ client: phone })
    const line = [...card()!.querySelectorAll('div')].find(
      node => node.textContent === OPEN_SIDE_OFFLINE
    )!
    expect(propsAround(line, Reveal)).include({ shown: true })
    expect(disabled(SCORE_AGAINST_TBD)).equals(true)
    await act(async () => {
      offline = false
      tell!(false)
    })
    await settle(0)
    expect(text()).not.includes(OPEN_SIDE_OFFLINE)
    expect(disabled(SCORE_AGAINST_TBD)).equals(false)
  })

  it('opens at once a game named on the server since its copy was stored, saving nothing (U5)', async () => {
    const held = client(undefined, { ...gameFixture })
    const events = await gate({ client: held.client, socket: new FakeSocket() })
    await settle(0)
    expect(events).deep.equals(['filled'])
    expect(held.calls).deep.equals(['game g1'])
  })

  it('reads the game once for each change notice of it and each resync, and follows it (U5)', async () => {
    const held = client()
    let server: GameDetail | undefined = bothOpen
    let reads = 0
    held.client.game = async () => {
      reads++
      if (server == null) throw new Error('offline')
      return server
    }
    const socket = new FakeSocket()
    const events = await gate({
      client: held.client,
      game: bothOpen,
      socket
    })
    expect(reads).equals(1)
    const both = title()
    expect(both.textContent).equals(BOTH_SIDES_TBD)
    // A failed read changes nothing, and other notices ask for none.
    server = undefined
    await socket.emit({ type: 'resync' })
    await socket.emit({ type: 'change', kind: 'lineups' })
    expect(reads).equals(2)
    expect(title()).equals(both)
    server = awayOpen
    await socket.emit({ type: 'change', kind: 'game' })
    expect(reads).equals(3)
    expect(title().textContent).equals(ONE_SIDE_TBD)
    expect(title()).not.equals(both)
    await frame()
    expect(wentOut(both)).equals(true)
    expect(cameIn(title())).equals(true)
    expect(events).deep.equals([])
    server = gameFixture
    await socket.emit({ type: 'resync' })
    await settle(0)
    expect(reads).equals(4)
    expect(events).deep.equals(['filled'])
    expect(held.saved).deep.equals([])
    // Leaving, it listens no more.
    expect(socket.listeners.size).equals(0)
  })

  it('takes its title and a refusal with it, leaving no copy of either to fade over what comes next (U2, U4)', async () => {
    const restore = preferMotion(false)
    try {
      let refuse = true
      const held = client(async () => {
        if (refuse) throw new HttpError('forbidden', 'Not yours to score')
      })
      await gate({ client: held.client })
      const alert = (): HTMLElement | null =>
        document.querySelector('[role="alert"]')
      await tap(button(SCORE_AGAINST_TBD))
      await settle(0)
      const refusal = alert()!
      expect(refusal.textContent).equals('Not yours to score')
      const words = title()
      refuse = false
      await tap(button(SCORE_AGAINST_TBD))
      await settle(600)
      expect(refusal.isConnected).equals(false)
      expect(leftNoCopy(refusal)).equals(true)
      await unmount()
      expect(leftNoCopy(words)).equals(true)
    } finally {
      restore()
    }
  })

  it('drops an answer that comes after a later one (U5)', async () => {
    const held = client()
    const answers: Array<(game: GameDetail) => void> = []
    held.client.game = async () =>
      await new Promise(resolve => {
        answers.push(resolve)
      })
    const socket = new FakeSocket()
    await gate({ client: held.client, game: bothOpen, socket })
    await socket.emit({ type: 'resync' })
    await act(async () => {
      answers[1](awayOpen)
    })
    await act(async () => {
      answers[0](bothOpen)
    })
    expect(title().textContent).equals(ONE_SIDE_TBD)
  })

  for (const refused of [false, true])
    it(`waits for the write with a notice heard during it, ${refused ? 'refused' : 'saved'}, and leaves once (U5)`, async () => {
      let finish: (() => void) | undefined
      const held = client(async () => {
        await new Promise<void>((resolve, reject) => {
          finish = () => {
            if (refused) reject(new Error('Named meanwhile'))
            else resolve()
          }
        })
      })
      const socket = new FakeSocket()
      const events = await gate({ client: held.client, socket })
      await tap(button(SCORE_AGAINST_TBD))
      await settle(0)
      // The fake server's game is filled from the save on.
      await socket.emit({ type: 'change', kind: 'game' })
      expect(up()).equals(true)
      expect(events).deep.equals([])
      await act(async () => {
        finish!()
      })
      await settle(20)
      expect(text()).not.includes('Named meanwhile')
      expect(events).deep.equals(['filled'])
    })

  it('listens no more once unmounted (U5)', async () => {
    const socket = new FakeSocket()
    await gate({ client: client().client, socket })
    expect(socket.listeners.size).equals(1)
    await unmount()
    expect(socket.listeners.size).equals(0)
  })

  it('saves nothing when no lineup is given, and opens the game again', async () => {
    const held = client()
    const given: Array<string | null> = []
    const events = await gate({
      client: held.client,
      purpose: 'lineup',
      lineup: async (_base, game) => {
        given.push(game.awayTeamId)
        return undefined
      }
    })
    await press(LINEUP_AGAINST_TBD)
    await settle(0)
    expect(given).deep.equals([null])
    expect(held.saved).deep.equals([])
    expect(events).deep.equals(['filled'])
  })

  it('is not up over another screen while its own is not on show', async () => {
    await mount(
      <SceneShownProvider value={false}>
        <OpenSideGate
          client={client().client}
          game={awayOpen}
          purpose="score"
          onFilled={() => undefined}
          onCancel={() => undefined}
        />
      </SceneShownProvider>
    )
    expect(card()).equals(null)
  })

  for (const reduced of [false, true])
    it(`${reduced ? 'fades' : 'slides'} with Reduce Motion ${reduced ? 'on' : 'off'}, and says when it has gone (U6)`, async () => {
      const restore = preferMotion(reduced)
      try {
        let gone = 0
        const sheet = (visible: boolean): React.ReactElement => (
          <Sheet
            visible={visible}
            onClose={() => undefined}
            onDismiss={() => gone++}
            closeLabel="Close"
            testID="openSideGate"
          >
            {null}
          </Sheet>
        )
        function Shown(): React.ReactElement {
          const [visible, setVisible] = React.useState(true)
          hide = () => {
            setVisible(false)
          }
          return sheet(visible)
        }
        let hide: () => void = () => undefined
        await mount(<Shown />)
        await animationsEnd()
        await act(async () => {
          hide()
        })
        expect(gone).equals(0)
        await animationsEnd()
        expect(gone).equals(1)
      } finally {
        restore()
      }
    })
})
