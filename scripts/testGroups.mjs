// How run-unit-tests.mjs shares its groups of test files out: by how long each
// is expected to take, so the slowest start first and the shards end together.
// A group's source size says little of that: one file that waits on real
// timers takes as long as a dozen files of its size. The times here are the unit
// tier's; the integration tier's groups are ordered by their size alone.
import { isIntegration } from './testTiers.mjs'

/**
 * The unit tier's slow files, in seconds on GitHub's runner: a `.test.tsx` file
 * of about 20 s and over, a `.test.ts` file of about 15 s and over. To refresh
 * it, compare each group's seconds with the `expected` line below them in a
 * run's log, and add up the durations mocha prints for a file's tests. It also
 * holds a file far quicker than its size says: mocha prints a duration only for
 * a test over 37 ms, so that file's time is its JSON reporter's
 * `stats.duration`, rounded up.
 * @type {Readonly<Record<string, number>>}
 */
export const SLOW_FILES = Object.freeze({
  'src/app/screens/NotificationsScreen.test.tsx': 172,
  'src/app/sync/offlineScoring.test.tsx': 169,
  'src/app/replay/GameReplayScreen.test.tsx': 166,
  'src/app/screens/CoachGameScreen.test.tsx': 161,
  'src/app/scoring/scoringSocket.test.tsx': 150,
  'src/common/scheduler/engine.test.ts': 117,
  'src/app/screens/GameScreen.player.test.tsx': 116,
  'src/app/screens/VenueScreen.test.tsx': 88,
  'src/app/chat/chatUiFollowupReview.test.tsx': 85,
  'src/app/tv/TvPlayer.test.tsx': 77,
  'src/app/screens/AutoSchedulerScreen.test.tsx': 72,
  'src/app/scoring/scoringSheets.test.tsx': 71,
  'src/app/assessments/leagueManagement.test.tsx': 68,
  'src/app/drafts/draftViews.test.tsx': 62,
  'src/app/components/usePinnedHead.native.test.tsx': 58,
  'src/app/chat/keyStore.test.ts': 53,
  'src/app/screens/GroupSettingsScreen.test.tsx': 47,
  'src/app/components/DateWindowsEditor.test.tsx': 46,
  'src/app/components/GlassTabs.test.tsx': 46,
  'src/app/scoring/scoringScreenField.test.tsx': 46,
  'src/app/components/WeekScheduleBlocks.test.tsx': 43,
  'src/test/concurrentScoring/boundary.test.ts': 41,
  'src/app/chat/chat2AttentionView.test.tsx': 39,
  'src/app/chat/chatScreens.test.tsx': 39,
  'src/app/chat/chat2VirtualHistoryView.test.tsx': 38,
  'src/app/screens/GameFormScreen.edit.test.tsx': 38,
  'e2e/core/typeInto.test.ts': 37,
  'src/app/assessments/assessmentViews.test.tsx': 37,
  'src/app/screens/ScheduleDivisionScreen.test.tsx': 37,
  'src/app/screens/groupCreation.test.tsx': 36,
  'src/app/screens/DivisionPracticesScreen.test.tsx': 35,
  'src/app/components/Reveal.test.tsx': 33,
  'src/app/player/nativeTypes.test.ts': 33,
  'src/app/screens/FieldScreen.test.tsx': 33,
  'src/app/screens/GroupLinkScreen.test.tsx': 33,
  'src/app/screens/LeaguePage.test.tsx': 33,
  'src/app/screens/PlayerScreen.test.tsx': 33,
  'src/app/screens/SchedulePreviewScreen.test.tsx': 33,
  'e2e/core/signIn.test.ts': 32,
  'src/app/chat/chatUiFollowupMessages.test.tsx': 31,
  'src/app/scoring/rosterFooter.test.tsx': 31,
  'src/app/scoring/scoringUiUpdates.test.tsx': 28,
  'src/app/screens/GameFormScreen.countsIn.test.tsx': 28,
  'src/app/screens/GameFormScreen.create.test.tsx': 28,
  'src/app/App.tess.test.tsx': 27,
  'src/app/chat/chat2ActionsView.test.tsx': 26,
  'src/app/scoring/rosterCancel.test.tsx': 26,
  'src/app/scoring/undoReplay.test.ts': 26,
  'src/app/App.webCache.test.tsx': 24,
  'src/app/App.offlineSession.test.tsx': 23,
  'src/app/App.fieldManager.test.tsx': 22,
  'src/app/player/MultiCamView.native.test.tsx': 22,
  'src/app/scoring/scoringShell.test.tsx': 22,
  'src/app/screens/DivisionPresentation.test.tsx': 22,
  'src/app/scoring/rosterLive.test.tsx': 21,
  'src/app/screens/SeasonScreen.test.tsx': 21,
  'src/app/stream/CameraAnglesPanel.test.tsx': 21,
  'src/app/umpires/management.test.tsx': 21,
  'src/app/App.searchTab.test.tsx': 20,
  'src/app/components/pageScroll.test.tsx': 20,
  'src/app/scheduling/schedulerRun.test.ts': 20,
  'e2e/rigs/platform/pinnedPage.test.ts': 16,
  'e2e/rigs/scoring/port/offline.test.ts': 16,
  'e2e/rigs/scoring/scorerSheets.test.ts': 16,
  'e2e/rigs/scoring/gameWrites.test.ts': 15,
  'e2e/rigs/scoring/port/rosters-and-defense.test.ts': 15,
  'e2e/rigs/scoring/webScorer.test.ts': 15,
  'src/app/player/multiCam/useMultiCam.test.tsx': 2
})

/**
 * Seconds for 100,000 bytes of any other file: a `.test.tsx` file renders the
 * app, a `.test.ts` file seldom does. Every integration file takes the one
 * rate, so that only its size counts.
 */
const APP_RATE = 23
const PLAIN_RATE = 5

/**
 * The seconds a test file of `bytes` is expected to take.
 * @param {string} file
 * @param {number} bytes
 */
export function expectedSeconds(file, bytes) {
  const rate =
    file.endsWith('.tsx') && !isIntegration(file) ? APP_RATE : PLAIN_RATE
  return SLOW_FILES[file] ?? (bytes / 100_000) * rate
}

/**
 * The groups, longest expected first. Names break a tie by code unit, so every
 * machine orders them alike.
 * @template {{ name: string, expected: number }} Group
 * @param {readonly Group[]} groups
 * @returns {Group[]}
 */
export function orderGroups(groups) {
  return [...groups].sort(
    (a, b) =>
      b.expected - a.expected ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  )
}

/**
 * The groups shard `index` (from 1) of `count` runs, longest expected first.
 * Each group goes to the shard with the least expected time so far, the first
 * of them on a tie. Every shard works out the same deal, so together they run
 * each group once.
 * @template {{ name: string, expected: number }} Group
 * @param {readonly Group[]} groups
 * @param {{ index: number, count: number }} shard
 * @returns {Group[]}
 */
export function dealGroups(groups, { index, count }) {
  const loads = Array.from({ length: count }, () => 0)
  return orderGroups(groups).filter(group => {
    const least = loads.indexOf(Math.min(...loads))
    loads[least] += group.expected
    return least === index - 1
  })
}

/**
 * `i/n` as { index, count }, or the whole run when unset.
 * @param {string | undefined} value
 */
export function shardOf(value) {
  if (value == null || value === '') return { index: 1, count: 1 }
  const match = /^(\d+)\/(\d+)$/.exec(value)
  const index = Number(match?.[1])
  const count = Number(match?.[2])
  if (match == null || index < 1 || count < 1 || index > count)
    throw new Error(`Expected TS_TEST_SHARD to be i/n, got ${value}`)
  return { index, count }
}
