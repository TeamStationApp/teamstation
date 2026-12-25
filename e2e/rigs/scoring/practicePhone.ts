import {
  PLACEHOLDER_AWAY,
  PLACEHOLDER_HOME
} from '../../../src/app/practice/placeholderTeams'
import type { HarnessContext } from '../../core/spec'
import { START } from './practiceGame'
import { openScorer, pause, type Scorer, textOf } from './scorerSheets'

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

/** The figures `pitchingLines` reads: IP, H, R, ER, BB and SO. */
const PITCHING_FIGURES = 6

/**
 * A pitcher's line in his team's pitching table, and the table's totals,
 * read from the box score beside an iPad's field once it is swiped to its
 * foot. Fails unless both rows are then drawn whole inside it.
 */
export async function pitchingLines(
  s: Scorer,
  team: string,
  name: string
): Promise<{ line: string[]; totals: string[] }> {
  const boxOf = async (): Promise<{
    nodes: Awaited<ReturnType<Scorer['nodes']>>
    box: { x: number; y: number; width: number; height: number }
  }> => {
    const nodes = await s.nodes()
    const box = nodes.find(node => node.id === 'replay-box-score')?.bounds
    if (box == null) throw new Error('No box score beside the field')
    return { nodes, box }
  }
  const { box: at } = await boxOf()
  const x = Math.round(at.x + at.width / 2)
  for (let swipe = 0; swipe < 4; swipe++) {
    await s.m.swipe({
      start: `${x},${Math.round(at.y + at.height * 0.8)}`,
      end: `${x},${Math.round(at.y + at.height * 0.3)}`
    })
  }
  await pause(1500)
  const { nodes, box } = await boxOf()
  const title = nodes.find(node => textOf(node) === `${team} pitching`)?.bounds
  if (title == null) throw new Error(`No table called ${team} pitching`)
  const read = (first: string): string[] => {
    const cell = nodes.find(
      node =>
        textOf(node) === first && node.bounds != null && node.bounds.y > title.y
    )?.bounds
    if (cell == null)
      throw new Error(`${team} pitching has no row for ${first}`)
    if (cell.y < box.y - 1 || cell.y + cell.height > box.y + box.height + 1)
      throw new Error(`${first}'s row in ${team} pitching is cut off`)
    const middle = cell.y + cell.height / 2
    return nodes
      .filter(
        node =>
          node.bounds != null &&
          /^\d+(\.\d)?$/.test(textOf(node) ?? '') &&
          node.bounds.x > cell.x &&
          Math.abs(node.bounds.y + node.bounds.height / 2 - middle) < 4
      )
      .sort((a, b) => a.bounds!.x - b.bounds!.x)
      .map(node => ({ x: node.bounds!.x, text: textOf(node)! }))
      .filter(
        (each, index, row) => index === 0 || each.x - row[index - 1].x > 2
      )
      .slice(0, PITCHING_FIGURES)
      .map(({ text }) => text)
  }
  return { line: read(name), totals: read('Totals') }
}
