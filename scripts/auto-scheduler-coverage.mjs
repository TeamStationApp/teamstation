// The coverage gate for the Division Auto-Scheduler: venues and fields, games
// on fields, division scheduling settings and the scheduler. Every changed
// runtime line of `src/**/*.ts(x)` since TS_COVERAGE_BASE is measured, each
// file and the total, and every file the branch adds on its own.
//
//   TS_COVERAGE_BASE=$(git merge-base origin/develop HEAD) \
//     npm run coverage.autoScheduler -- --unit
//
// Its gate is `--unit`, at 90%: the `.test.ts` suites in `tsSuites` and the
// `.test.tsx` suites in `appSuites`, each bundled alone. A changed file no
// suite loaded fails.
//
// The combined gate (95%, the unit counters merged with a web end-to-end
// run's browser and server counters) is retired for the Auto-Scheduler: its
// end-to-end tests are the `schedule/auto-scheduler/*` specs, which run in
// the end-to-end runner and record no counters here, so a run that is neither
// `--unit` nor manager mode refuses. Manager mode
// (`TS_MANAGER_COACH_COVERAGE=1`, `scripts/manager-coach-coverage.mjs`) keeps
// it: it sets TS_AUTO_SCHEDULER_BROWSER_COVERAGE (istanbul JSON) and
// TS_AUTO_SCHEDULER_SERVER_COVERAGE (a NODE_V8_COVERAGE directory) to its own
// counters. Counters are merged, never percentages.
//
// Migrations are measured: their up and down tests load them. Test code,
// `src/test/**`, end-to-end files, fixtures, type-only declarations and the
// server's entry point (`src/server/index.ts`) are not. A milestone that
// adds a suite adds it here.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { build } from 'esbuild'
import ts from 'typescript'

import { ASSET_LOADER } from '../src/esbuildLoaders.mjs'
import { coverageSource } from './coverage-source.mjs'
import { pagedListStandInPlugin } from './pagedListStandInPlugin.mjs'
import { webSettings } from './web-build-settings.mjs'

const unitOnly = process.argv.includes('--unit')
const minimum = unitOnly ? 90 : 95

if (!unitOnly && process.env.TS_MANAGER_COACH_COVERAGE !== '1') {
  console.error(
    'the combined auto-scheduler gate is retired: its specs run in the end-to-end runner; run --unit'
  )
  process.exit(1)
}

/** The `.test.ts` suites, run together under mocha. */
const tsSuites = [
  'src/server/autoScheduler/send.unit.test.ts',
  'src/server/groups/requestDecisions.unit.test.ts',
  'src/server/schedule/pendingProjection.unit.test.ts',
  'src/server/notifications/inbox.unit.test.ts',
  'src/server/notifications/pendingRequests.test.ts',
  'src/server/notifications/inboxProjection.test.ts',
  'src/migrate/practiceSchedulingMigrations.unit.test.ts',
  'src/common/api.test.ts',
  'src/common/practiceScheduler/device.test.ts',
  'src/server/venues/teamEventHolds.unit.test.ts',
  'src/server/autoScheduler/clear.unit.test.ts',
  'src/server/autoScheduler/managerDecisions.test.ts',
  'src/server/schedule/visibleGames.unit.test.ts',
  'src/server/routes/schedulePreviewRoutes.unit.test.ts',
  'src/common/gameApprovals.test.ts',
  'src/server/autoScheduler/practices.unit.test.ts',
  'src/server/autoScheduler/practiceInput.unit.test.ts',
  'src/server/routes/practicePreviewRoutes.unit.test.ts',
  'src/server/middleware/apiRateLimits.test.ts',
  'src/server/routes/eventInfoWarnings.unit.test.ts',
  'src/server/events/teamEventDivisions.unit.test.ts',
  'src/common/practiceSettings.test.ts',
  'src/common/practiceScheduler/buildPractices.test.ts',
  // Practice Scheduling 2: the week of schedule blocks' geometry.
  'src/app/components/weekScheduleGeometry.test.ts',
  'src/server/scheduler/practiceSettings.unit.test.ts',
  'src/common/blackouts.test.ts',
  'src/common/leagueFieldWindows.test.ts',
  'src/common/clockText.test.ts',
  // Practice Scheduling 2: the week of schedule blocks' draft and its bursts.
  'src/app/components/weekScheduleDraft.test.ts',
  'src/server/venues/leagueFieldWindows.unit.test.ts',
  'src/server/routes/schedulingSetupRoutes.unit.test.ts',
  'src/server/autoScheduler/blackoutBookings.unit.test.ts',
  'src/server/venues/fieldWarnings.unit.test.ts',
  'src/server/venues/venues.unit.test.ts',
  // M1: the venue registry, availability and ownership.
  'src/migrate/migrations/077venues.integration.test.ts',
  'src/migrate/migrations/141venueMainFields.integration.test.ts',
  'src/migrate/migrations/142openByDefault.integration.test.ts',
  'src/server/venues/mainFields.unit.test.ts',
  'src/app/web/mapFrame.test.ts',
  'src/common/fieldAvailability.test.ts',
  'src/common/calendarDates.test.ts',
  'src/common/eventSchedule.test.ts',
  'src/common/venues.test.ts',
  'src/server/venues/ownership.integration.test.ts',
  // M2: the venue API, photos and notifications.
  'src/server/routes/venues.integration.test.ts',
  'src/server/notifications/venueNotifications.integration.test.ts',
  'src/server/location/googlePlaces.test.ts',
  // No map and no suggestions while Google Places is down, and the
  // geocoder's own busy refusal kept apart from it.
  'src/server/location/eventGeocoder.unit.test.ts',
  'src/server/routes/eventLocation.unit.test.ts',
  'src/server/routes/location.unit.test.ts',
  // A phone keeps an event's point through a Google outage.
  'src/app/sync/cachingClient.test.ts',
  // A Google outage reported to crash reporting at a slow rate.
  'src/server/location/googleOutage.unit.test.ts',
  'src/server/media/images.integration.test.ts',
  'src/server/openapi.test.ts',
  'src/server/jsonBody.integration.test.ts',
  'src/server/jsonBody.unit.test.ts',
  'src/common/api.venues.test.ts',
  // M3: the Field Manager, venue and field screens.
  'src/app/platform/currentPosition.test.ts',
  // M4: games on fields, warnings and notifications.
  'src/migrate/migrations/078gameFields.integration.test.ts',
  'src/server/venues/gameFields.integration.test.ts',
  'src/server/admin/mergeTeams.integration.test.ts',
  'src/server/schedule/gameApprovals.integration.test.ts',
  'src/server/events/eventInfo.integration.test.ts',
  'src/server/routes/schedule.integration.test.ts',
  'src/app/screens/gameDraft.fields.test.ts',
  // M5: exhibition teams, division settings and the setup.
  'src/migrate/migrations/079seasonScheduling.integration.test.ts',
  'src/common/schedulingChecks.test.ts',
  'src/server/routes/schedulingSetup.integration.test.ts',
  'src/server/routes/divisionReaders.integration.test.ts',
  'src/server/admin/mergeTeamsDivisionFlags.integration.test.ts',
  'src/common/api.scheduling.test.ts',
  // M6: the scheduler.
  'src/migrate/migrations/080schedulePreviews.integration.test.ts',
  // The Auto-Scheduler's kept TypeScript: context, slots, rules, scores and
  // the cause wording.
  'src/common/autoScheduler/*.test.ts',
  'src/server/routes/schedulePreviews.integration.test.ts',
  'src/server/autoScheduler/publish.integration.test.ts',
  'src/server/autoScheduler/reschedule.integration.test.ts',
  'src/server/autoScheduler/rules.test.ts',
  'src/server/autoScheduler/managerPreview.unit.test.ts',
  'src/server/autoScheduler/deviceValidation.unit.test.ts',
  'src/server/auth/apiKeyFamilies.test.ts',
  'src/server/autoScheduler/devicePreview.unit.test.ts',
  'src/server/autoScheduler/previews.unit.test.ts',
  'src/common/schedulePreviews.test.ts',
  'src/server/scheduler/deviceSettings.unit.test.ts',
  'src/server/scheduler/managerSetup.unit.test.ts',
  'src/server/routes/devicePreviews.unit.test.ts',
  'src/common/deviceScheduling.test.ts',
  'src/common/observability/errors.test.ts',
  'src/server/routes/deviceScheduling.integration.test.ts',
  'src/server/routes/devicePreviews.integration.test.ts',
  // Fixes M2: a division is dates, scheduled in each field’s local time.
  'src/common/eventTime.test.ts',
  'src/common/timeRange.test.ts',
  // Games and practices built together: what a run plans, and what a
  // preview keeps of its practices.
  'src/common/practiceScheduler/planned.test.ts',
  'src/common/schedulePreviewPractices.test.ts',
  'src/server/autoScheduler/practiceView.unit.test.ts',
  'src/server/autoScheduler/schedulePractices.unit.test.ts',
  'src/server/autoScheduler/schedulePractices.integration.test.ts',
  'src/migrate/migrations/172schedulePractices.integration.test.ts',
  'src/migrate/migrations/173schedulePracticeIndex.integration.test.ts',
  'src/common/divisionScheduling.test.ts',
  // A division's standings, with its crossovers' sides.
  'src/common/divisionStandings.test.ts',
  'src/server/groups/authority.integration.test.ts',
  'src/server/groups/parentTerms.integration.test.ts',
  // Fixes M5: T-ball as a size of its own, and the add icon in the phone font.
  'src/migrate/migrations/086fieldSizes.integration.test.ts',
  'src/app/components/iconFont.test.ts',
  // The keyboard asked for again by a field that has the focus.
  'src/app/components/focusAgain.native.test.ts',
  // Fixes M8: the pin map's Google-only document.
  'src/app/components/pinMapDocument.test.ts',
  // Practice Scheduling 4: an event's map with no OpenStreetMap fallback.
  'src/app/components/googleMapDocument.test.ts',
  // Fixes M9: the field on a game's Info tab, and directions to its point.
  'src/common/eventInfo.test.ts',
  'src/app/platform/eventDirections.test.ts',
  'src/app/platform/eventDirections.web.test.ts',
  // Preview calendar M3: filters, field labels and the weeks.
  'src/app/screens/schedulePreviewCalendar.test.ts',
  // Exact only M5: the C++ engine through its Node addon (capacity.test.ts
  // is under the glob above); the pinned sources, doctest's and
  // Emscripten's among them.
  'src/common/scheduler/engine.test.ts',
  'src/test/highsSource.integration.test.ts',
  // Exact only M6: the web's worker and wrapper, the phones' module and
  // wrapper, and the bundled app tests' mapping to the Node engine.
  'src/common/scheduler/engine.web.test.ts',
  'src/app/platform/schedulerWorker.test.ts',
  'src/app/scheduling/NativeScheduler.test.ts',
  'src/test/chatCoreResolvePlugin.test.ts',
  // Exact only M8: the build modal's log, and the solver limit's column.
  'src/app/scheduling/buildLog.test.ts',
  // The develop phone build, which alone carries the modal's full log.
  'src/app/platform/developBuild.test.ts',
  'src/migrate/migrations/125solverLimit.integration.test.ts',
  // Exact only M11: a publication's recipients and rights, read once.
  'src/server/groups/recipients.unit.test.ts',
  'src/server/autoScheduler/publishRolesRead.unit.test.ts',
  'src/server/schedule/proposeGames.unit.test.ts',
  'src/server/schedule/scheduleGames.unit.test.ts',
  // The umpire recheck for many published games from one read.
  'src/server/umpires/assignments.unit.test.ts',
  'src/server/umpires/revalidation.integration.test.ts',
  // Practice Scheduling 3: the dark button's colours, and the address a
  // division's date range once had.
  'src/app/theme/tokens.test.ts',
  'src/app/navigation/routes.test.ts',
  // A venue registered from its place's own screen is still that screen.
  'src/app/navigation/stackScene.test.ts',
  // Practice Scheduling 4: who owns a venue, and a division's practice saves
  // waited for before their count is read back.
  'src/server/venues/ownership.unit.test.ts',
  'src/app/screens/practiceSettingsWrites.test.ts',
  // Practice Scheduling 6: practices that share a slot, built, published and
  // sent, and the practice settings' table.
  'src/server/autoScheduler/practices.integration.test.ts',
  'src/migrate/migrations/137practiceSettings.integration.test.ts',
  // Practice Scheduling 7: a venue's owners' bookings first on its fields,
  // the warnings for a game booked over and the times other leagues keep.
  'src/common/practicePreviews.test.ts',
  'src/server/autoScheduler/snapshot.unit.test.ts',
  'src/server/venues/occupancy.unit.test.ts',
  'src/server/autoScheduler/publishBatched.integration.test.ts',
  'src/migrate/migrations/138practiceRuns.integration.test.ts',
  // Practice Scheduling 7: every league's times for a field, read by anyone
  // signed in and given in short.
  'src/common/leagueTimesSummary.test.ts',
  'src/server/routes/leagueTimesRoutes.unit.test.ts',
  // Exhibition leaves the Auto-Scheduler: a flagged team is a participant.
  'src/server/scheduler/setup.unit.test.ts',
  // Practice settings move onto each date window, with teams' preferred times.
  'src/migrate/migrations/160practiceWindows.integration.test.ts',
  // Field priorities (their rules are under the autoScheduler glob above) and
  // every division's teams in one batch.
  'src/migrate/migrations/161fieldRanks.integration.test.ts',
  // The leagues, seasons and fields of a run.
  'src/migrate/migrations/162crossSchedule.integration.test.ts',
  'src/app/scheduling/schedulerRun.test.ts',
  'src/common/seasons.test.ts',
  'src/common/search/types.test.ts',
  'src/server/search/gather.test.ts',
  'src/server/search/engine.unit.test.ts',
  'src/server/search/readerCache.test.ts',
  'src/server/stats/divisionTeams.unit.test.ts',
  // Games between two divisions of a run: published, counted, sent and
  // cleared across its leagues.
  'src/server/groups/publicSummary.unit.test.ts',
  'src/migrate/migrations/163crossDivisionGames.integration.test.ts',
  'src/migrate/migrations/164scheduleIndexes.integration.test.ts',
  'src/server/autoScheduler/send.integration.test.ts',
  'src/server/autoScheduler/placementChecks.unit.test.ts',
  'src/server/autoScheduler/propose.unit.test.ts',
  'src/server/seasons/crossDivision.unit.test.ts',
  'src/server/seasons/teamDivision.unit.test.ts',
  'src/server/stats/records.unit.test.ts',
  'src/server/stats/rows.unit.test.ts',
  'src/server/routes/stats.unit.test.ts',
  'src/server/routes/routeArgs.unit.test.ts',
  'src/server/socket/gameFigures.unit.test.ts'
]

if (unitOnly) {
  const unitSuites = tsSuites.filter(path => !path.includes('.integration.'))
  tsSuites.splice(0, tsSuites.length, ...unitSuites)
}

/** The `.test.tsx` suites, each bundled alone. */
const appSuites = [
  // M3: the Field Manager, venue and field screens.
  'src/app/App.fieldManager.test.tsx',
  'src/app/screens/FieldManagerScreen.test.tsx',
  'src/app/screens/VenueScreen.test.tsx',
  'src/app/screens/FieldScreen.test.tsx',
  // The setting rows those screens hold, and the umpire screen's beside them.
  'src/app/components/settings/settingRows.test.tsx',
  'src/app/umpires/notificationsScreen.test.tsx',
  'src/app/umpires/management.test.tsx',
  // Their buttons, eased as a write holds them.
  'src/app/components/EasedHolds.test.tsx',
  // The confirmation those screens ask.
  'src/app/components/relationshipLists.test.tsx',
  'src/app/scoring/plan/PlanTab.test.tsx',
  // Those whose rows go with the write they ask for, and the setting all read.
  'src/app/screens/DivisionParticipations.test.tsx',
  'src/app/screens/relationshipAccess.test.tsx',
  'src/app/components/useMotionPreference.test.tsx',
  'src/app/components/PinMap.test.tsx',
  'src/app/components/MapFrame.test.tsx',
  // Practice Scheduling 4: an event's map draws nothing when Google's cannot.
  'src/app/components/EventMap.test.tsx',
  'src/app/components/EventMap.native.test.tsx',
  'src/app/components/EventMap.android.test.tsx',
  'src/app/components/DateWindowsEditor.test.tsx',
  // Practice Scheduling 2: the week of schedule blocks.
  'src/app/components/WeekScheduleBlocks.test.tsx',
  // The input its fields and the text fields draw, which locks and unlocks.
  'src/app/components/LockableInput.test.tsx',
  'src/app/components/TextField.test.tsx',
  'src/app/platform/currentPosition.native.test.tsx',
  // M4: the game form's Field row and the Info tab's warnings.
  'src/app/screens/GameFormScreen.fieldPicker.test.tsx',
  'src/app/screens/EventInfoTab.test.tsx',
  // The event page hands the Info tab's notices to the shell's toast.
  'src/app/screens/GameScreen.eventInfo.test.tsx',
  'src/app/screens/GameFormScreen.create.test.tsx',
  'src/app/screens/GameFormScreen.edit.test.tsx',
  'src/app/components/EventVenueFields.test.tsx',
  // M5: the setup, its grid and a division's detail.
  'src/app/screens/AutoSchedulerScreen.test.tsx',
  'src/app/screens/DivisionScheduleGrid.test.tsx',
  'src/app/screens/InterleagueGamesTable.test.tsx',
  'src/app/screens/ScheduleDivisionScreen.test.tsx',
  'src/app/screens/PracticePreviewScreen.test.tsx',
  'src/app/screens/DivisionPracticesScreen.test.tsx',
  'src/app/components/EventScheduleFields.test.tsx',
  // M6: the preview screen.
  'src/app/components/ChoiceScene.test.tsx',
  'src/app/screens/SchedulePreviewScreen.test.tsx',
  'src/app/screens/SchedulePreviewScreen.glass.test.tsx',
  // Fixes M1: the league page's Auto-Scheduler row and the grid's cells.
  'src/app/components/GridNumberCell.test.tsx',
  'src/app/components/WideTable.test.tsx',
  'src/app/components/WideTableTitle.test.tsx',
  'src/app/hooks/useLatestSave.test.tsx',
  'src/app/components/VerticalToggle.test.tsx',
  // Practice Scheduling 2: the week of schedule blocks' frame and track.
  'src/app/components/WeekScheduleFrame.test.tsx',
  'src/app/components/WeekScheduleTrack.test.tsx',
  'src/app/components/WeekScheduleTrack.native.test.tsx',
  // Practice Scheduling 2: Search, whose drag dismissal Screen's browser
  // scroll change leaves to the apps.
  'src/app/App.searchTab.test.tsx',
  'src/app/screens/LeaguePage.test.tsx',
  // Fixes M4: blackout ranges.
  'src/app/components/BlackoutDatesEditor.test.tsx',
  // Fixes M6: any registry field for a run, through the picker's field mode.
  'src/app/screens/FieldPickerScene.test.tsx',
  // Fixes M9: the native directions to a field's point.
  'src/app/platform/eventDirections.native.test.tsx',
  // Preview calendar M2: the small, stacked filter pills.
  'src/app/components/PillTabs.test.tsx',
  'src/app/components/pillGeometry.test.tsx',
  // Exact only M8: the schedule build modal.
  'src/app/components/ScheduleBuildModal.test.tsx',
  // Practice Scheduling 3: one Dates row and its calendar, the add pills, and
  // the screens that choose a date range.
  'src/app/components/DateRangeRow.test.tsx',
  'src/app/components/DateRangePicker.test.tsx',
  'src/app/components/BluePillButton.test.tsx',
  'src/app/components/Button.test.tsx',
  'src/app/components/AddEventCard.test.tsx',
  'src/app/screens/ScheduleClearSheet.test.tsx',
  'src/app/screens/ScheduleSendSheet.test.tsx',
  'src/app/screens/GroupSettingsScreen.test.tsx',
  'src/app/App.teamRoutes.test.tsx',
  'src/app/screens/groupCreation.test.tsx',
  // Practice Scheduling 4: numbered step headers, the size rows and photos
  // changed in place.
  'src/app/components/StepHeader.test.tsx',
  'src/app/components/SectionHeader.test.tsx',
  'src/app/components/CheckRow.test.tsx',
  'src/app/components/EditBadge.test.tsx',
  'src/app/components/PlacePhoto.test.tsx',
  // Practice Scheduling 7: the field's list of every league's times, and a
  // league's own screen for them.
  'src/app/screens/LeagueTimeWindowsList.test.tsx',
  'src/app/screens/LeagueFieldTimesScreen.test.tsx',
  // Their sections' motion, and the shell's toast.
  'src/app/components/ChoiceSheet.test.tsx',
  'src/app/components/Reveal.test.tsx',
  'src/app/components/pacedMotion.test.tsx',
  'src/app/components/usePinnedHead.native.test.tsx',
  'src/app/components/Moved.test.tsx',
  'src/app/components/presenceMotion.test.tsx',
  'src/app/components/modalPresence.test.tsx',
  'src/app/components/SuccessToast.test.tsx',
  // The table typed in place, and the preferred practice times on it.
  'src/app/components/SpreadsheetTable.test.tsx',
  'src/app/components/PreferredTimesTable.test.tsx',
  'src/app/components/Checkbox.test.tsx',
  // The field priority table, and its screen.
  'src/app/components/PriorityRankTable.test.tsx',
  'src/app/screens/FieldRanksScreen.test.tsx',
  'src/app/components/NameLine.test.tsx',
  // The leagues, seasons and fields of a run.
  'src/app/screens/LeagueSearchScreen.test.tsx',
  'src/app/screens/NeedsSeason.test.tsx',
  'src/app/screens/SeasonPickScreen.test.tsx',
  'src/app/screens/SeasonScreen.test.tsx',
  'src/app/components/GroupSearchCard.test.tsx',
  // The division groups of a run, and their table.
  'src/app/screens/GroupDivisionsScreen.test.tsx',
  'src/app/screens/GroupScheduleTable.test.tsx',
  // The division page's standings and statistics, with and without exhibitions.
  'src/app/screens/DivisionPresentation.test.tsx'
]

if (process.env.TS_MANAGER_COACH_COVERAGE === '1') {
  const isolatedSuites = [
    'src/migrate/managerMigrations.unit.test.ts',
    'src/server/admin/headCoachMerges.unit.test.ts',
    'src/server/scheduler/managerSetup.unit.test.ts',
    'src/server/autoScheduler/managerDecisions.test.ts',
    'src/server/autoScheduler/managerPreview.unit.test.ts',
    'src/server/autoScheduler/deviceValidation.unit.test.ts',
    'src/server/auth/apiKeyFamilies.test.ts',
    'src/server/routes/headCoach.unit.test.ts',
    'src/server/teams/headCoachViews.unit.test.ts',
    'src/server/teams/onPeopleList.unit.test.ts',
    'src/server/autoScheduler/rules.test.ts',
    'src/server/openapi.test.ts',
    'src/common/eventInfo.test.ts',
    'src/common/autoScheduler/*.test.ts',
    'src/common/api.scheduling.test.ts',
    'src/common/divisionScheduling.test.ts',
    'src/common/api.test.ts'
  ]
  const integrationSuites = [
    'src/migrate/runner.integration.test.ts',
    'src/server/routes/people.integration.test.ts',
    'src/server/routes/follows.integration.test.ts',
    'src/server/teams/teamHeadCoach.integration.test.ts',
    'src/server/admin/people.integration.test.ts',
    'src/server/graphql/graphql.integration.test.ts',
    'src/server/groups/publicSummary.integration.test.ts',
    'src/server/routes/manage.integration.test.ts',
    'src/server/groups/teamMerge.integration.test.ts',
    'src/server/teams/teamRoster.integration.test.ts',
    'src/server/events/eventInfo.integration.test.ts',
    'src/server/routes/schedulingSetup.integration.test.ts',
    'src/server/routes/schedulePreviews.integration.test.ts',
    'src/common/deviceScheduling.test.ts',
    'src/server/routes/deviceScheduling.integration.test.ts',
    'src/server/routes/devicePreviews.integration.test.ts',
    'src/server/autoScheduler/publish.integration.test.ts',
    'src/server/autoScheduler/reschedule.integration.test.ts',
    'src/server/venues/gameFields.integration.test.ts'
  ]
  const suites = unitOnly
    ? isolatedSuites
    : process.argv.includes('--reuse-unit')
      ? integrationSuites
      : [...isolatedSuites, ...integrationSuites]
  tsSuites.splice(0, tsSuites.length, ...suites)
  appSuites.splice(
    0,
    appSuites.length,
    'src/app/screens/PersonProfileScreen.test.tsx',
    'src/app/screens/PublicTeamContent.test.tsx',
    'src/app/screens/PlayerScreen.test.tsx',
    'src/app/screens/TeamScreen.test.tsx',
    'src/app/screens/eventAttendance.test.tsx',
    'src/app/screens/AutoSchedulerScreen.test.tsx'
  )
}

const base = process.env.TS_COVERAGE_BASE
if (base == null)
  throw new Error('Set TS_COVERAGE_BASE to the branch base (git merge-base)')
const manager = process.env.TS_MANAGER_COACH_COVERAGE === '1'
const reuseUnitRuns = manager && process.argv.includes('--reuse-unit')
// Manager mode's combined run reads the browser and server counters its
// end-to-end run recorded.
const serverCoverage = process.env.TS_AUTO_SCHEDULER_SERVER_COVERAGE
const browserCoverage = process.env.TS_AUTO_SCHEDULER_BROWSER_COVERAGE
const report = resolve(manager ? 'coverage/manager' : 'coverage/autoScheduler')
const source = coverageSource()
function verifySource() {
  if (
    source !== coverageSource() ||
    (process.env.TS_MANAGER_SOURCE != null &&
      process.env.TS_MANAGER_SOURCE !== source)
  )
    throw new Error('Source changed during coverage collection')
}
function readUnitCounters() {
  const proof = JSON.parse(
    readFileSync(resolve(report, 'unit-source.json'), 'utf8')
  )
  const data = readFileSync(resolve(report, 'unit.json'))
  if (
    proof.source !== source ||
    proof.hash !== createHash('sha256').update(data).digest('hex')
  )
    throw new Error('Unit coverage counters do not match this source revision')
  return JSON.parse(data)
}
verifySource()
const reusableUnit = reuseUnitRuns ? readUnitCounters() : null
const temp = resolve(report, reuseUnitRuns ? 'e2e-tmp' : 'tmp')
rmSync(temp, { recursive: true, force: true })
rmSync(resolve(report, 'coverage-final.json'), { force: true })
mkdirSync(temp, { recursive: true })
const bundles = resolve(
  manager ? 'lib/manager-coach-tests' : 'lib/autoScheduler-tests'
)
rmSync(bundles, { recursive: true, force: true })
mkdirSync(bundles, { recursive: true })

const failedSuites = []
function run(command, args, extraEnv = {}) {
  console.log('$', command, ...args)
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv }
  })
  if (result.status !== 0) failedSuites.push(`${command} ${args.join(' ')}`)
}
function git(args) {
  const result = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 1e9 })
  if (result.status !== 0) throw new Error(result.stderr)
  return result.stdout
}
const lines = text => text.split('\n').filter(line => line !== '')

// Type declarations and forwarding exports have no executable source lines.
function hasExecutableSource(path) {
  const source = ts.createSourceFile(
    path,
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.Latest,
    true
  )
  return source.statements.some(
    statement =>
      !ts.isInterfaceDeclaration(statement) &&
      !ts.isTypeAliasDeclaration(statement) &&
      !ts.isExportDeclaration(statement) &&
      !(
        ts.isImportDeclaration(statement) &&
        statement.importClause?.isTypeOnly === true
      )
  )
}
const eligible = path =>
  /^src\/.+\.tsx?$/.test(path) &&
  existsSync(path) &&
  !path.endsWith('.d.ts') &&
  !/\.(test|spec|e2e|integration|models)\./.test(path) &&
  !path.startsWith('src/test/') &&
  !path.startsWith('src/server/dev/') &&
  path !== 'src/server/db/database.ts' &&
  // The server's entry point, which only a deployed server runs; the
  // harnesses mount the same routers. coverage.changed.server leaves it out
  // for the same reason.
  path !== 'src/server/index.ts' &&
  hasExecutableSource(path)

const changed = lines(git(['diff', '--name-only', '--diff-filter=d', base]))
const added = lines(git(['diff', '--name-only', '--diff-filter=A', base]))
const untracked = lines(git(['ls-files', '--others', '--exclude-standard']))
const paths = [...new Set([...changed, ...untracked])].filter(eligible).sort()

if (!reuseUnitRuns) {
  for (const [index, suite] of appSuites.entries()) {
    await build({
      ...webSettings,
      plugins: [...webSettings.plugins, pagedListStandInPlugin()],
      alias: {
        ...webSettings.alias,
        'react-native-webview': './src/test/eventWebViewStub.tsx',
        'react-native-maps': './src/test/eventNativeMapStub.tsx',
        '@react-native-clipboard/clipboard': './src/test/eventClipboardStub.ts',
        '@react-native-community/geolocation': './src/test/geolocationStub.ts',
        '@react-native/assets-registry/registry':
          'react-native-web/dist/modules/AssetRegistry'
      },
      stdin: {
        // In a suite of its own, as build-scoring-tests.mjs loads it: a hook the
        // file declares outside its describe blocks then runs before the shared
        // clean-up empties the page, so it can still unmount what it drew.
        contents: `import { describe } from 'mocha'\ndescribe('', () => {\n  require('./${suite}')\n})`,
        resolveDir: process.cwd(),
        sourcefile: `auto-scheduler-test-${index}.ts`
      },
      outfile: resolve(bundles, `${index}.cjs`),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      sourcemap: true,
      jsx: 'automatic',
      external: [
        'react',
        'react-dom',
        'three',
        '@react-three/fiber',
        '@react-three/test-renderer',
        'jsdom',
        'mocha',
        'chai'
      ],
      define: {
        __DEV__: 'true',
        TS_API_BASE_URL: JSON.stringify('/api/v1'),
        'process.env.TS_SENTRY_DSN': JSON.stringify(''),
        'process.env.TS_SENTRY_CRASH_DSN': JSON.stringify(''),
        'process.env.NODE_ENV': JSON.stringify('test')
      },
      loader: ASSET_LOADER
    })
  }
}
const mocha = 'node_modules/.bin/mocha'
const setup = ['-r', 'sucrase/register', '-r', './src/test/scoringDomSetup.cjs']
run(
  mocha,
  [
    ...setup,
    '--timeout',
    '60000',
    '--extension',
    'ts',
    '--exit',
    ...tsSuites.flatMap(spec => ['--spec', spec])
  ],
  { NODE_V8_COVERAGE: temp }
)
if (!reuseUnitRuns) {
  for (const [index, suite] of appSuites.entries()) {
    console.log(`\n${suite}`)
    run(
      mocha,
      [
        ...setup,
        '--timeout',
        '60000',
        '--exit',
        resolve(bundles, `${index}.cjs`)
      ],
      {
        NODE_V8_COVERAGE: temp
      }
    )
  }
}

// The end-to-end server's counters join the unit ones before the report.
if (!unitOnly && serverCoverage != null && existsSync(serverCoverage))
  for (const file of readdirSync(serverCoverage))
    cpSync(resolve(serverCoverage, file), resolve(temp, `server-${file}`))

// Bundled sources are file URLs in the recorded source maps; c8 wants paths.
for (const file of readdirSync(temp)) {
  const location = resolve(temp, file)
  const data = JSON.parse(readFileSync(location, 'utf8'))
  for (const map of Object.values(data['source-map-cache'] ?? {}))
    if (map.data?.sources != null)
      map.data.sources = map.data.sources.map(source =>
        source.startsWith('file://') ? fileURLToPath(source) : source
      )
  writeFileSync(location, JSON.stringify(data))
}

const require = createRequire(import.meta.url)
const { createCoverageMap } = require('istanbul-lib-coverage')
let map = createCoverageMap({})
if (paths.length > 0) {
  run('node_modules/.bin/c8', [
    'report',
    '--temp-directory',
    temp,
    '--reporter=json',
    '--reports-dir',
    report,
    '--exclude-after-remap',
    ...paths.flatMap(path => ['--include', path]),
    '--exclude',
    '**/*.test.*',
    '--exclude',
    '**/*.spec.*',
    '--exclude',
    '**/*.e2e.*',
    '--exclude',
    'src/test/**'
  ])
  map = createCoverageMap(
    JSON.parse(readFileSync(resolve(report, 'coverage-final.json'), 'utf8'))
  )
}
if (reuseUnitRuns) {
  const unit = createCoverageMap(reusableUnit)
  unit.merge(map)
  map = unit
}
if (!unitOnly && browserCoverage != null)
  map.merge(JSON.parse(readFileSync(browserCoverage, 'utf8')))
writeFileSync(
  resolve(report, 'coverage-final.json'),
  JSON.stringify(map.toJSON())
)

const {
  changedLines,
  istanbulCounts,
  lineReportFromCounts
} = require('./changed-line-coverage.cjs')
let diff =
  paths.length > 0 ? git(['diff', '--unified=0', base, '--', ...paths]) : ''
for (const path of untracked.filter(path => paths.includes(path))) {
  const source = readFileSync(path, 'utf8').split('\n')
  const count = source.length - 1
  diff += `\ndiff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${count} @@\n`
  diff +=
    source
      .slice(0, count)
      .map(line => '+' + line)
      .join('\n') + '\n'
}
const counts = {}
for (const path of paths)
  if (map.files().includes(resolve(path)))
    counts[path] = istanbulCounts(map.fileCoverageFor(resolve(path)).toJSON())
const result = lineReportFromCounts(
  changedLines(diff),
  counts,
  path => paths.includes(path),
  {
    min: minimum,
    newFileMin: unitOnly ? 90 : 95,
    newFiles: [...added, ...untracked].filter(path => paths.includes(path))
  }
)
writeFileSync(
  resolve(report, 'changed-lines.json'),
  JSON.stringify(result, null, 2)
)

// One row per changed file with changed runtime lines.
const rows = Object.entries(result.files)
  .map(([path, file]) => {
    const total = file.covered.length + file.uncovered.length
    return {
      path,
      covered: file.covered.length,
      total,
      percent: total === 0 ? 100 : (100 * file.covered.length) / total,
      uncovered: file.uncovered.sort((a, b) => a - b)
    }
  })
  .filter(row => row.total > 0)
const width = Math.max(4, ...rows.map(row => row.path.length))
console.log(
  `\n${'File'.padEnd(width)}      Lines      %  Uncovered changed lines`
)
for (const row of rows)
  console.log(
    `${row.path.padEnd(width)}  ${`${row.covered}/${row.total}`.padStart(9)}  ${row.percent.toFixed(1).padStart(5)}  ${row.uncovered.join(', ')}`
  )
for (const path of result.missing)
  console.log(`${path.padEnd(width)}  never loaded by any suite`)

const short = rows.filter(row => row.percent < minimum)
const failures = [
  ...failedSuites.map(suite => `failed: ${suite}`),
  ...short.map(row => `${row.path} is at ${row.percent.toFixed(1)}%`),
  ...result.missing.map(path => `${path} was never loaded`),
  ...(result.shortNewFiles ?? []).map(path => `new file ${path} is short`),
  ...(result.total > 0 && result.percent < minimum
    ? [`the total is at ${result.percent.toFixed(2)}%`]
    : [])
]
const kind = unitOnly ? 'unit' : 'combined'
const summary =
  result.total === 0
    ? `Auto-Scheduler ${kind} coverage: no changed runtime lines since ${base}`
    : `Auto-Scheduler ${kind} changed runtime coverage: ${result.percent.toFixed(2)}% (${result.covered}/${result.total} lines) over ${rows.length} files, base ${base}`
if (failures.length > 0) {
  console.error(`\n${summary}\nBelow ${minimum}%: ${failures.join('; ')}`)
  process.exit(1)
}
verifySource()
console.log(`\n${summary}`)

if (manager) {
  verifySource()
  if (unitOnly) {
    const data = readFileSync(resolve(report, 'coverage-final.json'))
    writeFileSync(resolve(report, 'unit.json'), data)
    writeFileSync(
      resolve(report, 'unit-source.json'),
      JSON.stringify({
        source,
        hash: createHash('sha256').update(data).digest('hex')
      })
    )
  }
}
