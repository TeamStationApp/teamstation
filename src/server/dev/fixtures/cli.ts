import { makeDatabase } from '../../db/database'
import { serverConfig } from '../../serverConfig'
import type { FixtureManifest, WorldContext } from './accounts'
import { makeNonce } from './accounts'
import { runAddPeople } from './addPeople'
import { DUMP_WORLD_MAILBOX, splitMailbox } from './address'
import { runAgeGate } from './ageGate'
import { runAutoSchedulerDivision } from './autoSchedulerDivision'
import { refuseRealAddresses, runBaseline } from './baseline'
import { runBrowserChat, runBrowserChatFamily } from './browserChat'
import { runChatBlocks } from './chatBlocks'
import { runChatLeague, runUmpireChat } from './chatLeague'
import { runChatRecovery } from './chatRecovery'
import { runCoachGame } from './coachGame'
import { runCoachPlan } from './coachPlan'
import { runConcurrentScoring } from './concurrentScoring'
import { runConversation } from './conversation'
import { runDefensiveSetup } from './defensiveSetup'
import { runDeviceApproval } from './deviceApproval'
import { runDisplayNames } from './displayNames'
import { runDivisionRefinements } from './divisionRefinements'
import {
  runEventGroups,
  runEventInfo,
  runEventInfoPeople,
  runEventSchedule,
  runGameForm
} from './eventGroups'
import { runExistingPlayer, runExistingPlayerGuest } from './existingPlayer'
import {
  runDefenseGaps,
  runEmptyDefense,
  runEventTags,
  runPickoffGame,
  runPriorRunner,
  runRosterPlayers
} from './fieldGames'
import { runGameHero } from './gameHero'
import { runGroupHierarchy } from './groupHierarchy'
import { runGuardians } from './guardians'
import { runHeadCoachDivision } from './headCoachDivision'
import { runHomeCards } from './homeCards'
import { runHomeLiveGame } from './homeLiveGame'
import { runIdentityFullWidth } from './identityFullWidth'
import {
  runGroupCorners,
  runGroupReview,
  runGroupReviewCatalog,
  runLeaguePair
} from './leaguePair'
import { runLineupGame } from './lineupGame'
import { runLongLists } from './longLists'
import { runMapVenue } from './mapVenue'
import { runMessaging, runMessagingDated } from './messaging'
import { runNamePrivacy } from './namePrivacy'
import { runNativeChat } from './nativeChat'
import { runObservabilityFunnel } from './observabilityFunnel'
import { runOfflineCache } from './offlineCache'
import { runPackedLeague, runPackedLeagueLimit } from './packedLeague'
import { runPendingHistory } from './pendingHistory'
import { runPeopleAffiliations } from './peopleAffiliations'
import { runPhoneChat } from './phoneChat'
import { runPilotPractices } from './pilotPractices'
import { runPlayerLayouts } from './playerLayouts'
import { runPlayerNames } from './playerNames'
import { runPlaysGame } from './playsGame'
import { runProductionShape } from './productionShape'
import { runPushTeam } from './pushTeam'
import { runRecapGame } from './recapGame'
import { runRefreshNotices } from './refreshNotices'
import { runReopenGames } from './reopenGames'
import { runReplayGames } from './replayGames'
import { runReplayLeague } from './replayLeague'
import { runRunLeagues } from './runLeagues'
import { runScoreboardGames } from './scoreboardGames'
import { runScoringField } from './scoringField'
import { runScoringGame } from './scoringGame'
import { runScoringPreview } from './scoringPreview'
import { runRosterEdit, runScoringSheets } from './scoringSheets'
import { runSearch } from './search'
import { runSeasonlessLeague } from './seasonlessLeague'
import { runSeasonPlayers } from './seasonPlayers'
import { runSettingsLeague } from './settingsLeague'
import { runSoftballGame } from './softballGame'
import { runSponsors } from './sponsors'
import { runStackTransitions } from './stackTransitions'
import { runStatsTables } from './statsTables'
import { runStepDown } from './stepDown'
import { runStreaming } from './streaming'
import { runTeamPlayers } from './teamPlayers'
import { runTeamRestoration } from './teamRestoration'
import { runTeamSchedule } from './teamSchedule'
import { runTeamWithRoster } from './teamWithRoster'
import { runTess } from './tess'
import { runUiTweaks } from './uiTweaks'
import { runUmpireLeaderboard } from './umpireLeaderboard'
import { runUmpireLeague } from './umpireLeague'
import { runUmpireDigest, runUmpireNotices } from './umpireNotices'
import { runUserIds } from './userIds'
import { runUserManagement } from './userManagement'
import { runWalkUp } from './walkUp'
import { runWebChat } from './webChat'

/**
 * Builds a database from nothing:
 *
 *   npm run fixtures -- <world> --json --mailbox <mailbox>
 *
 * It writes invented data, and refuses to run unless `testSettings` is true, which
 * production never sets. The manifest, with its passwords, goes to stdout and nowhere
 * else. A scenario's own world is read by the scenario and kept in memory.
 */
export const WORLDS: Record<
  string,
  (context: WorldContext) => Promise<FixtureManifest>
> = {
  'team-with-roster': runTeamWithRoster,
  streaming: runStreaming,
  'coach-game': runCoachGame,
  'concurrent-scoring': runConcurrentScoring,
  'defensive-setup': runDefensiveSetup,
  'event-groups': runEventGroups,
  'event-info': runEventInfo,
  'event-info-people': runEventInfoPeople,
  'event-schedule': runEventSchedule,
  'game-form': runGameForm,
  'existing-player': runExistingPlayer,
  'roster-players': runRosterPlayers,
  'defense-gaps': runDefenseGaps,
  'empty-defense': runEmptyDefense,
  'pickoff-game': runPickoffGame,
  'prior-runner': runPriorRunner,
  'event-tags': runEventTags,
  'existing-player-guest': runExistingPlayerGuest,
  'coach-plan': runCoachPlan,
  'lineup-game': runLineupGame,
  'player-names': runPlayerNames,
  'browser-chat': runBrowserChat,
  'browser-chat-family': runBrowserChatFamily,
  'chat-league': runChatLeague,
  'umpire-chat': runUmpireChat,
  'chat-recovery': runChatRecovery,
  'chat-blocks': runChatBlocks,
  'device-approval': runDeviceApproval,
  'phone-chat': runPhoneChat,
  'age-gate': runAgeGate,
  conversation: runConversation,
  'plays-game': runPlaysGame,
  'recap-game': runRecapGame,
  'packed-league': runPackedLeague,
  'packed-league-limit': runPackedLeagueLimit,
  'refresh-notices': runRefreshNotices,
  'player-layouts': runPlayerLayouts,
  'production-shape': runProductionShape,
  'replay-league': runReplayLeague,
  'scoreboard-games': runScoreboardGames,
  'pending-history': runPendingHistory,
  search: runSearch,
  sponsors: runSponsors,
  tess: runTess,
  'walk-up': runWalkUp,
  'web-chat': runWebChat,
  messaging: runMessaging,
  'messaging-dated': runMessagingDated,
  'replay-games': runReplayGames,
  'reopen-games': runReopenGames,
  'scoring-field': runScoringField,
  'scoring-game': runScoringGame,
  'scoring-preview': runScoringPreview,
  'scoring-sheets': runScoringSheets,
  'softball-game': runSoftballGame,
  'roster-edit': runRosterEdit,
  'auto-scheduler-division': runAutoSchedulerDivision,
  'run-leagues': runRunLeagues,
  'pilot-practices': runPilotPractices,
  'division-refinements': runDivisionRefinements,
  'settings-league': runSettingsLeague,
  'seasonless-league': runSeasonlessLeague,
  'season-players': runSeasonPlayers,
  'umpire-leaderboard': runUmpireLeaderboard,
  'umpire-league': runUmpireLeague,
  'user-ids': runUserIds,
  'group-hierarchy': runGroupHierarchy,
  'display-names': runDisplayNames,
  'people-affiliations': runPeopleAffiliations,
  'user-management': runUserManagement,
  'offline-cache': runOfflineCache,
  'push-team': runPushTeam,
  'umpire-notices': runUmpireNotices,
  'umpire-digest': runUmpireDigest,
  'observability-funnel': runObservabilityFunnel,
  'league-pair': runLeaguePair,
  'group-corners': runGroupCorners,
  'group-review': runGroupReview,
  'group-review-catalog': runGroupReviewCatalog,
  guardians: runGuardians,
  'name-privacy': runNamePrivacy,
  'add-people': runAddPeople,
  'head-coach-division': runHeadCoachDivision,
  'team-restoration': runTeamRestoration,
  'stats-tables': runStatsTables,
  'team-schedule': runTeamSchedule,
  'team-players': runTeamPlayers,
  'home-cards': runHomeCards,
  'stack-transitions': runStackTransitions,
  'game-hero': runGameHero,
  'ui-tweaks': runUiTweaks,
  'map-venue': runMapVenue,
  'home-live-game': runHomeLiveGame,
  'long-lists': runLongLists,
  'step-down': runStepDown,
  'native-chat': runNativeChat,
  'identity-full-width': runIdentityFullWidth
}

export function refuseWithoutTestSettings(testSettings: boolean): void {
  if (!testSettings) {
    throw new Error(
      'The fixtures script runs only where serverConfig.testSettings is true'
    )
  }
}

export interface FixtureArgs {
  world: string
  mailbox: string
}

export function parseFixtureArgs(argv: string[]): FixtureArgs {
  const at = argv.indexOf('--mailbox')
  const mailbox = at < 0 ? undefined : argv[at + 1]
  const world = argv.find(
    (arg, index) => !arg.startsWith('--') && (at < 0 || index !== at + 1)
  )
  if (world == null || mailbox == null) {
    throw new Error(
      'Usage: npm run fixtures -- <world> --json --mailbox <mailbox>'
    )
  }
  splitMailbox(mailbox)
  // Its own worlds only: `constructor` and the like are not one.
  if (world !== 'baseline' && !Object.hasOwn(WORLDS, world)) {
    throw new Error(`No fixture world "${world}"`)
  }
  return { world, mailbox }
}

/**
 * Runs one world against the configured database and returns its manifest.
 * Every world refuses a database holding an address that is not the
 * mailbox's.
 */
export async function runFixture(args: FixtureArgs): Promise<FixtureManifest> {
  refuseWithoutTestSettings(serverConfig.testSettings)
  const db = makeDatabase(serverConfig.databaseUrl)
  try {
    // The baseline reads the addresses once, for this and for its own use.
    if (args.world === 'baseline') return await runBaseline(db, args.mailbox)
    // A restored dump world's accounts are on its own test mailbox.
    await refuseRealAddresses(db, args.mailbox, [DUMP_WORLD_MAILBOX])
    return await WORLDS[args.world]({
      db,
      mailbox: args.mailbox,
      nonce: makeNonce()
    })
  } finally {
    await db.destroy()
  }
}

/** Prints the manifest, or why there is none, and returns the exit code. */
export async function runCli(
  argv: string[],
  out: Pick<Console, 'log' | 'error'> = console
): Promise<number> {
  // What a world's server code logs on the way (the stats builder's drain
  // says what it built) goes to standard error: standard output carries the
  // manifest alone, which the fault server's seed route parses.
  const log = console.log
  console.log = (...line: unknown[]) => {
    console.error(...line)
  }
  try {
    const manifest = await runFixture(parseFixtureArgs(argv))
    console.log = log
    out.log(JSON.stringify(manifest))
    return 0
  } catch (error) {
    console.log = log
    out.error(error instanceof Error ? error.message : String(error))
    return 1
  }
}

if (require.main === module) {
  runCli(process.argv.slice(2)).then(code => {
    process.exitCode = code
  }, console.error)
}
