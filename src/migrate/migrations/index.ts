import type { Migration } from '../runner'
import { migration001Identity } from './001identity'
import { migration002Content } from './002content'
import { migration003Operations } from './003operations'
import { migration004Migration } from './004migration'
import { migration005SeasonsWithoutLeague } from './005seasonsWithoutLeague'
import { migration006SeasonMembers } from './006seasonMembers'
import { migration007RateLimits } from './007rateLimits'
import { migration008MergedTeams } from './008mergedTeams'
import { migration009Images } from './009images'
import { migration010Credits } from './010credits'
import { migration011Cameras } from './011cameras'
import { migration012SignInLinks } from './012signInLinks'
import { migration013Live } from './013live'
import { migration014LiveIndex } from './014liveIndex'
import { migration015LiveStreamOwners } from './015liveStreamOwners'
import { migration017OpenFromIssue } from './017openFromIssue'
import { migration018NoLateBound } from './018noLateBound'
import { migration019Invites } from './019invites'
import { migration020InviteEmails } from './020inviteEmails'
import { migration021BatsThrows } from './021batsThrows'
import { migration022CreditIndex } from './022creditIndex'
import { migration023GameStats } from './023gameStats'
import { migration024SeasonInnings } from './024seasonInnings'
import { migration025ShortNamesInDescriptions } from './025shortNamesInDescriptions'
import { migration026DirectorUploads } from './026directorUploads'
import { migration027UploadStartedAt } from './027uploadStartedAt'
import { migration028UploadKeepsItsHistory } from './028uploadKeepsItsHistory'
import { migration029UploadStep } from './029uploadStep'
import { migration030ReplacementCanBeDeleted } from './030replacementCanBeDeleted'
import { migration031Scoring } from './031scoring'
import { migration033DropEventDescription } from './033dropEventDescription'
import { migration035EraInnings } from './035eraInnings'
import { migration036KeepArchivedResponses } from './036keepArchivedResponses'
import { migration037GameStatsState } from './037gameStatsState'
import { migration038CurrentPlay } from './038currentPlay'
import { migration039GumboEventTypes } from './039gumboEventTypes'
import { migration040LegacyEventTypes } from './040legacyEventTypes'
import { migration041ScheduleApi } from './041scheduleApi'
import { migration042FenceDistance } from './042fenceDistance'
import { migration043RoleFlags } from './043roleFlags'
import { migration044TeamDefaultLineup } from './044teamDefaultLineup'
import { migration045WalkUpSongs } from './045walkUpSongs'
import { migration046ExternalCleanup } from './046externalCleanup'
import { migration047TeamStation } from './047teamStation'
import { migration048DropStatRollups } from './048dropStatRollups'
import { migration049ExpandedStats } from './049expandedStats'
import { migration050CreationHierarchy } from './050creationHierarchy'
import { migration050OAuth } from './050oauth'
import { migration050TeamFollows } from './050teamFollows'
import { migration051EventTags } from './051eventTags'
import { migration051GuardiansAndAccounts } from './051guardiansAndAccounts'
import { migration051PersonalRequests } from './051personalRequests'
import { migration052Chat } from './052chat'
import { migration052SeasonGameRefinements } from './052seasonGameRefinements'
import { migration052SignOutMergedAccounts } from './052signOutMergedAccounts'
import { migration053ChatPreferences } from './053chatPreferences'
import { migration053Follows } from './053follows'
import { migration054AppOrigin } from './054appOrigin'
import { migration054AssistantRole } from './054assistantRole'
import { migration055GuardianRequests } from './055guardianRequests'
import { migration056OneMemberKind } from './056oneMemberKind'
import { migration057ChatMasterCompatibility } from './057chatMasterCompatibility'
import { migration057EventInfo } from './057eventInfo'
import { migration058EventDetails } from './058eventDetails'
import { migration059AccountMail } from './059accountMail'
import { migration060ScoreboardLog } from './060scoreboardLog'
import { migration061VideoWallTimeline } from './061videoWallTimeline'
import { migration062PhoneStreams } from './062phoneStreams'
import { migration063GameStarted } from './063gameStarted'
import { migration064MembershipRequests } from './064membershipRequests'
import { migration065RadarReadings } from './065radarReadings'
import { migration066GameGuests } from './066gameGuests'
import { migration067GameUnroster } from './067gameUnroster'
import { migration068ChatUserIdBridge } from './068chatUserIdBridge'
import { migration068GumboIds } from './068gumboIds'
import { migration069UserIds } from './069userIds'
import { migration070PlayerGumboIds } from './070playerGumboIds'
import { migration071DeletedAccounts } from './071deletedAccounts'
import { migration072NarrationAudio } from './072narrationAudio'
import { migration072SeasonDates } from './072seasonDates'
import { migration073SyncClock } from './073syncClock'
import { migration073UmpireManagement } from './073umpireManagement'
import { migration074OptionalUmpires } from './074optionalUmpires'
import { migration074SyncIdempotency } from './074syncIdempotency'
import { migration075ChatCanonicalUserIds } from './075chatCanonicalUserIds'
import { migration075UmpireTypes } from './075umpireTypes'
import { migration076UmpireNotes } from './076umpireNotes'
import { migration077AnalyticsEvents } from './077analyticsEvents'
import { migration077Venues } from './077venues'
import { migration078GameFields } from './078gameFields'
import { migration079SeasonScheduling } from './079seasonScheduling'
import { migration080SchedulePreviews } from './080schedulePreviews'
import { migration081TeamKeyedAvailability } from './081teamKeyedAvailability'
import { migration082GamePregame } from './082gamePregame'
import { migration083PlayGeneration } from './083playGeneration'
import { migration084GamePlayArchives } from './084gamePlayArchives'
import { migration085Tess } from './085tess'
import { migration086FieldSizes } from './086fieldSizes'
import { migration087LoginOffOnly } from './087loginOffOnly'
import { migration088ChatDirtyQueue } from './088chatDirtyQueue'
import { migration089UserApiKeys } from './089userApiKeys'
import { migration090PlateAppearances } from './090plateAppearances'
import { migration091StructuredCredits } from './091structuredCredits'
import { migration092PlayerNamesFromUsers } from './092playerNamesFromUsers'
import { migration093DefaultLineupIds } from './093defaultLineupIds'
import { migration094NotificationIds } from './094notificationIds'
import { migration095SpentCodeNames } from './095spentCodeNames'
import { migration096RosterCandidateNames } from './096rosterCandidateNames'
import { migration097NoticeRequests } from './097noticeRequests'
import { migration098PlayerNamePrivacy } from './098playerNamePrivacy'
import { migration099ChatLinkDecisions } from './099ChatLinkDecisions'
import { migration099TvLogin } from './099tvLogin'
import { migration100StreamManagement } from './100streamManagement'
import { migration101VideographerRequests } from './101videographerRequests'
import { migration102LocalCopyRemoved } from './102localCopyRemoved'
import { migration103TeamHeadCoach } from './103TeamHeadCoach'
import { migration104ManagerScheduling } from './104ManagerScheduling'
import { migration105ChatAgeConfirmations } from './105chatAgeConfirmations'
import { migration106TessCacheUsage } from './106tessCacheUsage'
import { migration107ChatUserBlocks } from './107chatUserBlocks'
import { migration108EventChildrenHold } from './108eventChildrenHold'
import { migration109TeamRosterVersions } from './109teamRosterVersions'
import { migration110DropSyncClock } from './110dropSyncClock'
import { migration111LiveChanges } from './111liveChanges'
import { migration111ScheduleWeekParts } from './111scheduleWeekParts'
import { migration112VideoSpaceSecret } from './112videoSpaceSecret'
import { migration113ChatHistoryRecovery } from './113chatHistoryRecovery'
import { migration113PlayingTimeRules } from './113playingTimeRules'
import { migration114GamePlans } from './114gamePlans'
import { migration115ScoringMutation } from './115scoringMutation'
import { migration116PitchingStrikes } from './116pitchingStrikes'
import { migration117ScoringAuthorship } from './117scoringAuthorship'
import { migration118DeviceSessions } from './118deviceSessions'
import { migration119DeviceScheduling } from './119deviceScheduling'
import { migration120DevicePreviews } from './120devicePreviews'
import { migration121DeviceResultHash } from './121deviceResultHash'
import { migration122ImportedRecords } from './122importedRecords'
import { migration123CoveredAdmins } from './123coveredAdmins'
import { migration124PushNotifications } from './124pushNotifications'
import { migration125SolverLimit } from './125solverLimit'
import { migration126GroupCoordinates } from './126groupCoordinates'
import { migration127AgeBands } from './127ageBands'
import { migration127LeagueUmpireChat } from './127leagueUmpireChat'
import { migration128ChatHiddenHistory } from './128chatHiddenHistory'
import { migration128UmpireAvailability } from './128umpireAvailability'
import { migration129DropChatAgeConfirmations } from './129dropChatAgeConfirmations'
import { migration129UmpireSort } from './129umpireSort'
import { migration130RefreshNotices } from './130refreshNotices'
import { migration130UmpireNotifications } from './130umpireNotifications'
import { migration131ScoreboardLateRows } from './131scoreboardLateRows'
import { migration131SponsorFeatures } from './131sponsorFeatures'
import { migration132NotificationInboxIndexes } from './132notificationInboxIndexes'
import { migration133BadgeNoticesHold } from './133badgeNoticesHold'
import { migration134TimedBlackouts } from './134timedBlackouts'
import { migration135LeagueFieldWindows } from './135leagueFieldWindows'
import { migration136PracticeOnlyFields } from './136practiceOnlyFields'
import { migration137PracticeSettings } from './137practiceSettings'
import { migration138PracticeRuns } from './138practiceRuns'
import { migration139ScheduleSends } from './139scheduleSends'
import { migration140ScheduleSummaryTeams } from './140scheduleSummaryTeams'
import { migration141VenueMainFields } from './141venueMainFields'
import { migration142OpenByDefault } from './142openByDefault'
import { migration145AccountMerges } from './145accountMerges'
import { migration146TessClearing } from './146tessClearing'
import { migration147TessChat } from './147tessChat'
import { migration148LeagueAssessments } from './148leagueAssessments'
import { migration149LeagueDrafts } from './149leagueDrafts'
import { migration150TessRegistrationPages } from './150tessRegistrationPages'
import { migration151LeagueAgeCutoff } from './151leagueAgeCutoff'
import { migration152LeaguePlayerRegistrations } from './152leaguePlayerRegistrations'
import { migration153DraftPickOrder } from './153draftPickOrder'
import { migration154LeagueAssessmentStates } from './154leagueAssessmentStates'
import { migration155LeaguePoolIdentitiesLeague } from './155leaguePoolIdentitiesLeague'
import { migration156SeasonsToDivisions } from './156seasonsToDivisions'
import { migration157ThinSeasons } from './157thinSeasons'
import { migration158SeasonPlayers } from './158seasonPlayers'
import { migration159SeasonDraftsAssessments } from './159seasonDraftsAssessments'
import { migration160PracticeWindows } from './160practiceWindows'
import { migration161FieldRanks } from './161fieldRanks'
import { migration162CrossSchedule } from './162crossSchedule'
import { migration163CrossDivisionGames } from './163crossDivisionGames'
import { migration164ScheduleIndexes } from './164scheduleIndexes'
import { migration165ManagedTeamsPlay } from './165managedTeamsPlay'
import { migration166GameRecaps } from './166gameRecaps'
import { migration167GameRules } from './167gameRules'
import { migration168LockScoredGames } from './168lockScoredGames'
import { migration169OfficialResults } from './169officialResults'
import { migration170GameTeamStats } from './170gameTeamStats'
import { migration171AdvancedStats } from './171advancedStats'
import { migration172SchedulePractices } from './172schedulePractices'
import { migration173SchedulePracticeIndex } from './173schedulePracticeIndex'

/** Every migration, in the order they were written. */
export const migrations: Migration[] = [
  migration001Identity,
  migration002Content,
  migration003Operations,
  migration004Migration,
  migration005SeasonsWithoutLeague,
  migration006SeasonMembers,
  migration007RateLimits,
  migration008MergedTeams,
  migration009Images,
  migration010Credits,
  migration011Cameras,
  migration012SignInLinks,
  migration013Live,
  migration014LiveIndex,
  migration015LiveStreamOwners,
  migration017OpenFromIssue,
  migration018NoLateBound,
  migration019Invites,
  migration020InviteEmails,
  migration021BatsThrows,
  migration022CreditIndex,
  migration023GameStats,
  migration024SeasonInnings,
  migration025ShortNamesInDescriptions,
  migration026DirectorUploads,
  migration027UploadStartedAt,
  migration028UploadKeepsItsHistory,
  migration029UploadStep,
  migration030ReplacementCanBeDeleted,
  migration031Scoring,
  migration033DropEventDescription,
  migration035EraInnings,
  migration036KeepArchivedResponses,
  migration037GameStatsState,
  migration038CurrentPlay,
  migration039GumboEventTypes,
  migration040LegacyEventTypes,
  migration041ScheduleApi,
  migration042FenceDistance,
  migration043RoleFlags,
  migration044TeamDefaultLineup,
  migration045WalkUpSongs,
  migration046ExternalCleanup,
  migration047TeamStation,
  migration048DropStatRollups,
  migration049ExpandedStats,
  migration050TeamFollows,
  migration051GuardiansAndAccounts,
  migration052Chat,
  migration053ChatPreferences,
  migration050CreationHierarchy,
  migration050OAuth,
  migration051EventTags,
  migration051PersonalRequests,
  migration052SeasonGameRefinements,
  migration052SignOutMergedAccounts,
  migration053Follows,
  migration054AppOrigin,
  migration054AssistantRole,
  migration055GuardianRequests,
  migration056OneMemberKind,
  migration057ChatMasterCompatibility,
  migration057EventInfo,
  migration058EventDetails,
  migration059AccountMail,
  migration060ScoreboardLog,
  migration061VideoWallTimeline,
  migration062PhoneStreams,
  migration063GameStarted,
  migration064MembershipRequests,
  migration065RadarReadings,
  migration066GameGuests,
  migration067GameUnroster,
  migration068ChatUserIdBridge,
  migration068GumboIds,
  migration069UserIds,
  migration070PlayerGumboIds,
  migration071DeletedAccounts,
  migration072NarrationAudio,
  migration072SeasonDates,
  migration073SyncClock,
  migration073UmpireManagement,
  migration074OptionalUmpires,
  migration074SyncIdempotency,
  migration075ChatCanonicalUserIds,
  migration075UmpireTypes,
  migration076UmpireNotes,
  migration077Venues,
  migration078GameFields,
  migration079SeasonScheduling,
  migration080SchedulePreviews,
  migration077AnalyticsEvents,
  migration081TeamKeyedAvailability,
  migration082GamePregame,
  migration083PlayGeneration,
  migration084GamePlayArchives,
  migration085Tess,
  migration086FieldSizes,
  migration087LoginOffOnly,
  migration088ChatDirtyQueue,
  migration089UserApiKeys,
  migration090PlateAppearances,
  migration091StructuredCredits,
  migration092PlayerNamesFromUsers,
  migration093DefaultLineupIds,
  migration094NotificationIds,
  migration095SpentCodeNames,
  migration096RosterCandidateNames,
  migration097NoticeRequests,
  migration098PlayerNamePrivacy,
  migration099ChatLinkDecisions,
  migration099TvLogin,
  migration100StreamManagement,
  migration101VideographerRequests,
  migration102LocalCopyRemoved,
  migration103TeamHeadCoach,
  migration104ManagerScheduling,
  migration105ChatAgeConfirmations,
  migration106TessCacheUsage,
  migration107ChatUserBlocks,
  migration108EventChildrenHold,
  migration109TeamRosterVersions,
  migration110DropSyncClock,
  migration111LiveChanges,
  migration111ScheduleWeekParts,
  migration112VideoSpaceSecret,
  migration113ChatHistoryRecovery,
  migration113PlayingTimeRules,
  migration114GamePlans,
  migration115ScoringMutation,
  migration116PitchingStrikes,
  migration117ScoringAuthorship,
  migration118DeviceSessions,
  migration119DeviceScheduling,
  migration120DevicePreviews,
  migration121DeviceResultHash,
  migration122ImportedRecords,
  migration123CoveredAdmins,
  migration124PushNotifications,
  migration125SolverLimit,
  migration126GroupCoordinates,
  migration127AgeBands,
  migration127LeagueUmpireChat,
  migration128ChatHiddenHistory,
  migration128UmpireAvailability,
  migration129DropChatAgeConfirmations,
  migration129UmpireSort,
  migration130RefreshNotices,
  migration130UmpireNotifications,
  migration131ScoreboardLateRows,
  migration131SponsorFeatures,
  migration132NotificationInboxIndexes,
  migration133BadgeNoticesHold,
  migration134TimedBlackouts,
  migration135LeagueFieldWindows,
  migration136PracticeOnlyFields,
  migration137PracticeSettings,
  migration138PracticeRuns,
  migration139ScheduleSends,
  migration140ScheduleSummaryTeams,
  migration141VenueMainFields,
  migration142OpenByDefault,
  migration145AccountMerges,
  migration146TessClearing,
  migration147TessChat,
  migration148LeagueAssessments,
  migration149LeagueDrafts,
  migration150TessRegistrationPages,
  migration151LeagueAgeCutoff,
  migration152LeaguePlayerRegistrations,
  migration153DraftPickOrder,
  migration154LeagueAssessmentStates,
  migration155LeaguePoolIdentitiesLeague,
  migration156SeasonsToDivisions,
  migration157ThinSeasons,
  migration158SeasonPlayers,
  migration159SeasonDraftsAssessments,
  migration160PracticeWindows,
  migration161FieldRanks,
  migration162CrossSchedule,
  migration163CrossDivisionGames,
  migration164ScheduleIndexes,
  migration165ManagedTeamsPlay,
  migration166GameRecaps,
  migration167GameRules,
  migration168LockScoredGames,
  migration169OfficialResults,
  migration170GameTeamStats,
  migration171AdvancedStats,
  migration172SchedulePractices,
  migration173SchedulePracticeIndex
]
