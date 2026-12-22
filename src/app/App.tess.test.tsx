import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { LayoutAnimationConfig } from 'react-native-reanimated'

import {
  asSessionUser,
  type DivisionSummary,
  type Health,
  TeamStationClient,
  type TeamSummary,
  type TessMessage,
  type TessScreen
} from '../common/api'
import { asGroupDetail } from '../common/publicGroups'
import { BASEBALL_STAT_FLAGS } from '../common/statFlags'
import { userIdOfGumbo } from '../common/userId'
import { confirmedChatAgeHooks } from '../test/chatAgeTesting'
import { fakeSockets } from '../test/fakeScoreboardSocket'
import { FakeSearchServer } from '../test/fakeSearchSocket'
import { fill, mount, press, settle, unmount } from '../test/gameFormDom'
import { pageOf, pageOfGames } from '../test/pageOf'
import { steadily } from '../test/steadyClock'
import { windowSize } from '../test/tessTestKit'
import { App, screenTitle } from './App'
import { ChatListNavigationCapture } from './chat/chatWorkspaceModel'
import { currentRoute, showRoute } from './navigation/useAddressBar'
import { gameFixture } from './scoring/isUnscoredGame.test'
import webMusic from './walkup/walkUpMusic'

/**
 * Settles until `done` holds, up to five seconds: a browser Back is a
 * `popstate` the page hears when the event loop gets to it, which a busy
 * machine can delay well past any fixed pause.
 */
async function settleUntil(done: () => boolean): Promise<void> {
  for (let waited = 0; waited < 5000 && !done(); waited += 50) await settle(50)
}

const RUTH = asSessionUser({
  id: userIdOfGumbo(101),
  displayName: 'Babe Ruth',
  isAdmin: false
})

const health = (tess?: boolean): Health => ({
  status: 'ok',
  version: '1',
  database: 'ok',
  migrations: 1,
  dictation: false,
  dictationModels: [],
  ...(tess == null ? {} : { tess })
})

/** Tess's last answer, carrying the links a test follows. */
const answer = (text: string): TessMessage => ({
  id: 'm2',
  role: 'assistant',
  text,
  attachments: [],
  changes: [],
  createdAt: '2027-04-03T12:00:00Z'
})

const LINKS = [
  '[Your account](/account)',
  '[DJ](/games/g1/dj)',
  '[Settings](/account "path")'
].join(' ')

const button = (label: string): HTMLElement | null =>
  document.querySelector(`[role="button"][aria-label="${label}"]`)
const byTestId = (id: string): HTMLElement | null =>
  document.querySelector(`[data-testid="${id}"]`)
const link = (text: string): HTMLElement => {
  const found = [
    ...document.querySelectorAll<HTMLElement>('[role="link"]')
  ].find(node => node.textContent === text)
  if (found == null) throw new Error(`No link ${text}`)
  return found
}
const tap = async (node: HTMLElement): Promise<void> => {
  await act(async () => {
    node.click()
  })
  await settle(60)
}
/** The breakpoint the screen on show laid out at. */
const breakpoint = (): string | null =>
  document
    .querySelector('[data-breakpoint]')
    ?.getAttribute('data-breakpoint') ?? null

describe("Tess in the app's shell", () => {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  let originals: PropertyDescriptorMap
  let healthAnswers: Array<Health | Error>
  let signedIn: boolean
  let sent: Array<{ text: string; screen?: TessScreen }>
  let restoreWindow: (() => Promise<void>) | undefined
  let sockets: ReturnType<typeof fakeSockets>
  const originalSocket = globalThis.WebSocket
  const dj = webMusic.djSupported

  beforeEach(() => {
    const api = TeamStationClient.prototype
    originals = Object.getOwnPropertyDescriptors(api)
    healthAnswers = [health(true)]
    signedIn = true
    sent = []
    sockets = fakeSockets()
    globalThis.WebSocket = sockets.Impl as unknown as typeof WebSocket
    Object.defineProperty(globalThis, 'location', {
      configurable: true,
      value: window.location
    })
    api.health = async () => {
      const next =
        healthAnswers.length > 1 ? healthAnswers.shift()! : healthAnswers[0]
      if (next instanceof Error) throw next
      return next
    }
    api.whoAmI = async () => (signedIn ? RUTH : null)
    api.signOut = async () => {
      signedIn = false
    }
    api.myRoles = async () => ({ teams: {}, guardianOf: [] })
    api.umpireLeagues = async () => []
    api.hasNotifications = async () => false
    api.teams = async () => []
    api.home = async () => ({ teams: [], divisions: [], leagues: [] })
    api.divisions = async () => []
    api.ownGroups = async () => []
    api.follows = async () => []
    api.guardedPlayers = async () => []
    api.recentGame = async () => null
    api.liveNow = async () => []
    api.gamesPage = async () => pageOf([])
    api.roster = async () => []
    api.defaultLineup = async () => ({
      lineup: null,
      fromGameId: null,
      setAt: null
    })
    api.gameEvents = async () => ({ plays: [], currentPlay: null })
    api.serverTime = async () => Date.now()
    api.highlights = async () => ({
      withheld: null,
      droppedCount: 0,
      highlights: []
    })
    api.game = async () => ({
      ...gameFixture,
      videos: [],
      nonMemberView: false,
      canScore: true,
      scoreboard: { open: true, mayOverride: true }
    })
    api.gameScheduling = async () => {
      throw new Error('not a scheduler')
    }
    api.tess = async () => ({
      available: true,
      messages: [
        {
          id: 'm1',
          role: 'user',
          text: 'Where is my account?',
          attachments: [],
          changes: [],
          createdAt: '2027-04-03T11:59:00Z'
        },
        answer(LINKS)
      ],
      contextTokens: 0
    })
    api.streamTessMessage = async (text, options) => {
      sent.push({ text, screen: options.screen })
      return [
        {
          id: `u${sent.length}`,
          role: 'user',
          text,
          attachments: [],
          changes: [],
          createdAt: '2027-04-03T12:01:00Z'
        }
      ]
    }
  })
  afterEach(async () => {
    await unmount()
    window.localStorage.removeItem('tess.columnWidth')
    await restoreWindow?.()
    restoreWindow = undefined
    webMusic.djSupported = dj
    Object.defineProperties(TeamStationClient.prototype, originals)
    globalThis.WebSocket = originalSocket
    delete (globalThis as { location?: unknown }).location
  })

  const open = async (
    width: number,
    route: Parameters<typeof showRoute>[0] = { name: 'home' }
  ): Promise<void> => {
    restoreWindow = (await windowSize(width, 900)).restore
    showRoute(route, true)
    // The Search tab's socket goes to a stand-in that answers nothing.
    await mount(
      <App
        initialToken="token-one"
        searchSocketFactory={new FakeSearchServer().factory}
      />
    )
    await settle(60)
  }
  const markMenu = 'TeamStation menu'
  const openTess = async (): Promise<void> => {
    if (byTestId('navigation-sidebar') == null) {
      await tap(button(markMenu)!)
      await settle(30)
    }
    await tap(button('Ask Tess')!)
    await settle(60)
  }
  /** Whether the mark's menu has her row. It always has About. */
  const offersTess = async (): Promise<boolean> => {
    if (byTestId('navigation-sidebar') != null)
      return button('Ask Tess') != null
    await tap(button(markMenu)!)
    await settle(30)
    const offered = button('Ask Tess') != null
    await tap(button('Close menu')!)
    await settle(30)
    return offered
  }
  /** Only a tab root has the mark, so she opens there and the app moves on. */
  const openOver = async (
    route: Parameters<typeof showRoute>[0]
  ): Promise<void> => {
    await open(1280)
    await openTess()
    await act(async () => {
      showRoute(route)
      window.dispatchEvent(
        new window.PopStateEvent('popstate', { state: window.history.state })
      )
    })
    await settle(100)
  }

  describe('availability', () => {
    it('offers no Tess while health fails, and offers her once the network is back and a retry says tess: true', async () => {
      healthAnswers = [new Error('offline'), health(true)]
      await open(1280)
      expect(await offersTess(), 'not while health fails').equals(false)
      await settle(100)
      expect(await offersTess(), 'nothing on a timer').equals(false)
      await act(async () => {
        window.dispatchEvent(new window.Event('online'))
      })
      await settle(30)
      expect(await offersTess(), 'after the retry').equals(true)
    })

    it('offers no Tess when the server says tess: false, or says nothing', async () => {
      for (const answered of [health(false), health()]) {
        healthAnswers = [answered]
        await open(1280)
        expect(await offersTess(), JSON.stringify(answered)).equals(false)
        await unmount()
        await restoreWindow?.()
        restoreWindow = undefined
      }
    })

    it('takes the menu and the chat away on sign-out', async () => {
      await openOver({ name: 'account' })
      expect(byTestId('Tess column')).not.equals(null)
      await press('Sign out')
      await settle(100)
      expect(button(markMenu)).equals(null)
      expect(byTestId('Tess chat')).equals(null)
      expect(byTestId('navigation-sidebar')).equals(null)
    })

    it('has no sidebar on signed-out sign-in or public discovery at wide widths', async () => {
      signedIn = false
      await open(1440, { name: 'signIn' })
      expect(byTestId('navigation-sidebar')).equals(null)
      await unmount()
      await restoreWindow?.()
      restoreWindow = undefined
      await open(1440, { name: 'discover' })
      expect(byTestId('navigation-sidebar')).equals(null)
      expect(button('Ask Tess')).equals(null)
    })
  })

  it("subscribes Tess's topic on the person's socket, and reads her answer on its notice", async () => {
    const api = TeamStationClient.prototype
    const load = api.tess.bind(api)
    let loads = 0
    // She is still answering when the chat opens, and done on the next read.
    api.tess = async () => {
      loads += 1
      return { ...(await load()), answering: loads === 1 }
    }
    await open(1280)
    // The chat is a layer beside the pane, not inside it: the person's
    // topics must reach it too.
    for (const socket of sockets.sockets)
      await act(async () => {
        socket.open()
      })
    await openTess()
    expect(loads, 'read once on opening').equals(1)
    const subscribed = sockets.sockets.flatMap(socket =>
      (socket.messages() as Array<Record<string, unknown>>)
        .filter(frame => frame.type === 'subscribe' && frame.topic === 'tess')
        .map(frame => ({ socket, id: frame.id }))
    )
    expect(subscribed, 'the tess topic').length(1)
    const [{ socket, id }] = subscribed
    await act(async () => {
      socket.receive({ type: 'subscribed', topic: 'tess', id })
    })
    await settle(30)
    expect(loads, 'a first subscribe reads nothing more').equals(1)
    await act(async () => {
      socket.receive({ type: 'userChanged', topic: 'tess' })
    })
    await settle(60)
    expect(loads, 'her notice reads the conversation').equals(2)
    await settle(200)
    expect(loads, 'done: nothing more, and no timer').equals(2)
  })

  describe('narrow, at 1024', () => {
    it('covers the app with the chat; a link closes it and goes there', async () => {
      await open(1024)
      expect(byTestId('Tess chat'), 'closed').equals(null)
      await openTess()
      expect(byTestId('Tess layer')).not.equals(null)
      expect(byTestId('Tess column')).equals(null)
      expect(byTestId('Tess chat')).not.equals(null)
      expect(byTestId('Tess divider'), 'no divider over the app').equals(null)
      await tap(link('Your account'))
      expect(byTestId('Tess chat'), 'closed by the link').equals(null)
      expect(currentRoute().name).equals('account')
      // Reopened from home, where the mark is, it is the same conversation,
      // and a way bubble goes too.
      await act(async () => {
        window.history.back()
      })
      await settleUntil(() => currentRoute().name === 'home')
      await openTess()
      await tap(
        document.querySelector<HTMLElement>(
          '[role="link"][aria-label="Go to Settings"]'
        )!
      )
      expect(byTestId('Tess chat')).equals(null)
      expect(currentRoute().name).equals('account')
    })

    it('hides the app beneath from screen readers, the keyboard and the pointer, and the floating destinations with it', async () => {
      await open(390)
      const pane = (): HTMLElement =>
        document.querySelector<HTMLElement>('[data-breakpoint]')!
      const covered = (): HTMLElement | null =>
        pane().closest<HTMLElement>('[aria-hidden="true"]')
      // The phone's floating destinations, outside the pane.
      const destinations = (): Element | null =>
        [...document.querySelectorAll('[role="tablist"]')].find(
          node => !pane().parentElement!.contains(node)
        ) ?? null
      expect(covered()).equals(null)
      expect(destinations(), 'the floating destinations').not.equals(null)
      await openTess()
      const layer = byTestId('Tess layer')!
      expect(layer.getAttribute('aria-modal')).equals('true')
      expect(covered(), 'the pane is hidden').not.equals(null)
      expect(covered()!.hasAttribute('inert')).equals(true)
      expect(covered()!.contains(layer)).equals(false)
      expect(destinations()).equals(null)
      // Nothing in the chat is hidden or inert.
      expect(layer.closest('[aria-hidden="true"], [inert]')).equals(null)

      await tap(button('Close Tess')!)
      expect(covered()).equals(null)
      expect(pane().closest('[inert]'), 'the pane takes focus again').equals(
        null
      )
      expect(destinations()).not.equals(null)
    })

    it('plays no exit of what her chat holds as it closes, and only then', async () => {
      const panel = LayoutAnimationConfig.prototype
      // eslint-disable-next-line @typescript-eslint/unbound-method -- Put back below.
      const skip = panel.setShouldAnimateExiting
      const skipped: Array<string | undefined> = []
      panel.setShouldAnimateExiting = function () {
        const view = this._childInstance as unknown as HTMLElement | null
        if (this.props.skipExiting === true)
          skipped.push(view?.dataset.testid ?? 'no view')
        skip.call(this)
      }
      try {
        await open(1024)
        await openTess()
        await fill('Ask Tess', 'Where are my team settings?')
        await press('Send')
        await settle(60)
        expect(skipped).deep.equals([])
        await tap(button('Close Tess')!)
        expect(byTestId('Tess layer')).equals(null)
        expect(skipped).deep.equals(['Tess layer'])
      } finally {
        panel.setShouldAnimateExiting = skip
      }
    })

    it('takes the keyboard to her field when she opens', async () => {
      await open(1024)
      await openTess()
      expect(document.activeElement?.getAttribute('aria-label')).equals(
        'Ask Tess'
      )
    })

    it('sends no screen with a message', async () => {
      await open(1024)
      await openTess()
      await fill('Ask Tess', 'Where are my team settings?')
      await press('Send')
      await settle(60)
      expect(sent).deep.equals([
        { text: 'Where are my team settings?', screen: undefined }
      ])
    })

    it("closes on the browser's Back, leaving the route and the history as they were", async () => {
      // Over a pushed screen only by narrowing: the mark isn't on that screen.
      await open(1280)
      await openTess()
      await press('Account, Babe Ruth')
      await settle(30)
      await settle(60)
      expect(currentRoute().name).equals('account')
      const index = window.history.state?.tsRouteIndex as number
      // open's restore puts the document's own box back after the test.
      await windowSize(1024, 900)
      await settle(60)
      expect(byTestId('Tess layer')).not.equals(null)
      await act(async () => {
        window.history.back()
      })
      await settleUntil(() => byTestId('Tess chat') == null)
      expect(byTestId('Tess chat'), 'Back closed the chat').equals(null)
      expect(currentRoute().name).equals('account')
      expect(window.history.state?.tsRouteIndex).equals(index)
      // Closed, Back is the page's again.
      await act(async () => {
        window.history.back()
      })
      await settleUntil(() => currentRoute().name === 'home')
      expect(currentRoute().name).equals('home')
    })
  })

  it('adds a step for a link to a practice game, which opens its setup', async () => {
    TeamStationClient.prototype.tess = async () => ({
      available: true,
      messages: [answer('[Practice game](/practice-scoring/game)')],
      contextTokens: 0
    })
    await open(1280)
    await openTess()
    await press('Account, Babe Ruth')
    await settle(90)
    expect(currentRoute().name).equals('account')
    const index = window.history.state?.tsRouteIndex as number
    expect(index).greaterThan(0)
    await tap(link('Practice game'))
    await settle(60)
    expect(currentRoute().name).equals('practiceSetup')
    expect(window.history.state?.tsRouteIndex).equals(index + 1)
    await act(async () => {
      window.history.back()
    })
    await settleUntil(() => currentRoute().name === 'account')
    expect(currentRoute().name).equals('account')
    expect(window.history.state?.tsRouteIndex).equals(index)
  })

  describe('leaving an open chat by a link', () => {
    /**
     * An open chat with a reader that keeps its position when asked: each
     * navigation waits on `kept` until the test releases it.
     */
    const withChatReader = async (
      run: (held: { asked: () => number; release: () => void }) => Promise<void>
    ): Promise<void> => {
      const capture = ChatListNavigationCapture.prototype
      const saved = Object.getOwnPropertyDescriptors(capture)
      let asked = 0
      let release = (): void => {}
      capture.hasReader = () => true
      capture.navigate = async (change: () => void): Promise<void> => {
        asked += 1
        await new Promise<void>(resolve => {
          release = resolve
        })
        change()
      }
      try {
        await run({
          asked: () => asked,
          release: () => {
            release()
          }
        })
      } finally {
        Object.defineProperties(capture, saved)
      }
    }

    it('keeps the chat’s place before a narrow link closes Tess and goes there', async () => {
      await withChatReader(async held => {
        await open(1024)
        await openTess()
        await tap(link('Your account'))
        expect(held.asked(), 'the chat was asked to keep its place').equals(1)
        expect(currentRoute().name, 'not before it has').equals('home')
        expect(byTestId('Tess chat'), 'still open meanwhile').not.equals(null)
        await act(async () => {
          held.release()
        })
        await settle(60)
        expect(currentRoute().name).equals('account')
        expect(byTestId('Tess chat'), 'closed by the link').equals(null)
      })
    })

    it('keeps the chat’s place before a wide link moves the pane', async () => {
      await withChatReader(async held => {
        await open(1025)
        await openTess()
        await tap(link('Your account'))
        expect(held.asked()).equals(1)
        expect(currentRoute().name).equals('home')
        await act(async () => {
          held.release()
        })
        await settle(60)
        expect(currentRoute().name).equals('account')
        expect(byTestId('Tess chat'), 'the column stays').not.equals(null)
      })
    })
  })

  describe('wide, at 1025 and up', () => {
    it('leaves the pane beside the column as it is on a wide window', async () => {
      await open(1280)
      await openTess()
      expect(byTestId('Tess column')!.getAttribute('aria-modal')).not.equals(
        'true'
      )
      expect(
        document
          .querySelector('[data-breakpoint]')!
          .closest('[aria-hidden="true"], [inert]')
      ).equals(null)
    })

    it('puts the chat in a column beside the pane, which lays out at its own width', async () => {
      await open(1280)
      expect(breakpoint(), 'closed: the 1024-point content pane').equals(
        'desktop'
      )
      expect(byTestId('Tess column')).equals(null)
      await openTess()
      expect(byTestId('Tess column')).not.equals(null)
      expect(byTestId('Tess layer')).equals(null)
      expect(breakpoint(), 'open: the 624-point pane').equals('tablet')
      expect(document.activeElement?.getAttribute('aria-label')).equals(
        'Ask Tess'
      )
      // The open panel owns its Close action; the launcher is hidden.
      expect(await offersTess()).equals(false)
      // Her own Close closes it again, and the pane is the window.
      await tap(button('Close Tess')!)
      expect(await offersTess()).equals(true)
      expect(byTestId('Tess column')).equals(null)
      expect(breakpoint()).equals('desktop')
    })

    it('resizes the column and the pane beside it from the divider, and keeps the width', async () => {
      await open(1280)
      await openTess()
      const column = (): HTMLElement => byTestId('Tess column')!
      const divider = (): HTMLElement => byTestId('Tess divider')!
      const drag = async (from: number, to: number): Promise<void> => {
        await act(async () => {
          divider().dispatchEvent(
            new window.MouseEvent('pointerdown', {
              bubbles: true,
              cancelable: true,
              clientX: from
            })
          )
          window.dispatchEvent(
            new window.MouseEvent('pointerup', { bubbles: true, clientX: to })
          )
        })
        await settle(60)
      }
      expect(column().style.width).equals('400px')
      expect(divider().getAttribute('aria-valuenow')).equals('400')
      expect(breakpoint(), 'a 624-point pane').equals('tablet')
      // As far as it goes: the pane keeps 520 points.
      await drag(400, -300)
      expect(column().style.width).equals('504px')
      expect(breakpoint(), 'a 520-point pane').equals('phone')
      await act(async () => {
        divider().dispatchEvent(
          new window.KeyboardEvent('keydown', {
            key: 'ArrowRight',
            bubbles: true,
            cancelable: true
          })
        )
      })
      await settle(60)
      expect(column().style.width).equals('488px')
      await drag(488, 876)
      expect(column().style.width).equals('320px')
      expect(breakpoint(), 'a 704-point pane').equals('tablet')
      expect(window.localStorage.getItem('tess.columnWidth')).equals('320')
      // Closed and opened again, the column is as wide as it was left.
      await tap(button('Close Tess')!)
      await openTess()
      expect(column().style.width).equals('320px')
    })

    it('navigates the pane from a link and keeps the chat open', async () => {
      await open(1025)
      await openTess()
      await tap(link('Your account'))
      expect(currentRoute().name).equals('account')
      expect(byTestId('Tess column')).not.equals(null)
      expect(byTestId('Tess chat')).not.equals(null)
    })

    it(
      'closes a chart open over the pane when a link goes somewhere',
      steadily(async () => {
        TeamStationClient.prototype.tess = async () => ({
          available: true,
          messages: [
            { ...answer(LINKS), id: 'm1' },
            { ...answer('<svg viewBox="0 0 10 10"><rect width="4" /></svg>') }
          ],
          contextTokens: 0
        })
        /**
         * Follows a link: the viewer takes no touches from then on, and is gone
         * once it has moved away.
         */
        const leavesFor = async (node: HTMLElement): Promise<void> => {
          const frame = byTestId('Tess overlay frame')!
          expect(frame.style.pointerEvents).equals('auto')
          await act(async () => {
            node.click()
          })
          expect(document.contains(frame), 'it moves away').equals(true)
          expect(frame.style.pointerEvents).equals('none')
          expect(frame.getAttribute('aria-hidden')).equals('true')
          // Half of the 120 ms it takes to fade: this page asks for less motion.
          await settle(60)
          expect(document.contains(frame), 'on its way').equals(true)
          expect(Number(frame.style.opacity), 'on its way')
            .greaterThan(0)
            .and.lessThan(1)
          await settleUntil(() => byTestId('Tess overlay') == null)
          expect(byTestId('Tess overlay'), 'the viewer gave way').equals(null)
          expect(byTestId('Tess rich viewer')).equals(null)
        }
        await open(1280)
        await openTess()
        await tap(button('Open full screen')!)
        const overlay = byTestId('Tess overlay')!
        expect(
          overlay.querySelector('[data-testid="Tess rich viewer"]')
        ).not.equals(null)
        await leavesFor(link('Your account'))
        expect(currentRoute().name).equals('account')
        expect(byTestId('Tess chat')).not.equals(null)
        // The chart opens again from its card, and a way bubble closes it too.
        await tap(button('Open full screen')!)
        expect(byTestId('Tess overlay')).not.equals(null)
        await leavesFor(
          document.querySelector<HTMLElement>(
            '[role="link"][aria-label="Go to Settings"]'
          )!
        )
      })
    )

    it("sends the pane's screen and the steps that led there", async () => {
      await openOver({ name: 'account' })
      await fill('Ask Tess', 'What is on this page?')
      await press('Send')
      await settle(60)
      expect(sent).deep.equals([
        {
          text: 'What is on this page?',
          screen: {
            path: '/account',
            title: 'Account',
            stack: [{ path: '/', title: 'Your Home' }]
          }
        }
      ])
      await act(async () => {
        window.history.back()
      })
      await settle(100)
      expect(currentRoute().name).equals('home')
      await fill('Ask Tess', 'And here?')
      await press('Send')
      await settle(60)
      expect(sent[1].screen).deep.equals({
        path: '/',
        title: 'Your Home',
        stack: []
      })
    })

    it('names a team reached by its address by the name its page loads', async () => {
      const api = TeamStationClient.prototype
      api.group = async () =>
        asGroupDetail({
          nonMemberView: false,
          group: {
            kind: 'team',
            id: 't1',
            name: 'Demo Hawks',
            imageUrl: null,
            locality: null
          },
          parents: [],
          children: [],
          participatingDivisions: [],
          competingTeams: [],
          games: [],
          staff: [],
          canViewPrivate: false,
          canManage: false
        })
      api.gameProposals = async () => []
      api.teamGamesPage = async (_id, query) => pageOfGames([], query)
      api.teamStatsTable = async () => ({
        lines: [],
        statFlags: BASEBALL_STAT_FLAGS
      })
      api.teamPitchingStatsTable = async () => ({
        lines: [],
        statFlags: BASEBALL_STAT_FLAGS
      })
      await openOver({ name: 'team', teamId: 't1', tab: 'schedule' })
      await fill('Ask Tess', 'What is on this page?')
      await press('Send')
      await settle(60)
      expect(sent[0].screen).deep.equals({
        path: '/teams/t1?tab=schedule',
        title: 'Demo Hawks',
        stack: [{ path: '/', title: 'Your Home' }]
      })
    })

    it('follows the window across 1024 with the conversation kept', async () => {
      await open(1280)
      await openTess()
      await windowSize(1024, 900)
      await settle(60)
      expect(byTestId('Tess layer'), 'full screen at 1024').not.equals(null)
      expect(byTestId('Tess column')).equals(null)
      await windowSize(1280, 900)
      await settle(60)
      expect(byTestId('Tess column'), 'the split again').not.equals(null)
      expect(link('Your account')).not.equals(null)
      await windowSize(1024, 900)
      await settle(60)
      await tap(button('Close Tess')!)
      expect(byTestId('Tess chat')).equals(null)
      expect(byTestId('Tess layer')).equals(null)
    })

    it('keeps the chat itself across 1024: a reply on its way, the draft and its files', async () => {
      const api = TeamStationClient.prototype
      const load = api.tess.bind(api)
      let loads = 0
      api.tess = async () => {
        loads += 1
        return await load()
      }
      let reply: (messages: TessMessage[]) => void = () => undefined
      api.streamTessMessage = async text => {
        sent.push({ text })
        return await new Promise<TessMessage[]>(resolve => {
          reply = resolve
        })
      }
      api.uploadTessAttachment = async file => ({
        id: '00000000-0000-4000-8000-000000000001',
        name: file.name,
        kind: 'csv'
      })
      await open(1280)
      await openTess()
      const chat = byTestId('Tess chat')
      await fill('Ask Tess', 'Where is the schedule?')
      await press('Send')
      await settle(60)
      expect(byTestId('Tess thinking'), 'a reply on its way').not.equals(null)
      // The next message, written while Tess answers: a file and a draft.
      await tap(button('Attach a file')!)
      await act(async () => {
        const drop = new window.Event('drop', {
          bubbles: true,
          cancelable: true
        })
        Object.defineProperty(drop, 'dataTransfer', {
          value: {
            files: [
              new window.File(['a,b\n'], 'runs.csv', { type: 'text/csv' })
            ]
          }
        })
        byTestId('Tess drop zone')!.dispatchEvent(drop)
      })
      await settle(60)
      await fill('Ask Tess', 'And chart these')
      const field = (): HTMLTextAreaElement =>
        document.querySelector('textarea[aria-label="Ask Tess"]')!
      const chips = (): string[] =>
        [...document.querySelectorAll('[data-testid="Tess attachment"]')].map(
          chip => chip.textContent ?? ''
        )
      expect(chips()).deep.equals(['attach_fileruns.csvclose'])

      for (const [width, shown] of [
        [1024, 'Tess layer'],
        [1280, 'Tess column'],
        [800, 'Tess layer']
      ] as const) {
        await windowSize(width, 900)
        await settle(60)
        expect(byTestId(shown), `${width}`).not.equals(null)
        expect(byTestId('Tess chat'), `the same chat at ${width}`).equals(chat)
        expect(byTestId('Tess thinking'), `${width}`).not.equals(null)
        expect(field().value, `${width}`).equals('And chart these')
        expect(chips(), `${width}`).deep.equals(['attach_fileruns.csvclose'])
      }
      expect(loads, 'the conversation was read once').equals(1)
      await act(async () => {
        reply([
          {
            id: 'u1',
            role: 'user',
            text: 'Where is the schedule?',
            attachments: [],
            changes: [],
            createdAt: '2027-04-03T12:01:00Z'
          },
          answer('[Schedule](/teams/t1?tab=schedule)')
        ])
      })
      await settle(60)
      expect(byTestId('Tess thinking')).equals(null)
      expect(link('Schedule')).not.equals(null)
      expect(field().value).equals('And chart these')
    })
  })

  it('names each screen for Tess by its title, or by what it shows', () => {
    // Only the names are read.
    const divisionName = { id: 's1', name: 'Demo Regular' }
    const teamName = { id: 't1', name: 'Demo Hawks' }
    const division = divisionName as unknown as DivisionSummary
    const team = teamName as unknown as TeamSummary
    const unnamed = { id: 't1', name: '' } as unknown as TeamSummary
    expect([
      screenTitle('home', undefined),
      screenTitle('videos', undefined),
      screenTitle('schedule', undefined),
      screenTitle('search', undefined),
      screenTitle('home', { name: 'account' }),
      screenTitle('home', { name: 'team', team }),
      screenTitle('home', { name: 'division', division }),
      screenTitle('home', {
        name: 'game',
        gameId: 'g1',
        title: 'Hawks at Eagles'
      }),
      screenTitle('home', {
        name: 'player',
        userId: 'u1',
        title: 'Mike Trout'
      }),
      screenTitle('home', { name: 'notifications' }),
      screenTitle('home', { name: 'notification', id: 'n1' }),
      screenTitle('home', { name: 'gameReplay', gameId: 'g1' }),
      // A team reached by its address: its loaded name, else the route's.
      screenTitle(
        'home',
        { name: 'team', team: unnamed },
        new Map([['t1', 'Demo Hawks']])
      ),
      screenTitle('home', { name: 'team', team: unnamed }),
      screenTitle('home', { name: 'game', gameId: 'g1', title: '' }),
      screenTitle('home', {
        name: 'person',
        kind: 'team',
        id: 't1',
        userId: 'u1',
        title: 'x'.repeat(300)
      }).length
    ]).deep.equals([
      'Your Home',
      'Videos',
      'Schedule',
      'Search',
      'Account',
      'Demo Hawks',
      'Demo Regular',
      'Hawks at Eagles',
      'Mike Trout',
      'Notifications',
      'Notifications',
      'gameReplay',
      'Demo Hawks',
      'team',
      'game',
      200
    ])
  })

  it("names Notifications once at its top, and keeps a single notice's header", async () => {
    const api = TeamStationClient.prototype
    api.notifications = async () => ({
      items: [],
      hasPending: false,
      nextCursor: null
    })
    api.notification = async () => await new Promise(() => undefined)
    api.viewNotification = async () => undefined
    const titles = (): string[] =>
      [...document.querySelectorAll<HTMLElement>('body *')]
        .filter(
          node =>
            node.childElementCount === 0 && node.textContent === 'Notifications'
        )
        .map(node =>
          node.closest('#headerHandoff') != null
            ? 'hand-off'
            : node.getAttribute('role') === 'heading'
              ? 'page'
              : 'header'
        )
        .sort((a, b) => a.localeCompare(b))
    showRoute({ name: 'notifications' }, true)
    await mount(<App />)
    await settle(100)
    // The header's own copy is drawn, transparent until the page scrolls.
    expect(titles()).deep.equals(['hand-off', 'page'])
    expect(
      getComputedStyle(document.querySelector('#headerHandoff')!).opacity
    ).equals('0')
    await unmount()
    showRoute({ name: 'notification', id: 'n1' }, true)
    await mount(<App />)
    await settle(100)
    expect(titles()).deep.equals(['header'])
  })

  describe('screens that take the whole window', () => {
    it('hides the column while scoring, and brings it back on leaving', async () => {
      await openOver({ name: 'game', gameId: 'g1' })
      expect(byTestId('Tess column')).not.equals(null)
      await press('Score')
      await press('Full game scoring')
      await settle(100)
      expect(currentRoute().name).equals('scoreGame')
      expect(byTestId('Tess column'), 'scoring has the window').equals(null)
      expect(breakpoint()).not.equals('tablet')
      await act(async () => {
        window.history.back()
      })
      await settleUntil(() => currentRoute().name === 'scoreOptions')
      expect(currentRoute().name).equals('scoreOptions')
      expect(byTestId('Tess column'), 'back on leaving').not.equals(null)
    })

    it('draws no full-screen chat over scoring at 1024, and leaves its Back to scoring', async () => {
      await openOver({ name: 'game', gameId: 'g1' })
      await press('Score')
      await press('Full game scoring')
      await settle(100)
      await windowSize(1024, 900)
      await settle(60)
      expect(currentRoute().name).equals('scoreGame')
      expect(byTestId('Tess chat'), 'none over scoring').equals(null)
      expect(byTestId('Tess layer')).equals(null)
      // Scoring's own guard still answers Back: it saves and returns to the
      // scoring choices, rather than Tess's closing a chat nobody can see.
      await act(async () => {
        window.history.back()
      })
      await settle(200)
      expect(currentRoute().name).equals('scoreOptions')
      expect(byTestId('Tess layer'), 'the chat was kept open').not.equals(null)
    })

    it('leaves the focus alone when her column comes back after scoring', async () => {
      await openOver({ name: 'game', gameId: 'g1' })
      await press('Score')
      await press('Full game scoring')
      await settle(100)
      expect(byTestId('Tess column')).equals(null)
      await act(async () => {
        ;(document.activeElement as HTMLElement | null)?.blur()
      })
      await act(async () => {
        window.history.back()
      })
      await settleUntil(() => byTestId('Tess column') != null)
      expect(document.activeElement?.getAttribute('aria-label')).not.equals(
        'Ask Tess'
      )
    })

    it('hides the column on the scoreboard override, which keeps its header', async () => {
      await openOver({ name: 'game', gameId: 'g1' })
      await press('Score')
      await press('Scoreboard')
      await settle(100)
      expect(currentRoute().name).equals('scoreboardOverride')
      expect(byTestId('Tess column')).equals(null)
      expect(button('Account, Babe Ruth'), 'the header is there').not.equals(
        null
      )
    })

    it('hides the column on DJ Game where the phone can DJ', async () => {
      webMusic.djSupported = true
      await open(1280)
      await openTess()
      await tap(link('DJ'))
      expect(currentRoute().name).equals('djGame')
      expect(byTestId('Tess column')).equals(null)
    })

    it("keeps the column on DJ Game's address where it shows the game", async () => {
      await open(1280)
      await openTess()
      await tap(link('DJ'))
      expect(currentRoute().name).equals('djGame')
      expect(byTestId('Tess column')).not.equals(null)
    })

    it('keeps Tess in the header on a pushed screen without a mark', async () => {
      await open(1280, { name: 'account' })
      expect(button(markMenu)).equals(null)
      expect(button('Ask Tess')).not.equals(null)
    })
  })
})
