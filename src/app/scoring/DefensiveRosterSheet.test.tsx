import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { rulesForGame } from '../../common/gameRules/forGame'
import { expectEases, layOutAll, pass } from '../../test/easedIn'
import {
  endModalAnimations,
  preferMotion,
  restoreMotion
} from '../../test/heldSheets'
import { scoringSession } from '../../test/scoringSession'
import { ipride } from '../../test/softballRules'
import { steadily } from '../../test/steadyClock'
import { ModalPresenceProvider } from '../components/modalPresence'
import { ThemeProvider } from '../theme/ThemeContext'
import { DefensiveRosterSheet } from './DefensiveRosterSheet'
import { gameFixture } from './isUnscoredGame.test'
import { POSITIONS } from './scoringTypes'
import { HeldSheet } from './useHeldSheet'

let root: Root | undefined
const node = (label: string): HTMLElement =>
  document.querySelector(`[aria-label="${label}"]`)!
async function click(label: string): Promise<void> {
  await act(async () => {
    node(label).click()
  })
  // A held sheet closed by this has gone.
  await pass(20)
}
async function mount(
  overrides: Partial<Parameters<typeof DefensiveRosterSheet>[0]> = {}
): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <DefensiveRosterSheet
          session={scoringSession(gameFixture)}
          side="home"
          position="P"
          onClose={() => undefined}
          onChoose={() => undefined}
          onRefresh={() => undefined}
          onAddPlayer={async () => undefined}
          onAddPlaceholders={async () => undefined}
          {...overrides}
        />
      </ThemeProvider>
    )
  })
}
async function drawHeld(child: React.ReactElement | null): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <ModalPresenceProvider>{child}</ModalPresenceProvider>
      </ThemeProvider>
    )
  })
}

describe('defensive roster sheet', function () {
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
  })
  for (const [position, title] of [
    ['P', 'pitcher'],
    ['C', 'catcher'],
    ['1B', 'first base'],
    ['2B', 'second base'],
    ['SS', 'shortstop'],
    ['3B', 'third base'],
    ['LF', 'left field'],
    ['CF', 'center field'],
    ['RF', 'right field']
  ] as const)
    it(`spells out ${position} in its assignment title`, async () => {
      await mount({ position })
      expect(document.body.textContent).includes(`Assign ${title}`)
    })
  const CARD =
    'Team pitches to itself. Runs count against the team, not a pitcher. Balls hit to the pitcher can only be recorded by dictation, and nobody gets credit.'
  it('offers the team at P above the bench, chosen and off as told', async () => {
    let chosen = 0
    const onChoose = (): void => {
      chosen += 1
    }
    await mount({ selfPitch: { chosen: false, onChoose } })
    expect(node(CARD).getAttribute('aria-selected')).not.equals('true')
    const above = node(CARD).compareDocumentPosition(
      document.querySelector('[data-testid="Defensive Bench"]')!
    )
    expect(above & Node.DOCUMENT_POSITION_FOLLOWING).not.equals(0)
    await click(CARD)
    expect(chosen).equals(1)
    await act(async () => {
      root!.unmount()
    })
    await mount({ busy: true, selfPitch: { chosen: true, onChoose } })
    expect(node(CARD).getAttribute('aria-selected')).equals('true')
    expect(node(CARD).getAttribute('aria-disabled')).equals('true')
    await click(CARD)
    expect(chosen).equals(1)
  })
  it('offers no such card where the team may not pitch to itself', async () => {
    await mount()
    expect(node(CARD)).equals(null)
    expect(document.body.textContent).not.includes('Team pitches to itself')
  })
  it('groups every player once with bench first, fielders-only badges and names before optional jerseys', async () => {
    const session = scoringSession(gameFixture)
    const team = session.liveData.boxscore.teams.home
    const bench = team.defense.P!
    team.defense.P = null
    session.gameData.players[bench].fullName = 'Mookie Betts'
    session.gameData.players[bench].jersey = ' '
    const catcher = team.defense.C!
    session.gameData.players[catcher].fullName = 'Mike Trout'
    session.gameData.players[catcher].jersey = '0'
    const choices: number[] = []
    await mount({
      session,
      onChoose: id => {
        choices.push(id)
      }
    })
    const benchGroup = document.querySelector(
      '[data-testid="Defensive Bench"]'
    )!
    const fieldGroup = document.querySelector(
      '[data-testid="Defensive Fielders"]'
    )!
    expect(benchGroup.compareDocumentPosition(fieldGroup) & 4).equals(4)
    expect(benchGroup.textContent).equals('BenchMookie B')
    expect(
      benchGroup.querySelector('[data-testid^="Defensive position"]')
    ).equals(null)
    expect(fieldGroup.textContent).includes('CMike T #0')
    expect(
      document.querySelectorAll('[data-testid^="Defensive player "]')
    ).has.length(team.players.length)
    expect(
      document.querySelectorAll('[data-testid^="Defensive position "]')
    ).has.length(8)
    await click('Assign P Mookie B')
    await click('Assign P #0 Mike T')
    expect(choices).deep.equals([bench, catcher])
  })
  it('preserves distinct server roster names in tiles and accessible labels without jerseys', async () => {
    const session = scoringSession(gameFixture)
    const team = session.liveData.boxscore.teams.home
    const ids = team.players.slice(0, 2)
    team.players = ids
    for (const slot of POSITIONS) team.defense[slot] = null
    for (const [i, id] of ids.entries())
      session.gameData.players[id] = {
        ...session.gameData.players[id],
        local: false,

        fullName: i === 0 ? 'Luis Ga' : 'Luis Gi',
        jersey: ''
      }
    const choices: number[] = []
    await mount({
      session,
      onChoose: id => {
        choices.push(id)
      }
    })
    const bench = document.querySelector('[data-testid="Defensive Bench"]')!
    expect(bench.textContent).equals('BenchLuis GaLuis Gi')
    expect(node('Assign P Luis G')).equals(null)
    await click('Assign P Luis Ga')
    await click('Assign P Luis Gi')
    expect(choices).deep.equals(ids)
  })
  for (const assigned of [false, true])
    it(`keeps both headers and Create Player with an empty ${assigned ? 'bench' : 'fielders'} section`, async () => {
      const session = scoringSession(gameFixture)
      if (!assigned)
        for (const slot of POSITIONS)
          session.liveData.boxscore.teams.home.defense[slot] = null
      await mount({ session })
      expect(
        document.querySelector('[data-testid="Defensive Bench"]')
      ).not.equals(null)
      expect(
        document.querySelector('[data-testid="Defensive Fielders"]')
      ).not.equals(null)
      expect(node('Create Player')).not.equals(null)
    })
  it('returns from canceled creation to the same selected position and refreshes the roster', async () => {
    let refreshed = 0
    let closed = 0
    await mount({
      position: '1B',
      onRefresh: () => {
        refreshed++
      },
      onClose: () => {
        closed++
      }
    })
    await click('Create Player')
    expect(node('First Name')).not.equals(null)
    await act(async () => {
      ;[...document.querySelectorAll<HTMLElement>('[aria-label="Cancel"]')]
        .at(-1)!
        .click()
    })
    await pass(20)
    expect(node('First Name')).equals(null)
    expect(document.body.textContent).includes('Assign first base')
    expect(refreshed).equals(1)
    expect(closed).equals(0)
  })
  it('closes the creation stack after adding placeholders and keeps the picker open', async () => {
    const counts: number[] = []
    await mount({
      onAddPlaceholders: async count => {
        counts.push(count)
      }
    })
    await click('Create Player')
    await click('Create Placeholder Player')
    await click('Player count 3')
    await click('Create')
    expect(counts).deep.equals([3])
    expect(node('First Name')).equals(null)
    expect(document.body.textContent).includes('Assign pitcher')
    expect(node('Create Player')).not.equals(null)
  })
  it('disables assignment and creation while refreshing and surfaces a recoverable problem', async () => {
    let choices = 0
    await mount({
      busy: true,
      problem: 'Unable to refresh the game. Please try again.',
      onChoose: () => {
        choices++
      }
    })
    await click('Assign P #1 Player 1')
    await click('Create Player')
    expect(choices).equals(0)
    expect(node('First Name')).equals(null)
    expect(document.body.textContent).includes(
      'Unable to refresh the game. Please try again.'
    )
    expect(document.body.textContent).includes('Refreshing game...')
  })
  const sheet = (
    overrides: Partial<Parameters<typeof DefensiveRosterSheet>[0]> = {}
  ): React.ReactElement => (
    <DefensiveRosterSheet
      session={scoringSession(gameFixture)}
      side="home"
      position="P"
      onClose={() => undefined}
      onChoose={() => undefined}
      onRefresh={() => undefined}
      onAddPlayer={async () => undefined}
      onAddPlaceholders={async () => undefined}
      {...overrides}
    />
  )
  it(
    'eases its refusal and refresh line, and dims its cards',
    steadily(async () => {
      preferMotion(false)
      const putBack = layOutAll()
      try {
        await drawHeld(sheet())
        const cards = document.querySelector<HTMLElement>(
          '[data-testid="Defensive Fielders"]'
        )!.lastElementChild as HTMLElement
        const opacity = (): number => Number(cards.style.opacity)
        const leaf = (words: string) => (): Element | null =>
          [...document.querySelectorAll('div')].find(
            one => one.childElementCount === 0 && one.textContent === words
          ) ?? null
        await expectEases({
          find: leaf('Refreshing game...'),
          side: 'marginBottom',
          gap: 12,
          show: async () => {
            await drawHeld(sheet({ busy: true }))
            expect(opacity(), 'easing').greaterThan(0.4)
          },
          hide: async () => {
            expect(opacity()).closeTo(0.4, 0.001)
            await drawHeld(sheet())
            expect(opacity(), 'easing').lessThan(1)
          }
        })
        expect(opacity()).equals(1)
        await expectEases({
          find: leaf('Try again.'),
          side: 'marginBottom',
          gap: 12,
          show: async () => {
            await drawHeld(sheet({ problem: 'Try again.' }))
          },
          hide: async () => {
            await drawHeld(sheet())
          }
        })
      } finally {
        putBack()
        restoreMotion()
      }
    })
  )
  it('assigns nobody on its way out, and takes an open player sheet away first', async () => {
    const choices: number[] = []
    const choosing = sheet({
      onChoose: id => {
        choices.push(id)
      }
    })
    await drawHeld(<HeldSheet>{choosing}</HeldSheet>)
    await act(async () => {
      node('Create Player').click()
    })
    expect(node('First Name')).not.equals(null)
    const card = document.querySelector<HTMLElement>(
      '[data-testid^="Defensive player "]'
    )!
    await drawHeld(<HeldSheet>{null}</HeldSheet>)
    const ended = async (): Promise<void> => {
      await act(async () => {
        endModalAnimations()
      })
    }
    await ended()
    expect(node('First Name'), 'the inner one first').equals(null)
    expect(card.isConnected, 'then the outer').equals(true)
    await act(async () => {
      card.click()
    })
    expect(choices).deep.equals([])
    await ended()
    expect(card.isConnected).equals(false)
  })
  it(
    'eases a player to the other group as the game changes under it, and their fill as they are pressed',
    steadily(async () => {
      preferMotion(false)
      const proto = window.HTMLElement.prototype
      // Each card, group and list where its place among its siblings puts it.
      Object.defineProperty(proto, 'getBoundingClientRect', {
        configurable: true,
        value(this: HTMLElement) {
          const depth = (node: HTMLElement): number => {
            const over = node.parentElement
            if (over == null) return 0
            return depth(over) + [...over.children].indexOf(node) * 50
          }
          const y = depth(this)
          return { x: 0, y, top: y, left: 0, width: 300, height: 40 }
        }
      })
      try {
        const session = scoringSession(gameFixture)
        await drawHeld(sheet({ session }))
        const pitcher = session.liveData.boxscore.teams.home.defense.P!
        const cards = (): HTMLElement[] => [
          ...document.querySelectorAll<HTMLElement>(
            `[data-testid="Defensive player ${pitcher}"]`
          )
        ]
        const group = (card: HTMLElement): string =>
          card
            .closest(
              '[data-testid^="Defensive "]:not([data-testid*="player"])'
            )!
            .getAttribute('data-testid')!
        expect(cards().map(group)).deep.equals(['Defensive Fielders'])
        const moved = structuredClone(session)
        moved.liveData.boxscore.teams.home.defense.P = null
        const next = document.querySelector<HTMLElement>(
          `[data-testid="Defensive player ${session.liveData.boxscore.teams.home.defense.C!}"]`
        )!
        await drawHeld(sheet({ session: moved }))
        await pass(48)
        // Fading out of one group as it fades in to the other.
        expect(cards().map(group)).deep.equals([
          'Defensive Bench',
          'Defensive Fielders'
        ])
        expect(cards()[1].closest('[aria-hidden="true"]')).not.equals(null)
        expect(next.isConnected, 'the others are kept').equals(true)
        await pass(400)
        expect(cards().map(group)).deep.equals(['Defensive Bench'])

        const fill = (): string => getComputedStyle(cards()[0]).backgroundColor
        const idle = fill()
        await act(async () => {
          cards()[0].dispatchEvent(
            new window.MouseEvent('mousedown', { bubbles: true, button: 0 })
          )
        })
        await pass(400)
        expect(fill()).not.equals(idle)
        await act(async () => {
          cards()[0].dispatchEvent(
            new window.MouseEvent('mouseup', { bubbles: true, button: 0 })
          )
        })
        await pass(500)
        expect(fill()).equals(idle)
      } finally {
        Reflect.deleteProperty(proto, 'getBoundingClientRect')
        restoreMotion()
      }
    })
  )

  describe('in a ten-fielder game', function () {
    const iPride = (): ReturnType<typeof scoringSession> => {
      const session = scoringSession(gameFixture)
      const chain = ipride({ homeRunLimit: 1 })
      session.gameData.rules = rulesForGame({
        homeRules: chain,
        awayRules: chain
      })
      return session
    }
    const fielderAtSF = (
      session: ReturnType<typeof scoringSession>
    ): number => {
      const team = session.liveData.boxscore.teams.home
      const id = team.defense.P!
      team.defense.P = null
      team.defense.SF = id
      return id
    }

    it('counts SF among the ten fielding slots, and not in a Baseball game', async () => {
      const ten = iPride()
      fielderAtSF(ten)
      await mount({ session: ten })
      expect(
        document.querySelectorAll('[data-testid^="Defensive position "]')
      ).has.length(9)
      expect(
        document.querySelector('[data-testid="Defensive Fielders"]')!
          .textContent
      ).includes('SF')
      await act(async () => {
        root?.unmount()
      })
      const nine = scoringSession(gameFixture)
      fielderAtSF(nine)
      await mount({ session: nine })
      expect(
        document.querySelectorAll('[data-testid^="Defensive position "]')
      ).has.length(8)
    })

    it('offers SF in Create Player only in a ten-fielder game', async () => {
      await mount({ session: iPride() })
      await click('Create Player')
      expect(node('Player position SF')).not.equals(null)
      await act(async () => {
        root?.unmount()
      })
      await mount()
      await click('Create Player')
      expect(node('Player position CF')).not.equals(null)
      expect(node('Player position SF')).equals(null)
    })
  })
})
