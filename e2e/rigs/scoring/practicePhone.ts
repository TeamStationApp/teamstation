import {
  PLACEHOLDER_AWAY,
  PLACEHOLDER_HOME
} from '../../../src/app/practice/placeholderTeams'
import type { HarnessContext } from '../../core/spec'
import { START } from './practiceGame'
import { openScorer, pause, type Scorer } from './scorerSheets'

/**
 * Practice Scoring in the develop app on a phone or an iPad: from Home's
 * last row to setup and a game between the built-in teams. Every step is a
 * Mason command, and a control is found by what the device's tree reads.
 */

/**
 * Signs `role` in and leaves the app on Home. Its last row may be below the
 * window, where Android's tree has nothing of it: `openSetup` scrolls there.
 */
export async function atHome(
  ctx: HarnessContext,
  role: string
): Promise<Scorer> {
  const s = await openScorer(ctx, role)
  await s.shown('Your Home', 60000)
  return s
}

/** Presses Home's last row and waits for setup. */
export async function openSetup(s: Scorer): Promise<void> {
  await s.reach('home-practice-row')
  await s.tap('home-practice-row')
  await s.shown('Tap to select team')
  await s.shown('Tap to select away team')
}

/** Fills both sides with the built-in teams. */
export async function fillPlaceholders(s: Scorer): Promise<void> {
  await s.tap('Use placeholder teams')
  await s.shown(PLACEHOLDER_HOME.name)
  await s.shown(PLACEHOLDER_AWAY.name)
}

/** Starts the game and waits for its first prompt on the drawn field. */
export async function startGame(s: Scorer): Promise<void> {
  await s.reach(START)
  await s.tap(START)
  await s.shown('Assign a pitcher', 90000)
  await s.shown('^Assign P$', 60000)
}

/** Puts home players at their places, from each empty place on the field. */
export async function fieldHome(s: Scorer, players: number): Promise<void> {
  for (const entry of PLACEHOLDER_HOME.roster.slice(0, players)) {
    const [spot] = entry.positions
    await s.tap(`Assign ${spot}`)
    // The sheet shortens a last name to its initial.
    const name = entry.shortName.replace(/ (\S)\S*$/, ' $1')
    const row = `Assign ${spot} #${entry.jersey} ${name}`
    await s.shown(row)
    await s.reach(row)
    await s.tap(row)
    await s.gone(`Assign ${spot}`)
  }
}

/** Bats each team's nine lowest jerseys, in the roster sheet's Lineup tab. */
export async function batBoth(s: Scorer): Promise<void> {
  await s.menu('Set Team Rosters')
  for (const [side, team] of [
    ['Home Team', PLACEHOLDER_HOME],
    ['Away Team', PLACEHOLDER_AWAY]
  ] as const) {
    await s.tap(side)
    await s.tap('Lineup')
    // The pane is drawn once the old one has faded out.
    await pause(1000)
    // By jersey, as the list has them: the next one is always at its top.
    const bench = [...team.roster].sort(
      (a, b) => Number(a.jersey) - Number(b.jersey)
    )
    for (const { shortName } of bench.slice(0, 9)) {
      await s.tap(`Add ${shortName} to Lineup`)
      await s.gone(`Add ${shortName} to Lineup`)
    }
  }
  await s.tap('Save Rosters')
  await s.shown('^Ball$')
}

/** Waits until the deck takes a pitch, then throws `call`. */
export async function pitch(
  s: Scorer,
  call: 'Ball' | 'Called Strike'
): Promise<void> {
  await s.m.assertVisible({ text: `^${call}$`, enabled: true, timeout: 60000 })
  await s.tap(call)
}

/** Strikes `batters` out. */
export async function strikeOut(s: Scorer, batters: number): Promise<void> {
  for (let strike = 0; strike < batters * 3; strike++)
    await pitch(s, 'Called Strike')
}

/**
 * Waits for the half inning to be over: the visitors, who have nobody in the
 * field yet, are asked for their pitcher. The scoreboard is drawn, and a
 * device's tree reads no word of it.
 */
export async function halfOver(s: Scorer): Promise<void> {
  await s.shown('Assign a pitcher', 60000)
  await s.shown('^Assign P$')
}
