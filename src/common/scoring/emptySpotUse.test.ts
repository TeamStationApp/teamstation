import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

/**
 * The shared, server and app modules that read a batting order, each of which has
 * to know that an order may hold empty spots (`EMPTY_SPOT`), or that the
 * order it reads never does: a play event's `battingOrder` is a code such as
 * `601`, and an imported record's order names players only. A module not
 * listed here is a new reader: decide what an empty spot is to it, test it,
 * then add it.
 */
const ORDER_READERS = [
  'src/app/practice/practiceSource.ts',
  'src/app/scoring/LineupShareSheet.tsx',
  'src/app/scoring/OverridesEditor.tsx',
  'src/app/scoring/RosterEditor.tsx',
  'src/app/scoring/RosterLists.tsx',
  'src/app/scoring/ScoringScreen.tsx',
  'src/app/scoring/currentSetup.ts',
  'src/app/scoring/heardLineups.ts',
  'src/app/scoring/lineupQrExport.ts',
  'src/app/scoring/lineupQrImport.ts',
  'src/app/scoring/overrideModel.ts',
  'src/app/scoring/rosterDirty.ts',
  'src/app/scoring/scoringMachine.ts',
  'src/app/scoring/tiebreaker.ts',
  'src/app/screens/CoachGameScreen.tsx',
  'src/app/sync/optimistic.ts',
  'src/common/api.ts',
  'src/common/gamePlan.ts',
  'src/common/replay/replayBoxScore.ts',
  'src/common/scoring/actions.ts',
  'src/common/scoring/apply.ts',
  'src/common/scoring/document.ts',
  'src/common/scoring/gumbo.ts',
  'src/common/scoring/importedRecord.ts',
  'src/common/scoring/legacyRecord.ts',
  'src/common/scoring/lineup.ts',
  'src/common/scoring/lineupHistory.ts',
  'src/common/scoring/rosterAvailability.ts',
  'src/common/scoring/rosterCommands.ts',
  'src/common/scoring/rules.ts',
  'src/common/scoring/startingSetup.ts',
  'src/common/scoring/state.ts',
  'src/common/scoring/storedNames.ts',
  'src/server/groups/noticePolicy.ts',
  'src/server/routes/lineups.ts',
  'src/server/scoring/projection.ts'
]

/** An order read from a side, or taken out of one. */
const READS =
  /\.battingOrder\b|\bbattingOrder,|\bbattingOrder \}|\bbattingOrder: order\b/

/** Every module under `dir`, without tests, migrations and dev worlds. */
function modules(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    if (statSync(path).isDirectory())
      return ['node_modules', 'migrations', 'dev', '.refoldBase'].includes(name)
        ? []
        : modules(path)
    return /\.tsx?$/.test(name) && !/\.(test|integration|e2e)\./.test(name)
      ? [path.split('\\').join('/')]
      : []
  })
}

describe('empty spots in a batting order', function () {
  it('are known to every module that reads one', function () {
    const readers = ['src/app', 'src/common', 'src/server']
      .flatMap(modules)
      .filter(path => READS.test(readFileSync(path, 'utf8')))
      .sort()
    expect(readers).deep.equals([...ORDER_READERS].sort())
  })
})
