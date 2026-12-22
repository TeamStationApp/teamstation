/* eslint-disable @typescript-eslint/unbound-method -- Retain accessibility functions for restoration. */
import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo } from 'react-native'

import { rulesForGame } from '../../common/gameRules/forGame'
import { PRESETS } from '../../common/gameRules/presets'
import type { GamePlay, GameState } from '../../common/scoring/state'
import { drawnFade, fadeDone, fadingIn, leaving } from '../../test/drawnFade'
import { scoringSession } from '../../test/scoringSession'
import { useMotionPreference } from '../components/useMotionPreference'
import { BaseballScreen } from '../field/BaseballScreen'
import { ThemeProvider } from '../theme/ThemeContext'
import { gameFixture } from './isUnscoredGame.test'
import { hasRuleChips, ruleChipItems, RuleChips, ruleChips } from './RuleChips'

const query = AccessibilityInfo.isReduceMotionEnabled
const subscribe = AccessibilityInfo.addEventListener
let root: Root | undefined
afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.replaceChildren()
  if (AccessibilityInfo.isReduceMotionEnabled !== query) {
    // The setting each view remembers goes back to the page's own.
    AccessibilityInfo.isReduceMotionEnabled = query
    AccessibilityInfo.addEventListener = subscribe
    await render(<Heard />)
    await wait(0)
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
  }
})
async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
/** A view that hears the Reduce Motion setting, which every view then remembers. */
function Heard(): null {
  useMotionPreference()
  return null
}
/**
 * Tells the children's own view of the view named how tall they laid out:
 * jsdom lays out nothing.
 */
async function layOut(testID: string, height: number): Promise<void> {
  const inner = document.querySelector(`[data-testid="${testID}"]`)!
    .firstElementChild as HTMLElement & {
    __reactLayoutHandler?: (event: unknown) => void
  }
  await act(async () => {
    inner.__reactLayoutHandler?.({
      nativeEvent: { layout: { x: 0, y: 0, width: 300, height } }
    })
  })
}
/** Reduce Motion off, as every view hears it. */
async function moving(): Promise<void> {
  AccessibilityInfo.isReduceMotionEnabled = async () => false
  AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
  await render(<Heard />)
  await wait(0)
}
async function render(element: React.ReactElement): Promise<void> {
  if (root == null) {
    const node = document.createElement('div')
    document.body.appendChild(node)
    root = createRoot(node)
  }
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
  })
}

const TEAMS = { away: 'VISITORS', home: 'HOSTS' }
function limited(
  away: number | null,
  home: number | null,
  runs?: number
): GameState {
  const session = scoringSession(gameFixture)
  const rules = (
    limit: number | null
  ): (typeof PRESETS)['ipride.C']['rules'] => ({
    ...PRESETS['ipride.C'].rules,
    homeRunLimit: limit,
    runsPerHalfInning:
      runs == null ? null : { runs, innings: 'all', exemptLastAndExtra: false }
  })
  session.gameData.rules = rulesForGame({
    homeRules: { presetId: 'ipride.C', rules: rules(home) },
    awayRules: { presetId: 'ipride.C', rules: rules(away) },
    choices: { homeRuns: 'own' }
  })
  return session
}
const homeRun = (half: 'top' | 'bottom'): GamePlay =>
  ({
    about: { halfInning: half, inning: 1, isComplete: true },
    result: { eventType: 'home_run' },
    runners: [],
    source: {
      system: 'teamstation',
      teamstation: { homeRunKind: 'out-of-park' }
    }
  }) as unknown as GamePlay

describe('the rule chips', () => {
  it('counts each limited team’s home runs, away then home, and the capped half’s runs', () => {
    const state = limited(1, 2, 5)
    state.liveData.plays.allPlays.push(homeRun('bottom'))
    expect(ruleChips(state, TEAMS)).deep.equals([
      'VISITORS HR 0/1',
      'HOSTS HR 1/2',
      'Runs 0/5'
    ])
    expect(ruleChips(limited(null, 3), TEAMS)).deep.equals(['HOSTS HR 0/3'])
    expect(hasRuleChips(state)).equals(true)
    expect(hasRuleChips(limited(null, 3))).equals(true)
    expect(hasRuleChips(limited(null, null, 5))).equals(true)
    expect(hasRuleChips(limited(null, null))).equals(false)
  })

  it('keys each chip by what it counts, so a count that changes keeps its chip', () => {
    expect(
      ruleChipItems(limited(1, 2, 5), TEAMS).map(chip => chip.key)
    ).deep.equals(['hr:away', 'hr:home', 'runs'])
  })

  it('keeps each pill as its count changes, cross-fading only the count that changed', async () => {
    const state = limited(1, 3)
    const frame = async (): Promise<void> => {
      // Reanimated starts a fade in the frame after the commit.
      await wait(20)
    }
    await render(<RuleChips state={state} teams={TEAMS} />)
    await frame()
    const pills = (): HTMLElement[] => [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid="settings-pill-badge"]'
      )
    ]
    const [away, home] = pills()
    expect(fadingIn(away.firstElementChild)).equals(false)
    state.liveData.plays.allPlays.push(homeRun('top'))
    // A new game state, as each step of the screen makes one.
    await render(<RuleChips state={{ ...state }} teams={TEAMS} />)
    await frame()
    // The same pills: only the words that changed are drawn anew, fading in
    // over the old, which fade out where they stood in the same pill.
    expect(pills()[0]).equals(away)
    expect(pills()[1]).equals(home)
    const words = (pill: HTMLElement): HTMLElement[] => [
      ...pill.querySelectorAll<HTMLElement>('[dir]')
    ]
    expect(
      words(away).map(each => [each.textContent, leaving(each)])
    ).deep.equals([
      ['VISITORS HR 1/1', false],
      ['VISITORS HR 0/1', true]
    ])
    expect(fadingIn(words(away)[0])).equals(true)
    expect(words(home).map(each => each.textContent)).deep.equals([
      'HOSTS HR 0/3'
    ])
    expect(fadingIn(words(home)[0])).equals(false)
    await fadeDone(act)
    expect(pills().map(pill => pill.textContent)).deep.equals([
      'VISITORS HR 1/1',
      'HOSTS HR 0/3'
    ])
  })

  it('has none for Baseball', async () => {
    const state = scoringSession(gameFixture)
    expect(ruleChips(state, TEAMS)).deep.equals([])
    expect(hasRuleChips(state)).equals(false)
    await render(<RuleChips state={state} teams={TEAMS} />)
    expect(document.querySelector('[data-testid="ruleChips"]')).equals(null)
  })

  it('draws status pills that take no touch', async () => {
    await render(<RuleChips state={limited(1, 1)} teams={TEAMS} />)
    const row = document.querySelector<HTMLElement>(
      '[data-testid="ruleChips"]'
    )!
    expect(row.textContent).equals('VISITORS HR 0/1HOSTS HR 0/1')
    expect(getComputedStyle(row).pointerEvents).equals('none')
    expect(row.querySelector('[role="button"]')).equals(null)
  })

  it('sits under the board on the field, and is put away while the instruction toast is up', async () => {
    const state = limited(1, 1)
    const screen = (instruction?: string): React.ReactElement => (
      <BaseballScreen
        boxState={state}
        field={{
          players: [],
          selected: '',
          onSelect: () => undefined,
          view: 'home',
          zoom: 1
        }}
        onMenu={() => undefined}
        onUndo={() => undefined}
        onPitch={() => undefined}
        canPitch
        summary="Game"
        instruction={instruction}
        ruleChips={<RuleChips state={state} teams={TEAMS} />}
      />
    )
    await render(screen())
    const row = document.querySelector<HTMLElement>(
      '[data-testid="ruleChipsRow"]'
    )
    expect(row?.textContent).includes('VISITORS HR 0/1')
    // Under the board, which before it is measured stands 75 from the top.
    expect(Number.parseFloat(row!.parentElement!.style.top)).at.least(75)
    await render(screen('Tap where the ball landed'))
    await fadeDone(act)
    expect(document.querySelector('[data-testid="ruleChipsRow"]')).equals(null)
  })

  for (const motion of [true, false])
    it(`fades out where it stands as the instruction toast comes${motion ? '' : ' with Reduce Motion on'}, hidden and untouched, its size and place steady, and fades back as it goes`, async () => {
      if (motion) await moving()
      const state = limited(1, 1)
      const screen = (instruction?: string): React.ReactElement => (
        <BaseballScreen
          boxState={state}
          field={{
            players: [],
            selected: '',
            onSelect: () => undefined,
            view: 'home',
            zoom: 1
          }}
          onMenu={() => undefined}
          onUndo={() => undefined}
          onPitch={() => undefined}
          canPitch
          summary="Game"
          instruction={instruction}
          ruleChips={<RuleChips state={state} teams={TEAMS} />}
        />
      )
      const row = (): HTMLElement | null =>
        document.querySelector<HTMLElement>('[data-testid="ruleChipsRow"]')
      const steady = (): void => {
        // No height of its own, no place out of the page's flow: its size
        // and place are its pills'.
        expect([row()!.style.height, row()!.style.position]).deep.equals([
          '',
          ''
        ])
      }
      await render(screen())
      await layOut('ruleChipsRow', 24)
      await fadeDone(act)
      expect(row()?.getAttribute('aria-hidden')).not.equals('true')
      expect(Number(row()!.style.opacity)).equals(1)
      steady()
      await render(screen('Tap where the ball landed'))
      // Still drawn as it goes, as it was, but read by nobody and untouched.
      expect(row()?.textContent).includes('VISITORS HR 0/1')
      expect(row()?.getAttribute('aria-hidden')).equals('true')
      expect(getComputedStyle(row()!).pointerEvents).equals('none')
      steady()
      // A CSS fade out, which the platform runs from the first frame it
      // draws; drawn until it ends.
      expect(drawnFade(row())).deep.include({ from: 1, to: 0, duration: 120 })
      await wait(60)
      expect(row(), 'still fading').not.equals(null)
      steady()
      await fadeDone(act)
      expect(row()).equals(null)
      await render(screen())
      expect(row()?.textContent).includes('VISITORS HR 0/1')
      expect(row()?.getAttribute('aria-hidden')).not.equals('true')
      expect(drawnFade(row())).deep.include({ from: 0, to: 1, duration: 160 })
      steady()
      await fadeDone(act)
      expect(Number(row()!.style.opacity)).equals(1)
    })
})
