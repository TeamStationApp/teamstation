// Builds the synthetic packed league (src/test/packedLeagueRun.ts) and prints
// each division's games per team and its unmet lines, then replays the
// option's games, one by one, through the engine's own hard rules
// (`Occupancy`) and prints each one that does not fit.
//
//   node -r sucrase/register scripts/packedLeagueCounts.ts
//   node -r sucrase/register scripts/packedLeagueCounts.ts --recalculate
//   node -r sucrase/register scripts/packedLeagueCounts.ts --exhibitions
//   node -r sucrase/register scripts/packedLeagueCounts.ts --exhibitions --light
//   node -r sucrase/register scripts/packedLeagueCounts.ts --soft-bookings
//   node -r sucrase/register scripts/packedLeagueCounts.ts --short-count
//   node -r sucrase/register scripts/packedLeagueCounts.ts --soft-bookings --limit-ms 120000
//
// The C++ engine (src/common/scheduler/engine.ts) builds it. With no flag it
// builds the league; `--recalculate` builds it, then recalculates every game
// of its option as required matchups; `--exhibitions` gives each division two
// exhibition teams and each participant two exhibition games, and `--light`
// with it asks half the regular games, which leaves field time for them.
// With any of them, `--soft-bookings` adds another league's bookings on two
// of the fields, which the build books over only where it must, and counts
// the games it put there; `--short-count` asks one more game of a division than
// its field time holds, so the build has one more cause to find.
// `--limit-ms <ms>` gives every build that time limit, as the app sends one
// (`SOLVER_LIMIT_MS`); without it the engine takes its own default.
import { buildContext } from '../src/common/autoScheduler/context'
import { Occupancy } from '../src/common/autoScheduler/feasibility'
import type {
  EngineInput,
  EngineResult,
  PlannedGame
} from '../src/common/autoScheduler/types'
import { buildSchedule } from '../src/common/scheduler/engine'
import { gamesBookedOver, packedLeagueRun } from '../src/test/packedLeagueRun'

/** What `--soft-bookings` and `--short-count` add to the league. */
interface Added {
  softBookings: boolean
  shortCount: boolean
}

/** Replays games through `Occupancy`, printing each that breaks a rule. */
function replay(input: EngineInput, games: PlannedGame[]): number {
  const context = buildContext(input)
  const occupancy = new Occupancy(context)
  let violations = 0
  games.forEach((game, i) => {
    const division = context.divisionById.get(game.divisionId)
    const start = Date.parse(game.startAt)
    const slot = division?.slots.find(
      each => each.fieldId === game.fieldId && each.start === start
    )
    if (division == null || slot == null) {
      violations++
      console.log(`check: ${game.key} at ${game.startAt} is not a slot`)
      return
    }
    if (!occupancy.fits(division, game.homeTeamId, game.awayTeamId, slot)) {
      violations++
      console.log(`check: ${game.key} at ${game.startAt} breaks a hard rule`)
      return
    }
    occupancy.place(i, division, game.homeTeamId, game.awayTeamId, slot)
  })
  console.log(
    `check: ${games.length} games replayed through Occupancy, ${violations} violations`
  )
  return violations
}

/** Each division's games per team and its unmet lines. */
function report(input: EngineInput, result: EngineResult): void {
  if (result.blocking != null) console.log(`blocked: ${result.blocking}`)
  const [best] = result.options
  if (best == null) return
  const names = new Map(
    input.divisions.map(division => [division.id, division.name])
  )
  console.log(`games: ${best.games.length}`)
  if (input.bookings.some(booking => booking.soft === true))
    console.log(
      `booked over: ${gamesBookedOver(input, best.games).length} games on another league's time`
    )
  for (const division of input.divisions) {
    const rows = best.fairness.filter(
      row => row.divisionId === division.id && !row.exhibitionTeam
    )
    const range = (counts: number[]): string =>
      `${Math.min(...counts)}–${Math.max(...counts)}`
    const exhibition =
      division.settings.exhibitionGames > 0
        ? `, exhibition ${range(rows.map(row => row.exhibitionGames))} of ${division.settings.exhibitionGames}`
        : ''
    console.log(
      `${division.name}: ${range(rows.map(row => row.regularGames))} of ${division.settings.regularGames}${exhibition}`
    )
  }
  for (const line of best.unmet)
    console.log(
      `${names.get(line.divisionId)}: ${line.message} — ${line.cause}`
    )
}

/** `--limit-ms`' time limit for every build, or none for the engine's own. */
let limitMs: number | undefined

/** A build by the C++ engine, timed; a failure ends the script. */
async function engineBuild(
  what: string,
  input: EngineInput
): Promise<EngineResult> {
  const started = Date.now()
  const result = await buildSchedule(
    limitMs === undefined ? { input } : { input, limitMs }
  )
  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  if (result.kind === 'failure')
    throw new Error(`${what}: ${result.failure}: ${result.message}`)
  console.log(`${what}: built by the C++ engine in ${seconds} s`)
  return result
}

/** The league, then every game of its option recalculated as required matchups. */
async function recalculate(added: Added): Promise<number> {
  const input = packedLeagueRun(added)
  const built = await engineBuild('build', input)
  report(input, built)
  const [best] = built.options
  if (best == null) return 1
  const required = best.games.map(game => ({
    key: game.key,
    divisionId: game.divisionId,
    homeTeamId: game.homeTeamId,
    awayTeamId: game.awayTeamId,
    exhibition: game.exhibition
  }))
  console.log(`recalculating ${required.length} games as required matchups`)
  const again = { ...input, required }
  const result = await engineBuild('recalculation', again)
  report(again, result)
  const [placed] = result.options
  const keys = new Set(placed?.games.map(game => game.key) ?? [])
  const missing = required.filter(game => !keys.has(game.key)).length
  const changed = (placed?.games ?? []).filter(game => {
    const asked = required.find(each => each.key === game.key)
    return (
      asked?.homeTeamId !== game.homeTeamId ||
      asked.awayTeamId !== game.awayTeamId ||
      asked.exhibition !== game.exhibition
    )
  }).length
  console.log(
    `required: ${keys.size} of ${required.length} placed, ${missing} unplaced, ${changed} with keys, teams or type changed`
  )
  return replay(again, placed?.games ?? []) + missing + changed
}

/** The league with two exhibition teams a division and two exhibition games a participant. */
async function exhibitions(light: boolean, added: Added): Promise<number> {
  const input = packedLeagueRun({
    ...added,
    divisions: division => ({
      ...division,
      exhibitionTeams: ['A', 'B'].map(
        letter => `tem_${division.id.slice(4)}guest${letter}`
      ),
      settings: {
        ...division.settings,
        exhibitionGames: 2,
        ...(light
          ? { regularGames: Math.floor(division.settings.regularGames / 2) }
          : {})
      }
    })
  })
  for (const division of input.divisions)
    for (const [i, team] of division.exhibitionTeams.entries())
      input.teamNames[team] = `${division.name} Guests ${i + 1}`
  const result = await engineBuild('exhibitions', input)
  if (result.kind !== 'options') return 1
  report(input, result)
  for (const target of result.targets)
    console.log(
      `${target.divisionId}: settled at ${target.regular} regular and ${target.exhibition} exhibition games`
    )
  return replay(input, result.options[0]?.games ?? [])
}

/** The league, built once. */
async function league(added: Added): Promise<number> {
  const input = packedLeagueRun(added)
  const result = await engineBuild('build', input)
  report(input, result)
  return replay(input, result.options[0]?.games ?? [])
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const limit = args.indexOf('--limit-ms')
  if (limit >= 0) {
    limitMs = Number(args[limit + 1])
    if (!Number.isFinite(limitMs) || limitMs <= 0)
      throw new Error('--limit-ms takes a time limit in milliseconds')
  }
  const added = {
    softBookings: args.includes('--soft-bookings'),
    shortCount: args.includes('--short-count')
  }
  const problems = args.includes('--recalculate')
    ? await recalculate(added)
    : args.includes('--exhibitions')
      ? await exhibitions(args.includes('--light'), added)
      : await league(added)
  if (problems > 0) process.exitCode = 1
}

main().catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})
