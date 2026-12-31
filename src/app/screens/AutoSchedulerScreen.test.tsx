import { expect } from 'chai'
import { after, afterEach, before, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Keyboard, Modal as Native, Platform } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import type { TeamStationClient } from '../../common/api'
import type {
  CrossGroup,
  CrossSchedule,
  ScheduleSettings,
  ScheduleSetup,
  ScheduleSetupChoice,
  SetupDivision,
  SetupField
} from '../../common/divisionScheduling'
import { setupFieldDetail } from '../../common/divisionScheduling'
import { HttpError } from '../../common/errors'
import { asPracticeSettings } from '../../common/practiceSettings'
import type { ClearSelection } from '../../common/scheduleClearing'
import type {
  BuildSession,
  GameToReschedule,
  LatestPreview,
  PreviewRequest
} from '../../common/schedulePreviews'
import { EngineFailureError } from '../../common/scheduler/wire'
import type { SchedulingCheck } from '../../common/schedulingChecks'
import type { SeasonSummary } from '../../common/seasons'
import { TEAM_TINTS } from '../../common/teamTints'
import type { VenueSummary } from '../../common/venues'
import { CoverableScene, coverAndReveal } from '../../test/coverableScene'
import { copyOf, firstStanding, standingText } from '../../test/fadingCopy'
import { propsAbove, propsOf } from '../../test/fiberProps'
import {
  fill,
  find,
  layOutAll,
  mount as mountAlone,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { gridDraws } from '../../test/gridDraws'
import { movedViews, movingEverything, standStill } from '../../test/movedViews'
import { layOutEach, onPhone } from '../../test/revealDom'
import { steadily } from '../../test/steadyClock'
import {
  hasLabel,
  tapLabel,
  tapText,
  venueDetail,
  venueField
} from '../../test/venueDom'
import { InPlaceFade } from '../components/InPlaceFade'
import type { AppModalProps } from '../components/Modal'
import {
  createModalPresence,
  type ModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { MoveScope } from '../components/Moved'
import { Reveal, type RevealProps } from '../components/Reveal'
import { EXIT_MS } from '../components/stateMotion'
import { StepHeader } from '../components/StepHeader'
import {
  groupRunDivisions,
  markLeagueChanged,
  schedulerRun
} from '../scheduling/schedulerRun'
import { ScopedThemeProvider } from '../theme/ThemeContext'
import { tsDark } from '../theme/tsDark'
import {
  AutoSchedulerScreen,
  chosenDivisions,
  EarlyWarnings,
  existingWords,
  latestLabel,
  overTotal,
  ranksLabel
} from './AutoSchedulerScreen'
import { DivisionPracticesScreen } from './DivisionPracticesScreen'
import { DivisionScheduleGrid } from './DivisionScheduleGrid'
import { GroupScheduleTable } from './GroupScheduleTable'
import { savePracticeDraft } from './practiceSettingsWrites'

/** In the root the app has, which a phone's gestures need. */
const mount = async (screen: React.ReactElement): Promise<void> => {
  await mountAlone(<GestureHandlerRootView>{screen}</GestureHandlerRootView>)
}

const SETTINGS: ScheduleSettings = {
  fieldSize: '50/70',
  fieldIds: ['fld_one'],
  gameMinutes: 90,
  bufferMinutes: 10,
  regularGames: 3,
  exhibitionGames: 1,
  doubleheaders: 'ifNecessary',
  startsOn: '2027-03-01',
  endsOn: '2027-07-31',
  blackouts: [],
  windows: [
    {
      from: '2027-03-01',
      hours: [{ weekday: 6, start: '08:00', end: '18:00' }]
    }
  ]
}

function division(overrides: Partial<SetupDivision> = {}): SetupDivision {
  return {
    id: 'sea_a',
    name: 'Demo Regular',
    year: 2027,
    timezone: 'America/New_York',
    participants: 7,
    teams: [],
    saved: true,
    settings: SETTINGS,
    ...overrides
  }
}

function field(overrides: Partial<SetupField> = {}): SetupField {
  return {
    id: 'fld_one',
    name: 'Field 1',
    venueId: 'ven_demo',
    venueName: 'Example Park',
    byVenue: false,
    sizes: ['50/70'],
    startsOn: null,
    endsOn: null,
    deleted: false,
    ours: true,
    ownerNames: ['Demo League A'],
    ...overrides
  }
}

/** Harbor Diamond, at a venue nobody has claimed. */
const HARBOR_DIAMOND = field({
  id: 'fld_harbor',
  name: 'Harbor Diamond',
  venueId: 'ven_harbor',
  venueName: 'Harbor Field',
  sizes: ['50/70', '60/90'],
  ours: false,
  ownerNames: []
})

const HARBOR: VenueSummary = {
  id: 'ven_harbor',
  placeId: 'harbor-field',
  name: 'Harbor Field',
  address: '1 Demo Way, Demo City',
  owners: [],
  pendingClaim: false,
  claimed: false,
  group: 'unclaimed',
  league: false,
  distanceKm: null
}

/** The league's one season, which its Auto-Scheduler opens on. */
const SPRING: SeasonSummary = {
  id: 'szn_a',
  name: 'Spring',
  startsOn: '2027-03-01',
  endsOn: '2027-07-31',
  timezone: 'UTC',
  leagueId: 'lea_a',
  divisions: []
}

function setupOf(overrides: Partial<ScheduleSetup> = {}): ScheduleSetup {
  return {
    leagueId: 'lea_a',
    divisionIds: ['sea_a'],
    fieldIds: ['fld_one'],
    addedFieldIds: [],
    divisions: [
      division(),
      division({
        id: 'sea_c',
        name: 'Demo Fall',
        participants: 4,
        saved: false,
        settings: { ...SETTINGS, fieldSize: '55/80', exhibitionGames: 0 }
      })
    ],
    fields: [field()],
    ...overrides
  }
}

/** What a build of Demo League A alone schedules. */
const runOf = (...divisionIds: string[]): PreviewRequest['run'] => ({
  leagues: [{ leagueId: 'lea_a', seasonId: 'szn_a', divisionIds }],
  groups: [],
  countInBoth: true
})

function fakeClient(
  first: ScheduleSetup | Error,
  options: {
    failSave?: boolean
    failChoice?: boolean
    existing?: number
    existingPractices?: number
    failBuild?: boolean
    /** The device's build, given the modal's session, before it answers. */
    engine?: (session: BuildSession) => Promise<void>
    /** The league's previous preview; an Error fails its read. */
    latest?: LatestPreview | null | Error
    listed?: GameToReschedule[]
    /** Fields of other venues, listed once chosen, as the server does. */
    registry?: SetupField[]
    /** What the first settings save waits for before it answers. */
    holdFirstSave?: Promise<void>
    /**
     * What each setup choice waits for before it answers. Its answer has
     * the divisions' first settings, as a choice read before a save would.
     */
    holdChoice?: Promise<void>
  } = {}
): {
  client: TeamStationClient
  /** Each request as it went out: a settings save or a build. */
  sent: Array<'save' | 'build' | 'fieldManager'>
  choices: ScheduleSetupChoice[]
  saves: Array<[string, ScheduleSettings]>
  /** Each division's settings as they are stored, once saved. */
  stored: Map<string, ScheduleSettings>
  /** Anything a save sent beyond the division and its settings. */
  extras: unknown[][]
  builds: PreviewRequest[]
} {
  let setup = first instanceof Error ? setupOf() : first
  let reads = 0
  const record = {
    sent: [] as Array<'save' | 'build' | 'fieldManager'>,
    choices: [] as ScheduleSetupChoice[],
    saves: [] as Array<[string, ScheduleSettings]>,
    stored: new Map<string, ScheduleSettings>(),
    extras: [] as unknown[][],
    builds: [] as PreviewRequest[],
    client: undefined as unknown as TeamStationClient
  }
  record.client = {
    venues: async () => [HARBOR],
    venue: async () =>
      venueDetail({
        id: 'ven_harbor',
        placeId: 'harbor-field',
        name: 'Harbor Field',
        address: '1 Demo Way, Demo City',
        fields: [
          venueField({
            id: 'fld_harbor',
            name: 'Harbor Diamond',
            sizes: ['50/70', '60/90']
          })
        ]
      }),
    gamesToReschedule: async () => options.listed ?? [],
    latestSchedulePreview: async () => {
      if (options.latest instanceof Error) throw options.latest
      return options.latest ?? null
    },
    buildSchedulePreview: async (
      _leagueId: string,
      request: PreviewRequest,
      session: BuildSession
    ) => {
      record.sent.push('build')
      record.builds.push(request)
      if (options.failBuild === true) throw new Error('The engine stopped')
      await options.engine?.(session)
      if (options.existing != null && request.existing == null)
        throw new HttpError(
          'conflict',
          'These divisions already have upcoming games',
          {
            existingGames: options.existing,
            existingPractices: options.existingPractices
          }
        )
      return { id: 'spv_one' }
    },
    seasons: async () => ({ seasons: [SPRING], more: false }),
    leagueBrief: async () => ({
      group: { name: 'Demo League A', imageUrl: null, locality: null }
    }),
    scheduleSetup: async () => {
      reads++
      if (first instanceof Error && reads === 1) throw first
      return setup
    },
    saveScheduleSetup: async (
      _leagueId: string,
      choice: ScheduleSetupChoice
    ) => {
      record.choices.push(choice)
      await options.holdChoice
      if (options.failChoice === true)
        throw new Error('Choose fields that exist')
      // As the server lists them: the league's own fields, every added
      // one, checked or not, and every chosen one, by venue and field.
      const addedFieldIds = choice.addedFieldIds ?? setup.addedFieldIds
      const known = [...setup.fields, ...(options.registry ?? [])]
        .filter(
          (item, index, all) => all.findIndex(o => o.id === item.id) === index
        )
        .sort((a, b) =>
          a.venueName === b.venueName
            ? a.name.localeCompare(b.name)
            : a.venueName.localeCompare(b.venueName)
        )
      setup = {
        ...setup,
        divisionIds: choice.divisionIds ?? setup.divisionIds,
        fieldIds: choice.fieldIds ?? setup.fieldIds,
        avoidHeadCoachConflicts:
          choice.avoidHeadCoachConflicts ?? setup.avoidHeadCoachConflicts,
        addedFieldIds,
        fields: known.filter(
          item =>
            item.ours ||
            (choice.fieldIds ?? setup.fieldIds).includes(item.id) ||
            addedFieldIds.includes(item.id)
        )
      }
      return setup
    },
    saveScheduleSettings: async (
      divisionId: string,
      settings: ScheduleSettings,
      ...extra: unknown[]
    ) => {
      record.sent.push('save')
      record.saves.push([divisionId, settings])
      record.extras.push(extra)
      if (record.saves.length === 1) await options.holdFirstSave
      if (options.failSave === true) throw new Error('')
      record.stored.set(divisionId, settings)
      return { divisionId, saved: true, settings }
    }
  } as unknown as TeamStationClient
  return record
}

async function show(
  client: TeamStationClient,
  calls: {
    fieldManager: number
    divisions: string[]
    builds: number
    pages?: string[]
    /** Each priority table opened: its league and its kind. */
    ranks?: string[][]
  },
  presence?: ModalPresence
): Promise<void> {
  const screen = (
    <AutoSchedulerScreen
      client={client}
      leagueId="lea_a"
      leagueName="Demo League A"
      onBack={() => undefined}
      onOpenLeagueSearch={() => undefined}
      onOpenLeague={() => undefined}
      onOpenSeasons={() => undefined}
      onOpenGroups={() => undefined}
      onFieldManager={() => {
        calls.fieldManager++
      }}
      onOpenDivision={(_leagueId, divisionId) => {
        calls.divisions.push(divisionId)
      }}
      onOpenDivisionPage={divisionId => {
        calls.pages?.push(divisionId)
      }}
      onOpenRanks={(rankLeagueId, kind) => {
        calls.ranks?.push([rankLeagueId, kind])
      }}
      onOpenPreview={() => {
        calls.builds++
      }}
    />
  )
  await mount(
    presence == null ? (
      screen
    ) : (
      <ModalPresenceProvider presence={presence}>
        {screen}
      </ModalPresenceProvider>
    )
  )
  await settle(50)
}

/** Holds a client's practice saves; each is answered, or refused, by its own. */
function heldPracticeSaves(
  client: TeamStationClient
): Array<(failure?: Error) => void> {
  const finish: Array<(failure?: Error) => void> = []
  client.savePracticeSettings = async (_division, next) => {
    await new Promise<void>((resolve, reject) => {
      finish.push(failure => {
        if (failure == null) resolve()
        else reject(failure)
      })
    })
    return next
  }
  return finish
}

/** The buttons at the foot of the page, as one block of words. */
const BUTTONS = 'Build ScheduleClear games and practices…Send notifications…'

const buildButton = (): HTMLElement =>
  [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
    node => node.textContent === 'Build Schedule'
  )!

/** The screen in a scene a test can cover and show again. */
async function showCoverable(client: TeamStationClient): Promise<void> {
  await mount(
    <CoverableScene>
      <AutoSchedulerScreen
        client={client}
        leagueId="lea_a"
        leagueName="Demo League A"
        onBack={() => undefined}
        onOpenLeagueSearch={() => undefined}
        onOpenLeague={() => undefined}
        onOpenSeasons={() => undefined}
        onOpenGroups={() => undefined}
        onFieldManager={() => undefined}
        onOpenDivision={() => undefined}
        onOpenDivisionPage={() => undefined}
        onOpenRanks={() => undefined}
        onOpenPreview={() => undefined}
      />
    </CoverableScene>
  )
  await settle(50)
}

/** Presses a key in the field being typed in, not one still fading out. */
async function key(name: string): Promise<void> {
  await act(async () => {
    const focused = document.activeElement
    const field = focused?.tagName === 'INPUT' ? focused : null
    ;(field ?? document.querySelector('input')!).dispatchEvent(
      new window.KeyboardEvent('keydown', {
        key: name,
        bubbles: true,
        cancelable: true
      })
    )
  })
  await settle(20)
}

const disabled = (node: HTMLElement): boolean =>
  node.getAttribute('aria-disabled') === 'true'

/** The first text drawn exactly so. */
const drawn = (words: string): HTMLElement =>
  [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
    node => node.textContent === words
  )!

/** Whether `first` comes before `second` on the page. */
const above = (first: Node, second: Node): boolean =>
  (first.compareDocumentPosition(second) &
    window.Node.DOCUMENT_POSITION_FOLLOWING) !==
  0

/** Step 3's row for the league, which opens its Field Manager. */
const FIELD_MANAGER = 'Demo League A, 1 field'

/** The screen's section headers, top to bottom. */
const HEADERS = [
  'Step 1: Pick other leagues to cross-schedule with (optional)',
  'Step 2: Select season',
  'Step 3: Select fields for your schedule',
  'Step 4: Group divisions for cross-scheduling',
  'Step 5: Select division group scheduling constraints',
  'Step 6: Select number of interleague games',
  'Step 7: Select division schedule constraints',
  'Step 8: Rank fields for games (optional)',
  'Step 9: Rank fields for practices (optional)',
  'Step 10: Other constraints',
  'Early warnings',
  'Needs rescheduling'
]

/** Two games of an earlier preview that need placing again. */
const TO_RESCHEDULE: GameToReschedule[] = [
  {
    previewId: 'spv_old',
    gameKey: 'g1',
    gameId: 'gam_1',
    divisionId: 'sea_a',
    homeTeamId: 'tem_hawks',
    awayTeamId: 'tem_owls',
    homeTeamName: 'Demo Hawks',
    awayTeamName: 'Demo Owls',
    startAt: '2027-04-17T14:00:00.000Z',
    endAt: '2027-04-17T15:30:00.000Z',
    timezone: 'America/New_York',
    exhibition: false,
    fieldId: null,
    reason: 'declined'
  },
  {
    previewId: 'spv_old',
    gameKey: 'g2',
    gameId: null,
    divisionId: 'sea_a',
    homeTeamId: 'tem_foxes',
    awayTeamId: 'tem_hawks',
    homeTeamName: 'Demo Foxes',
    awayTeamName: 'Demo Hawks',
    startAt: '2027-04-24T14:00:00.000Z',
    endAt: null,
    timezone: 'America/New_York',
    exhibition: false,
    fieldId: null,
    reason: 'teamWithdrew'
  }
]

describe('the Auto-Scheduler setup', () => {
  afterEach(unmount)
  // The viewer is in Pacific Time.
  const zone = process.env.TZ
  before(() => {
    process.env.TZ = 'America/Los_Angeles'
  })
  after(() => {
    if (zone == null) delete process.env.TZ
    else process.env.TZ = zone
  })

  it('shows the changed division after publication, sends checked divisions, and reloads their status', async () => {
    let setup = setupOf()
    const fake = fakeClient(setup)
    let reads = 0
    fake.client.scheduleSetup = async () => {
      reads++
      return setup
    }
    const sends: string[][] = []
    fake.client.sendSchedules = async (league, ids) => {
      expect(league).equals('lea_a')
      sends.push(ids)
      setup = {
        ...setup,
        divisions: setup.divisions.map(s =>
          ids.includes(s.id) ? { ...s, sentAt: '2027-03-01T15:10:00Z' } : s
        )
      }
      return { teams: 4, released: 1 }
    }
    await showCoverable(fake.client)
    expect(text()).not.includes('Changes not sent')
    await coverAndReveal(() => {
      setup = {
        ...setup,
        divisions: setup.divisions.map(s =>
          s.id === 'sea_a'
            ? { ...s, changedAt: '2027-03-01T10:00:00-05:00' }
            : s
        )
      }
    })
    const names = (): string =>
      document.querySelector('[data-testid="division-schedule-names"]')!
        .textContent!
    expect(names()).includes('Demo RegularChanges not sent')
    expect(names()).not.includes('Demo FallChanges not sent')
    await tapText('Send notifications…')
    const sheet = (): HTMLElement =>
      document.querySelector<HTMLElement>(
        '[data-testid="schedule-send-sheet"]'
      )!
    expect(
      sheet().querySelector('[aria-label="Demo Regular"]')?.textContent
    ).includes('Changes not sent')
    await tapLabel('Demo Fall')
    await tapLabel('Send divisional notifications')
    await settle(20)
    expect(sends).deep.equals([['sea_a', 'sea_c']])
    expect(reads).equals(3)
    expect(names()).not.includes('Changes not sent')
    expect(text()).includes('Schedule notifications sent.')
    await tapText('Send notifications…')
    expect(sheet().textContent).not.includes('Changes not sent')
    await tapLabel('Send divisional notifications')
    expect(sends).deep.equals([['sea_a', 'sea_c'], ['sea_a']])
    await coverAndReveal(() => {
      setup = {
        ...setup,
        divisions: setup.divisions.map(s =>
          s.id === 'sea_a'
            ? { ...s, changedAt: '2027-03-01T08:00:00-08:00' }
            : s
        )
      }
    })
    expect(names()).includes('Demo RegularChanges not sent')
    expect(names()).not.includes('Demo FallChanges not sent')
  })

  it('requires a selected division, guards repeat taps while sending and permits retry or cancellation', async () => {
    const fake = fakeClient(setupOf({ divisionIds: [] }))
    let attempts = 0
    let rejectSend: (cause: unknown) => void = () => undefined
    fake.client.sendSchedules = async () => {
      attempts++
      return await new Promise((_resolve, reject) => {
        rejectSend = reject
      })
    }
    await show(fake.client, { fieldManager: 0, divisions: [], builds: 0 })
    await tapText('Send notifications…')
    const confirm = (): HTMLElement =>
      document.querySelector<HTMLElement>(
        '[aria-label="Send divisional notifications"]'
      )!
    expect(disabled(confirm())).equals(true)
    await tapLabel('Demo Fall')
    await tapLabel('Demo Fall')
    expect(disabled(confirm())).equals(true)
    await tapLabel('Demo Regular')
    const button = confirm()
    await act(async () => {
      button.click()
      button.click()
    })
    expect(attempts).equals(1)
    await act(async () => {
      rejectSend(new Error('Try again shortly'))
    })
    expect(text()).includes('Try again shortly')
    await tapLabel('Send divisional notifications')
    await act(async () => {
      rejectSend('Unavailable')
    })
    expect(text()).includes('Could not send the schedule notifications.')
    await tapText('Cancel')
    expect(hasLabel('Send divisional notifications')).equals(false)
    expect(attempts).equals(2)
  })

  it('reviews a multi-division clearing, lets the administrator change its range, and clears only after confirmation', async () => {
    const fake = fakeClient(setupOf())
    const requests: Array<[ClearSelection, string | undefined]> = []
    const counts = {
      games: { cleared: 3, kept: 2 },
      practices: { deleted: 7 },
      pendingRequests: 2,
      interleagueLeft: { games: 0, leagueNames: [] },
      reviewToken: 'review'
    }
    let refreshes = 0
    const setup = fake.client.scheduleSetup.bind(fake.client)
    fake.client.scheduleSetup = async id => {
      refreshes++
      return await setup(id)
    }
    fake.client.clearSchedule = async (id, selection, reviewToken) => {
      expect(id).equals('lea_a')
      requests.push([selection, reviewToken])
      return counts
    }
    await show(fake.client, { fieldManager: 0, divisions: [], builds: 0 })
    await tapText('Clear games and practices…')
    await tapLabel('Demo Fall')
    await tapLabel('Clear date range')
    await tapLabel('2027-03-02')
    await tapLabel('2027-03-05')
    await tapText('Use this range')
    await tapText('Review clearing')
    const both = {
      divisionIds: ['sea_a', 'sea_c'],
      from: '2027-03-02',
      until: '2027-03-05',
      games: true,
      practices: true
    }
    expect(requests).deep.equals([[both, undefined]])
    expect(text()).includes('Games to clear3')
    expect(text()).includes('Requests your side sent or already accepted2')
    expect(text()).includes('Games kept2')
    expect(text()).includes('Practices to delete7')
    await tapText('Edit selection')
    await tapLabel('Games')
    await tapText('Review clearing')
    expect(standingText()).not.includes('Games to clear')
    expect(standingText()).not.includes('Pending game requests')
    expect(text()).includes('Practices to delete7')
    await tapLabel('Confirm clearing')
    await settle(20)
    const practices = { ...both, games: false }
    expect(requests.slice(1)).deep.equals([
      [practices, undefined],
      [practices, 'review']
    ])
    expect(hasLabel('Confirm clearing')).equals(false)
    expect(refreshes).equals(2)
  })

  it('requires a division and event kind, keeps a failed clear available for retry, and permits cancel', async () => {
    const fake = fakeClient(setupOf({ divisionIds: [] }))
    let attempts = 0
    fake.client.clearSchedule = async () => {
      attempts++
      if (attempts === 1) throw new Error('Review unavailable')
      if (attempts === 3)
        throw new HttpError('conflict', 'Review the clearing again.')
      return {
        games: { cleared: 2, kept: 0 },
        practices: { deleted: 0 },
        pendingRequests: 0,
        interleagueLeft: { games: 0, leagueNames: [] },
        reviewToken: 'review'
      }
    }
    await show(fake.client, { fieldManager: 0, divisions: [], builds: 0 })
    await tapText('Clear games and practices…')
    const reviewDisabled = (): boolean =>
      [...document.querySelectorAll<HTMLElement>('[role="button"]')].some(
        b => b.textContent === 'Review clearing' && disabled(b)
      )
    expect(reviewDisabled()).equals(true)
    await tapLabel('Demo Regular')
    await tapLabel('Games')
    await tapLabel('Practices')
    expect(reviewDisabled()).equals(true)
    await tapLabel('Games')
    await tapLabel('Clear date range')
    await tapText('Cancel')
    expect(reviewDisabled()).equals(false)
    await tapText('Review clearing')
    expect(text()).includes('Review unavailable')
    await tapText('Review clearing')
    expect(text()).not.includes('Practices to delete')
    await settle(200)
    await tapLabel('Confirm clearing')
    expect(text()).includes('Review the clearing again.')
    expect(firstStanding('[aria-label="Confirm clearing"]')).equals(null)
    await tapText('Review clearing')
    expect(firstStanding('[aria-label="Confirm clearing"]')).not.equals(null)
    await tapText('Cancel')
    expect(attempts).equals(4)
    expect(hasLabel('Confirm clearing')).equals(false)
  })

  it('waits for edits from a closed practice editor and surfaces a rejected save before building', async () => {
    const fake = fakeClient(setupOf())
    const saved = asPracticeSettings({})
    fake.client.practiceSettings = async () => ({
      ...saved,
      selectedFields: []
    })
    const finish = heldPracticeSaves(fake.client)
    await mount(
      <DivisionPracticesScreen
        client={fake.client}
        leagueId="lea_a"
        divisionId="sea_a"
      />
    )
    await settle(30)
    await tapLabel('Example Park/Field 1')
    await tapLabel('Example Park/Field 1')
    expect(finish).length(1)
    await unmount()
    await show(fake.client, { fieldManager: 0, divisions: [], builds: 0 })
    expect(text()).not.includes('Build Schedule')
    await act(async () => {
      finish[0]()
    })
    expect(finish).length(2)
    await act(async () => {
      finish[1](new Error('Practice hours could not save'))
    })
    // The failed save holds up no read.
    await settle(30)
    expect(disabled(buildButton())).equals(false)
    await tapText('Build Schedule')
    await settle(20)
    expect(text()).includes('Practice hours could not save')
    expect(fake.builds).deep.equals([])
    await tapText('Build Schedule')
    await settle(20)
    expect(fake.builds).length(1)
  })

  it('has one build button, which asks for games and practices and opens the one preview', async () => {
    const fake = fakeClient(setupOf(), { listed: TO_RESCHEDULE })
    const calls = { fieldManager: 0, divisions: [] as string[], builds: 0 }
    await show(fake.client, calls)
    expect(text()).not.includes('Build practices')
    await tapText('Build Schedule')
    await settle(20)
    await tapText('Recalculate just these teams')
    await settle(20)
    expect(fake.builds.map(request => request.practices)).deep.equals([
      true,
      undefined
    ])
    expect(calls.builds).equals(2)
  })

  it('words the question by the kinds there are', async () => {
    expect(existingWords({ games: 12, practices: 30 })).deep.equals({
      title: '12 upcoming games and 30 practices are already scheduled',
      replace:
        'Take off all upcoming games and practices when the new schedule is published. Played games, games a team outside the league agreed to, and practices entered by hand stay.',
      workAround:
        'Keep every upcoming game and practice and schedule around them.'
    })
    expect(existingWords({ games: 1, practices: 0 })).deep.equals({
      title: '1 upcoming game is already scheduled',
      replace:
        'Take off all upcoming games when the new schedule is published. Played games, and games a team outside the league agreed to, stay.',
      workAround: 'Keep every upcoming game and schedule around it.'
    })
    expect(existingWords({ games: 0, practices: 1 })).deep.equals({
      title: '1 upcoming practice is already scheduled',
      replace:
        'Take off all upcoming practices when the new schedule is published. Practices entered by hand stay.',
      workAround: 'Keep every upcoming practice and schedule around it.'
    })
    const fake = fakeClient(setupOf(), { existing: 0, existingPractices: 3 })
    await show(fake.client, { fieldManager: 0, divisions: [], builds: 0 })
    await tapText('Build Schedule')
    await settle(20)
    expect(text()).includes('3 upcoming practices are already scheduled')
    await press('Replace them')
    await settle(20)
    expect(fake.builds.at(-1)).deep.equals({
      mode: 'full',
      existing: 'replace',
      practices: true,
      run: runOf('sea_a')
    })
  })

  describe('with a division of 0 games', () => {
    /** The league's one chosen division, with no games to play. */
    const noGames = (scheduled: boolean): ScheduleSetup =>
      setupOf({
        divisions: [
          division({
            settings: { ...SETTINGS, regularGames: 0 },
            practices: { fieldIds: ['fld_one'], fieldRanks: {}, scheduled }
          })
        ]
      })
    const MUST_FIX =
      'Must fix: Demo Regular has no games or practices to schedule.'
    /** One practice a week, on Mondays. */
    const DATES = asPracticeSettings({
      fieldIds: ['fld_one'],
      blocks: [
        {
          from: '2027-03-01',
          until: '2027-03-31',
          hours: [{ weekday: 1, start: '16:00', end: '18:00' }],
          weekdayPractices: 1,
          weekendPractices: 0,
          practiceMinutes: 90,
          sameSlot: false,
          shareTeams: 0
        }
      ]
    })
    const opacityOf = (node: Element): number => {
      const { opacity } = getComputedStyle(node)
      return opacity === '' ? 1 : Number(opacity)
    }
    const button = (label: string): HTMLElement =>
      [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
        node => node.textContent === label
      )!

    it('builds its practices alone, and blocks it with neither', async () => {
      const fake = fakeClient(noGames(true))
      await show(fake.client, { fieldManager: 0, divisions: [], builds: 0 })
      expect(text()).includes('No early warnings.')
      await tapText('Build Schedule')
      await settle(20)
      expect(fake.builds).length(1)
      await unmount()
      const neither = fakeClient(noGames(false))
      await show(neither.client, { fieldManager: 0, divisions: [], builds: 0 })
      expect(text()).includes(MUST_FIX)
      expect(disabled(buildButton())).equals(true)
    })

    it('waits, on show, for its first practice dates to be saved, then lets it be built', async () => {
      let scheduled = false
      const fake = fakeClient(setupOf())
      fake.client.scheduleSetup = async () => noGames(scheduled)
      const finish = heldPracticeSaves(fake.client)
      await showCoverable(fake.client)
      expect(text()).includes(MUST_FIX)
      expect(disabled(buildButton())).equals(true)
      await coverAndReveal(() => {
        savePracticeDraft(fake.client, 'sea_a', DATES).catch(() => undefined)
      })
      await settle(30)
      expect(text()).includes(MUST_FIX)
      scheduled = true
      await act(async () => {
        finish[0]()
      })
      await settle(400)
      expect(text()).not.includes(MUST_FIX)
      expect(disabled(buildButton())).equals(false)
    })

    it('stops at the check when its dates were just turned off, and prepares nothing', async () => {
      const fake = fakeClient(noGames(true))
      const finish = heldPracticeSaves(fake.client)
      await show(fake.client, { fieldManager: 0, divisions: [], builds: 0 })
      savePracticeDraft(fake.client, 'sea_a', asPracticeSettings({})).catch(
        () => undefined
      )
      await tapText('Build Schedule')
      await settle(20)
      expect(fake.builds).deep.equals([])
      await act(async () => {
        finish[0]()
      })
      await settle(20)
      expect(fake.builds).deep.equals([])
      expect(disabled(buildButton())).equals(false)
    })

    it('builds on dates saved while Build waits', async () => {
      const fake = fakeClient(noGames(true))
      const finish = heldPracticeSaves(fake.client)
      await show(fake.client, { fieldManager: 0, divisions: [], builds: 0 })
      savePracticeDraft(fake.client, 'sea_a', DATES).catch(() => undefined)
      await tapText('Build Schedule')
      await settle(20)
      expect(fake.builds).deep.equals([])
      await act(async () => {
        finish[0]()
      })
      await settle(20)
      expect(fake.builds).length(1)
    })

    it('eases both full builds to faint and back with a blocking check, held at once, and no grid cell with them', async () => {
      let scheduled = true
      const fake = fakeClient(setupOf(), { listed: TO_RESCHEDULE })
      fake.client.scheduleSetup = async () => noGames(scheduled)
      await showCoverable(fake.client)
      const cells = (): number[] =>
        [
          ...document.querySelectorAll<HTMLElement>(
            '[aria-label^="Demo Regular "]'
          )
        ].map(opacityOf)
      const builds = (): HTMLElement[] =>
        ['Build Schedule', 'Recalculate everything'].map(button)
      const steady = cells()
      expect(steady).not.deep.equals([])
      expect(builds().map(opacityOf)).deep.equals([1, 1])
      for (const blocked of [true, false]) {
        scheduled = !blocked
        await coverAndReveal()
        expect(builds().map(disabled)).deep.equals([blocked, blocked])
        // Held at once, the look on its way.
        for (const node of builds())
          expect(opacityOf(node)).not.equals(blocked ? 0.5 : 1)
        expect(cells()).deep.equals(steady)
        await settle(400)
        expect(builds().map(opacityOf)).deep.equals(
          blocked ? [0.5, 0.5] : [1, 1]
        )
      }
    })

    it('eases every button of both sections as a build starts and ends', async () => {
      let finish = (): void => undefined
      const fake = fakeClient(setupOf(), {
        listed: TO_RESCHEDULE,
        engine: async () => {
          await new Promise<void>(resolve => {
            finish = resolve
          })
        }
      })
      await show(fake.client, { fieldManager: 0, divisions: [], builds: 0 })
      const labels = [
        'Build Schedule',
        'Clear games and practices…',
        'Send notifications…',
        'Recalculate just these teams',
        'Recalculate everything'
      ]
      const all = (): HTMLElement[] => labels.map(button)
      expect(all().map(opacityOf)).deep.equals([1, 1, 1, 1, 1])
      await act(async () => {
        button('Build Schedule').click()
      })
      expect(all().map(disabled)).deep.equals([true, true, true, true, true])
      expect(all().map(opacityOf)).not.include(0.5)
      await settle(400)
      expect(all().map(opacityOf)).deep.equals([0.5, 0.5, 0.5, 0.5, 0.5])
      await act(async () => {
        finish()
      })
      await settle(400)
      expect(all().map(disabled)).deep.equals([
        false,
        false,
        false,
        false,
        false
      ])
      expect(all().map(opacityOf)).deep.equals([1, 1, 1, 1, 1])
    })
  })

  it('lists the chosen divisions', () => {
    expect(chosenDivisions(setupOf()).map(item => item.id)).deep.equals([
      'sea_a'
    ])
  })

  it('loads after a failure, and shows the grid, warnings and fields', async () => {
    const fake = fakeClient(new Error('down'))
    const calls = {
      fieldManager: 0,
      divisions: [] as string[],
      builds: 0,
      pages: [] as string[]
    }
    await show(fake.client, calls)
    expect(text()).includes('could not load')
    await press('Retry')
    await settle(50)
    expect(text()).includes('Demo League A')
    expect(hasLabel('Demo Regular Teams: 7 teams')).equals(true)
    expect(hasLabel('Demo Regular Size: 50/70')).equals(true)
    expect(hasLabel('Demo Regular Doubleheaders: Only if necessary')).equals(
      true
    )
    expect(text()).includes('an odd number')
    // Exhibition is no longer scheduled, so no uneven-exhibition warning.
    expect(text()).not.includes('exhibition')
    expect(disabled(buildButton())).equals(false)
    await tapText('Build Schedule')
    await settle(20)
    expect(calls.builds).equals(1)
    await press(FIELD_MANAGER)
    expect(calls.fieldManager).equals(1)
    await tapLabel('Demo Regular: Set constraints')
    // The team count opens nothing; the division's name opens its own page.
    await tapLabel('Demo Regular Teams: 7 teams')
    await tapLabel('Open Demo Regular')
    await settle(20)
    expect(calls.divisions).deep.equals(['sea_a'])
    expect(calls.pages).deep.equals(['sea_a'])
  })

  it('numbers its steps, and heads the warnings and what needs rescheduling unnumbered as written', async () => {
    const fake = fakeClient(setupOf(), { listed: TO_RESCHEDULE })
    await show(fake.client, { fieldManager: 0, divisions: [], builds: 0 })
    expect(
      [...document.querySelectorAll<HTMLElement>('[dir="auto"]')]
        .map(node => node.textContent ?? '')
        .filter(words => HEADERS.includes(words))
    ).deep.equals(HEADERS)
    // A long one wraps at a large text size, as its neighbours do.
    expect(
      propsOf<{ title: string; titleLines?: number }>(StepHeader)
        .filter(({ titleLines }) => titleLines === 2)
        .map(({ title }) => title)
    ).deep.equals([
      'Pick other leagues to cross-schedule with (optional)',
      'Select fields for your schedule',
      'Group divisions for cross-scheduling',
      'Select division group scheduling constraints',
      'Select number of interleague games',
      'Select division schedule constraints',
      'Rank fields for games (optional)',
      'Rank fields for practices (optional)'
    ])
    const [
      leagues,
      seasons,
      fields,
      groups,
      groupTable,
      interleague,
      divisions,
      gameRanks,
      practiceRanks,
      others,
      warnings,
      reschedule
    ] = HEADERS.map(drawn)
    // Step 1 sits under the league's name and heads the league search.
    expect(above(drawn('Demo League A'), leagues)).equals(true)
    expect(above(leagues, drawn('Search leagues'))).equals(true)
    // Step 2 heads each league's season, and step 3 its Field Manager.
    expect(above(drawn('Search leagues'), seasons)).equals(true)
    expect(above(seasons, drawn('Spring · 2 divisions'))).equals(true)
    expect(above(drawn('Spring · 2 divisions'), fields)).equals(true)
    expect(above(fields, find(FIELD_MANAGER)!)).equals(true)
    // Step 4 heads the grouping, and step 5, with no group, says where it is.
    expect(above(find(FIELD_MANAGER)!, groups)).equals(true)
    expect(above(groups, drawn('Group divisions'))).equals(true)
    expect(above(drawn('Group divisions'), groupTable)).equals(true)
    const ungrouped = drawn('Group divisions in step 4.')
    expect(above(groupTable, ungrouped)).equals(true)
    // So does step 6, over a line of its own.
    expect(above(ungrouped, interleague)).equals(true)
    let uncounted: Element = interleague
    while (uncounted.textContent?.includes('in step 4.') !== true)
      uncounted = uncounted.parentElement!
    expect(uncounted.textContent).equals(
      'Step 6: Select number of interleague gamesGroup divisions in step 4.'
    )
    // Step 7 heads the division grid.
    expect(above(interleague, divisions)).equals(true)
    const grid = document.querySelector(
      '[data-testid="division-schedule-grid"]'
    )!
    expect(above(divisions, grid)).equals(true)
    // The rest follow in their order, each heading its own content.
    const coach = document.querySelector(
      '[aria-label="Avoid manager/head coach double bookings"]'
    )!
    const [games, practices] = ['games', 'practices'].map(kind =>
      document.querySelector(`[data-testid="rank-${kind}-lea_a"]`)!
    )
    expect(above(grid, gameRanks)).equals(true)
    expect(above(gameRanks, games)).equals(true)
    expect(above(games, practiceRanks)).equals(true)
    expect(above(practiceRanks, practices)).equals(true)
    expect(above(practices, others)).equals(true)
    expect(above(others, coach)).equals(true)
    expect(above(coach, warnings)).equals(true)
    expect(above(reschedule, drawn('Demo Owls at Demo Hawks'))).equals(true)
    // Each keeps its count.
    expect(
      [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="settings-pill-count"]'
        )
      ].map(node => node.textContent)
    ).deep.equals(['1', '2'])
    // Drawn as written, and nothing past Step 10 is numbered.
    for (const capitals of [
      'SELECT DIVISIONS TO AUTO SCHEDULE.',
      'OTHER CONSTRAINTS',
      'EARLY WARNINGS',
      'NEEDS RESCHEDULING',
      'Step 11'
    ])
      expect(text()).not.includes(capitals)
  })

  it('has one row for the league in each optional rank step, which opens its table once the open cell is saved', async () => {
    const fake = fakeClient(
      setupOf({
        divisions: [
          division({ practices: { fieldIds: ['fld_one'], fieldRanks: {} } }),
          division({ id: 'sea_c', name: 'Demo Fall' })
        ]
      })
    )
    const refs: unknown[] = []
    fake.client.leagueBrief = (async (id: unknown) => {
      refs.push(id)
      return { group: { name: 'Demo League A', imageUrl: null } }
    }) as unknown as TeamStationClient['leagueBrief']
    const calls = {
      fieldManager: 0,
      divisions: [],
      builds: 0,
      ranks: [] as string[][]
    }
    await show(fake.client, calls)
    expect(refs).deep.equals(['lea_a'])
    for (const kind of ['games', 'practices']) {
      const rows = document.querySelectorAll<HTMLElement>(
        `[data-testid="rank-${kind}-lea_a"] [role="button"]`
      )
      expect(rows).length(1)
      expect(rows[0].textContent).includes('Demo League A')
      expect(rows[0].textContent).includes('2 divisions · 1 field')
      await act(async () => {
        rows[0].click()
      })
      await settle(20)
    }
    expect(calls.ranks).deep.equals([
      ['lea_a', 'games'],
      ['lea_a', 'practices']
    ])
    expect(ranksLabel(setupOf({ divisions: [], fields: [] }), 'games')).equals(
      '0 divisions · 0 fields'
    )
  })

  describe('with other leagues in its run', () => {
    const EAST = 'lea_east'
    const seasonOf = (
      leagueId: string,
      id: string,
      name: string,
      year: number
    ): SeasonSummary => ({
      id,
      name,
      startsOn: `${year}-01-01`,
      endsOn: `${year}-12-31`,
      timezone: 'UTC',
      leagueId,
      divisions: []
    })
    const year = new Date().getFullYear()
    /** Demo League A's run with Eastside, whose fields a test can add to. */
    function run(
      leagues = [{ leagueId: EAST, seasonId: 'szn_e' }],
      groups: CrossGroup[] = [],
      countInBoth = true
    ): {
      fake: ReturnType<typeof fakeClient>
      /** Each setup read: its league and season. */
      asked: string[]
      /** Each run as it was saved. */
      saved: CrossSchedule[]
      control: {
        fields: SetupField[]
        fail: boolean
        failSave: boolean
        /** One division's settings cannot be read. */
        failSettings: boolean
        /** What else Eastside's setup answers. */
        setup: Partial<ScheduleSetup>
      }
    } {
      const fake = fakeClient(setupOf())
      const asked: string[] = []
      const saved: CrossSchedule[] = []
      const setup: Partial<ScheduleSetup> = {}
      const control = {
        fields: [field()],
        fail: false,
        failSave: false,
        failSettings: false,
        setup
      }
      const eastside = (): ScheduleSetup =>
        setupOf({
          leagueId: EAST,
          fields: control.fields,
          divisionIds: ['sea_e'],
          divisions: [
            division({ id: 'sea_e', name: 'East Regular', participants: 4 }),
            division({ id: 'sea_f', name: 'East Fall', participants: 4 })
          ],
          ...control.setup
        })
      Object.assign(fake.client, {
        seasons: async (leagueId: string) => ({
          seasons:
            leagueId === EAST
              ? [seasonOf(EAST, 'szn_e', 'East Spring', year)]
              : [
                  seasonOf(leagueId, 'szn_next', 'Next', year + 1),
                  seasonOf(leagueId, 'szn_now', 'Now', year)
                ],
          more: false
        }),
        leagueBrief: async (id: string) => ({
          group: {
            name: id === EAST ? 'Eastside' : 'Demo League A',
            imageUrl: null,
            locality: null
          }
        }),
        scheduleSetup: async (
          leagueId: string,
          { seasonId }: { seasonId?: string | null } = {}
        ) => {
          asked.push(`${leagueId} ${String(seasonId)}`)
          if (leagueId !== EAST)
            return setupOf({
              crossSchedule: { leagues, groups, countInBoth }
            })
          if (control.fail) throw new Error('down')
          return eastside()
        },
        scheduleSettings: async (divisionId: string) => {
          if (control.failSettings) throw new Error('down')
          const settings =
            fake.stored.get(divisionId) ??
            [...setupOf().divisions, ...eastside().divisions].find(
              item => item.id === divisionId
            )!.settings
          return { divisionId, saved: true, settings }
        },
        saveCrossSchedule: async (_id: string, value: CrossSchedule) => {
          if (control.failSave) throw new Error('down')
          leagues = value.leagues
          saved.push(value)
          return value
        }
      })
      return { fake, asked, saved, control }
    }
    /** Every place it opened, as each opener was called. */
    let opened: unknown[][] = []
    const open = async (
      client: TeamStationClient,
      seasonId?: string
    ): Promise<void> => {
      const to =
        (name: string) =>
        (...where: unknown[]): void => {
          opened.push([name, ...where])
        }
      await mount(
        <CoverableScene>
          <AutoSchedulerScreen
            client={client}
            leagueId="lea_a"
            seasonId={seasonId}
            onBack={to('back')}
            onOpenLeagueSearch={to('search')}
            onOpenLeague={to('league')}
            onOpenSeasons={to('seasons')}
            onOpenGroups={to('groups')}
            onFieldManager={to('fields')}
            onOpenDivision={to('division')}
            onOpenDivisionPage={to('page')}
            onOpenRanks={to('ranks')}
            onOpenPreview={to('preview')}
            onNotice={to('notice')}
          />
        </CoverableScene>
      )
      await settle(50)
    }
    const row = (step: string, leagueId: string): HTMLElement =>
      document.querySelector<HTMLElement>(
        `[data-testid="${step}-${leagueId}"]`
      )!
    beforeEach(() => {
      opened = []
    })

    it('reads each league in its season, and opens each step’s screens for that league and this run’s season', async () => {
      const { fake, asked } = run()
      await open(fake.client, 'szn_next')
      expect(asked).deep.equals(['lea_a szn_next', `${EAST} szn_e`])
      expect(text()).includes('1 league added')
      expect(row('run-season', 'lea_a').textContent).includes(
        'Next · 2 divisions'
      )
      expect(row('run-season', EAST).textContent).includes(
        'East Spring · 2 divisions'
      )
      // Only an added league's season is the run's to choose.
      expect(row('run-season', 'lea_a').querySelector('[role]')).equals(null)
      await act(async () => {
        row('run-season', EAST)
          .querySelector<HTMLElement>('[role="button"]')!
          .click()
      })
      for (const id of ['lea_a', EAST])
        await act(async () => {
          row('run-fields', id)
            .querySelector<HTMLElement>('[role="button"]')!
            .click()
        })
      await tapLabel('Search leagues, 1 league added')
      await press('Open Eastside')
      await tapLabel('Demo Regular: Set constraints')
      await settle(20)
      expect(opened).deep.equals([
        ['seasons', EAST, 'szn_next'],
        ['fields', 'lea_a', 'szn_next'],
        ['fields', EAST, 'szn_next'],
        ['search', 'szn_next'],
        ['league', EAST],
        ['division', 'lea_a', 'sea_a', 'szn_next']
      ])
    })

    it('opens on the league’s current season when it is given none', async () => {
      const { fake, asked } = run([])
      await open(fake.client)
      expect(asked).deep.equals(['lea_a szn_now'])
      expect(row('run-season', 'lea_a').textContent).includes(
        'Now · 2 divisions'
      )
      expect(text()).includes('Only your league is in this schedule')
      await tapLabel('Auto-schedule Demo Fall')
      await settle(20)
      expect(fake.choices.at(-1)?.seasonId).equals('szn_now')
    })

    it('opens on nothing for a league with no season, says so, and opens once it has one', async () => {
      for (const seasonId of [undefined, 'szn_now']) {
        const { fake, asked } = run([])
        const seasons = fake.client.seasons.bind(fake.client)
        fake.client.seasons = async () => ({ seasons: [], more: false })
        await open(fake.client, seasonId)
        expect(text()).includes('This league needs a season first.')
        expect(text()).not.includes('Step 1')
        // One it was opened on was asked for beside the seasons, for nothing.
        expect(asked).deep.equals(seasonId == null ? [] : ['lea_a szn_now'])
        expect(schedulerRun(fake.client, 'lea_a').loaded).equals(false)
        asked.length = 0
        await press('Back')
        expect(opened.at(-1)?.[0]).equals('back')
        // Made meanwhile, on the league's page.
        await coverAndReveal(() => {
          fake.client.seasons = seasons
        })
        await settle(50)
        expect(asked).deep.equals(['lea_a szn_now'])
        expect(text()).includes('Step 1')
        await unmount()
      }
    })

    it('fades the spinner and the note that a season is needed into each other, under one title', async () => {
      const { fake } = run([])
      const held = <T,>(): {
        promise: Promise<T>
        give: (value: T) => void
      } => {
        let give: (value: T) => void = () => undefined
        const promise = new Promise<T>(resolve => {
          give = resolve
        })
        return { promise, give }
      }
      const { client } = fake
      const seasons = client.seasons.bind(client)
      const none = held<Awaited<ReturnType<typeof seasons>>>()
      client.seasons = async () => await none.promise
      await open(client)
      const spinner = (): HTMLElement | null =>
        firstStanding('[aria-label="Loading the Auto-Scheduler"]')
      const title = document.querySelector('[role="heading"]')
      const waiting = spinner()!
      expect(copyOf(waiting).opacity).equals(1)
      none.give({ seasons: [], more: false })
      await settle(20)
      const note = document.querySelector<HTMLElement>('[role="alert"]')!
      expect(note.textContent).includes('This league needs a season first.')
      expect(copyOf(note).opacity).lessThan(1)
      expect(copyOf(waiting).leaving).equals(true)
      await settle(400)
      expect(copyOf(note).opacity).equals(1)
      expect(waiting.isConnected).equals(false)

      // Made meanwhile, its setup still to be read.
      const read = held<ScheduleSetup>()
      await coverAndReveal(() => {
        client.seasons = seasons
        client.scheduleSetup = async () => await read.promise
      })
      await settle(20)
      expect(copyOf(note).leaving).equals(true)
      expect(copyOf(spinner()!).opacity).lessThan(1)
      expect(document.querySelector('[role="heading"]')).equals(title)
      await settle(400)
      const reading = spinner()!
      read.give(setupOf())
      await settle(20)
      // The page fades in too, under the title that stands.
      const step = document.querySelector('[data-testid="search-leagues"]')!
      expect(copyOf(step).opacity).lessThan(1)
      expect(copyOf(reading).leaving).equals(true)
      expect(document.querySelector('[role="heading"]')).equals(title)
      await settle(400)
      expect(copyOf(step).opacity).equals(1)
      expect(reading.isConnected).equals(false)
      expect(text()).includes('Step 1')
    })

    it('opens on the season it was given though the seasons cannot be read', async () => {
      const { fake, asked } = run([])
      fake.client.seasons = async () => {
        throw new Error('down')
      }
      await open(fake.client, 'szn_now')
      expect(asked).deep.equals(['lea_a szn_now'])
      expect(row('run-season', 'lea_a').textContent).includes('2 divisions')
      await unmount()
      await open(fake.client)
      expect(text()).includes('The Auto-Scheduler could not load.')
    })

    it('reads the season it was given beside the league’s seasons, and shows it once they have answered', async () => {
      const { fake, asked } = run([])
      const seasons = fake.client.seasons.bind(fake.client)
      let answer: () => void = () => undefined
      const answered = new Promise<void>(resolve => {
        answer = resolve
      })
      fake.client.seasons = async (...args) => {
        await answered
        return await seasons(...args)
      }
      await open(fake.client, 'szn_now')
      expect(asked).deep.equals(['lea_a szn_now'])
      expect(text()).not.includes('Step 1')
      // Not taken in yet: the league may have no season.
      expect(schedulerRun(fake.client, 'lea_a').loaded).equals(false)
      answer()
      await settle(50)
      expect(text()).includes('Step 1')
      expect(row('run-season', 'lea_a').textContent).includes(
        'Now · 2 divisions'
      )
      expect(asked).deep.equals(['lea_a szn_now'])
      expect(schedulerRun(fake.client, 'lea_a').loaded).equals(true)
    })

    it('says that a league needs a season though the setup of the one it was given cannot be read', async () => {
      const { fake } = run([])
      fake.client.seasons = async () => ({ seasons: [], more: false })
      fake.client.scheduleSetup = async () => {
        throw new Error('No such season')
      }
      await open(fake.client, 'szn_old')
      expect(text()).includes('This league needs a season first.')
      expect(text()).not.includes('could not load')
    })

    it('waits for no league’s name, and names each as it is read', async () => {
      const { fake } = run()
      const brief = fake.client.leagueBrief.bind(fake.client)
      const land: Array<() => void> = []
      fake.client.leagueBrief = async id => {
        await new Promise<void>(resolve => {
          land.push(resolve)
        })
        return await brief(id)
      }
      await open(fake.client, 'szn_now')
      expect(row('run-season', 'lea_a').textContent).includes(
        'Your leagueNow · 2 divisions'
      )
      expect(row('run-fields', EAST).textContent).includes('1 field')
      expect(row('run-fields', EAST).textContent).not.includes('Eastside')
      expect(land).length(2)
      for (const one of land) one()
      await settle(50)
      expect(row('run-season', 'lea_a').textContent).includes('Demo League A')
      expect(row('run-fields', EAST).textContent).includes('Eastside')
    })

    it('reads an added league again only once another screen has saved its settings', async () => {
      const { fake, asked, control } = run()
      await open(fake.client, 'szn_now')
      const east = (): number =>
        asked.filter(read => read.startsWith(EAST)).length
      expect(row('run-fields', EAST).textContent).includes('1 field')
      expect(east()).equals(1)
      await coverAndReveal()
      await settle(30)
      expect(east()).equals(1)
      await coverAndReveal(() => {
        control.fields = [field(), HARBOR_DIAMOND]
        markLeagueChanged(fake.client, EAST)
      })
      await settle(30)
      expect(east()).equals(2)
      expect(row('run-fields', EAST).textContent).includes('2 fields')
      await coverAndReveal()
      await settle(30)
      expect(east()).equals(2)
    })

    it('keeps the line under a league’s name while it has nothing to say, unread', async () => {
      const { fake } = run()
      const read = fake.client.scheduleSetup.bind(fake.client)
      let land: () => void = () => undefined
      const landing = new Promise<void>(resolve => {
        land = resolve
      })
      fake.client.scheduleSetup = async (...args) => {
        if (args[0] === EAST) await landing
        return await read(...args)
      }
      await open(fake.client, 'szn_now')
      const line = (): HTMLElement =>
        [
          ...row('run-fields', EAST).querySelectorAll<HTMLElement>(
            '[dir="auto"]'
          )
        ].find(node => /^\u00a0$|field/.test(node.textContent ?? ''))!
      const labelled = (): string | null =>
        row('run-fields', EAST)
          .querySelector('[role="button"]')!
          .getAttribute('aria-label')
      const empty = line()
      // One space that is as high as words are, in the words' own style.
      expect(empty.textContent).equals('\u00a0')
      expect(empty.getAttribute('aria-hidden')).equals('true')
      expect(labelled()).equals('Eastside')
      const { className } = empty
      const style = empty.getAttribute('style')
      await act(async () => {
        land()
        await settle(400)
      })
      const said = line()
      expect(said.textContent).equals('1 field')
      expect(said.getAttribute('aria-hidden')).equals(null)
      expect(said.className).equals(className)
      expect(said.getAttribute('style')).equals(style)
      expect(labelled()).equals('Eastside, 1 field')
    })

    it('keeps it for a league that cannot be read', async () => {
      const { fake, control } = run()
      control.fail = true
      await open(fake.client, 'szn_now')
      const hidden = row('run-fields', EAST).querySelectorAll(
        '[dir="auto"][aria-hidden="true"]'
      )
      expect([...hidden].map(node => node.textContent)).deep.equals(['\u00a0'])
    })

    /** Both leagues' first divisions, playing `interleagueGames` across. */
    const majors = (games = 1): CrossGroup => ({
      id: 'grp_majors',
      name: 'Majors',
      tint: TEAM_TINTS[0],
      divisionIds: ['sea_a', 'sea_e'],
      interleagueGames: { sea_a: games, sea_e: games },
      exhibition: false
    })
    const switchOf = (label: string): HTMLElement =>
      document.querySelector<HTMLElement>(
        `[role="switch"][aria-label^="${label}"]`
      )!
    const COUNT = 'Count interdivision games in both divisions'
    const COACHES = 'Avoid manager/head coach double bookings'

    it('opens the grouping of its divisions once what is being saved has landed', async () => {
      const { fake } = run(undefined, [majors()])
      let land: () => void = () => undefined
      const save = fake.client.saveScheduleSettings.bind(fake.client)
      fake.client.saveScheduleSettings = async (...args) => {
        await new Promise<void>(resolve => {
          land = resolve
        })
        return await save(...args)
      }
      await open(fake.client, 'szn_now')
      await tapLabel('Demo Regular Preferred days: Weekend')
      await tapLabel('Group divisions, Majors')
      await settle(20)
      expect(opened).deep.equals([])
      await act(async () => {
        land()
        await settle(20)
      })
      expect(opened).deep.equals([['groups', 'szn_now']])
      await unmount()
      await open(run().fake.client)
      expect(hasLabel('Group divisions, No groups')).equals(true)
      expect(text()).includes('Group divisions in step 4.')
    })

    it('has a grid for each league, whose edits are saved in that league', async () => {
      const { fake } = run()
      await open(fake.client, 'szn_now')
      const grids = [
        ...document.querySelectorAll('[data-testid="division-schedule-grid"]')
      ]
      expect(grids).length(2)
      expect(grids[0].textContent).includes('Demo Regular')
      expect(grids[1].textContent).includes('East Fall')
      expect(hasLabel('Eastside divisions')).equals(true)
      const chosen: unknown[] = []
      fake.client.saveScheduleSetup = async (id, choice) => {
        chosen.push([id, choice])
        return setupOf({ leagueId: id, divisionIds: choice.divisionIds ?? [] })
      }
      await tapLabel('Auto-schedule East Fall')
      await settle(20)
      expect(chosen).deep.equals([
        [
          EAST,
          {
            fieldIds: ['fld_one'],
            addedFieldIds: [],
            removedFieldIds: [],
            divisionIds: ['sea_e', 'sea_f'],
            seasonId: 'szn_e'
          }
        ]
      ])
      await tapLabel('East Regular Size: 50/70')
      await tapLabel('46/60')
      await settle(20)
      expect(
        fake.saves.map(([id, { fieldSize }]) => [id, fieldSize])
      ).deep.equals([['sea_e', '46/60']])
      expect(hasLabel('East Regular Size: 46/60')).equals(true)
      await tapLabel('East Regular: Set constraints')
      await settle(20)
      expect(opened).deep.equals([['division', EAST, 'sea_e', 'szn_now']])
      // A choice that is refused says why, and changes nothing.
      fake.client.saveScheduleSetup = async () => {
        throw new Error('Choose divisions of this league')
      }
      await tapLabel('Auto-schedule East Regular')
      await settle(20)
      expect(text()).includes('Choose divisions of this league')
    })

    it('saves an added league’s cell onto what is stored now, not onto the copy on show', async () => {
      const { fake, control } = run()
      await open(fake.client, 'szn_now')
      // Saved on the division's own screen, or elsewhere, and not read here.
      const blackouts = ['2027-05-01']
      fake.stored.set('sea_e', {
        ...SETTINGS,
        blackouts,
        fieldRanks: { fld_one: 30 }
      })
      const type = async (shown: string, value: string): Promise<void> => {
        await tapLabel(`East Regular Games: ${shown}`)
        await fill('Edit East Regular Games', value)
        await key('Enter')
        await settle(20)
      }
      await type('3', '6')
      expect(fake.saves).deep.equals([
        ['sea_e', { ...SETTINGS, blackouts, regularGames: 6 }]
      ])
      expect(hasLabel('East Regular Games: 6')).equals(true)
      // Nothing is saved over what could not be read, and it says so.
      control.failSettings = true
      await type('6', '7')
      expect(fake.saves).length(1)
      expect(text()).includes('This division could not be read. Try again.')
      // The page has no Retry for it, so it names none.
      expect(text()).not.includes('Retry')
    })

    it('saves an added league’s cell after a group’s settings on their way into its division', async () => {
      const { fake } = run()
      await open(fake.client, 'szn_now')
      let land: () => void = () => undefined
      const held = new Promise<void>(resolve => {
        land = resolve
      })
      const save = fake.client.saveScheduleSettings.bind(fake.client)
      fake.client.saveScheduleSettings = async (...args) => {
        await held
        return await save(...args)
      }
      let grouped = Promise.resolve()
      await act(async () => {
        grouped = groupRunDivisions(fake.client, 'lea_a', ['sea_a', 'sea_e'])
      })
      await tapLabel('Eastside East Regular, games: 3')
      await fill('Edit Eastside East Regular, games', '6')
      await key('Enter')
      await act(async () => {
        land()
        await grouped
      })
      await settle(20)
      expect(fake.saves.map(([id]) => id)).deep.equals([
        'sea_a',
        'sea_e',
        'sea_e'
      ])
      expect(fake.saves[2][1]).deep.includes({
        fieldSize: '46/60',
        regularGames: 6
      })
    })

    it('draws the one grid that a tap, a save or a read changes, and none for a write that changes no grid', async () => {
      const { fake } = run()
      await open(fake.client, 'szn_now')
      const grids = (): unknown[] => propsOf(DivisionScheduleGrid)
      const before = grids()
      const { scrollToKeyboard } = propsOf<{ scrollToKeyboard: unknown }>(
        GroupScheduleTable
      )[0]
      const { drawn, stop } = gridDraws()
      try {
        let land: () => void = () => undefined
        fake.client.saveScheduleSetup = async (id, choice) => {
          await new Promise<void>(resolve => {
            land = resolve
          })
          return setupOf({
            leagueId: id,
            divisionIds: choice.divisionIds ?? []
          })
        }
        await tapLabel('Auto-schedule East Fall')
        // Each league's boxes and toggles wait for it, and no grid is drawn.
        const waits = (label: string): string | null =>
          document
            .querySelector(`[aria-label="${label}"]`)!
            .getAttribute('aria-disabled')
        expect(waits('Auto-schedule Demo Regular')).equals('true')
        expect(waits('Demo Regular Preferred days: Weekend')).equals('true')
        expect(drawn).deep.equals([])
        await act(async () => {
          land()
          await settle(20)
        })
        expect(waits('Auto-schedule Demo Regular')).not.equals('true')
        expect(drawn).deep.equals(['sea_e', 'sea_f'])
        drawn.length = 0
        // A number saved in the run's own league.
        await tapLabel('Demo Regular Games: 3')
        await fill('Edit Demo Regular Games', '6')
        await act(async () => {
          document.querySelector('input')!.blur()
        })
        await settle(20)
        expect(hasLabel('Demo Regular Games: 6')).equals(true)
        expect(drawn).not.includes('sea_e')
        drawn.length = 0
        // An alert, and a mark that another screen left while over this one.
        fake.client.saveScheduleSetup = async () => {
          throw new Error('Choose divisions of this league')
        }
        await tapLabel('Auto-schedule East Regular')
        await settle(20)
        expect(text()).includes('Choose divisions of this league')
        await coverAndReveal(async () => {
          await act(async () => {
            markLeagueChanged(fake.client, EAST)
          })
          expect(drawn).deep.equals([])
        })
        expect(before).length(2)
        // Nor does the group table's open cell begin to listen anew.
        expect(
          propsOf<{ scrollToKeyboard: unknown }>(GroupScheduleTable)[0]
            .scrollToKeyboard
        ).equals(scrollToKeyboard)
      } finally {
        stop()
      }
    })

    it('sends the notifications of every league its run scheduled, or changed since', async () => {
      const { fake } = run(undefined, [majors()])
      // Changed since it was sent, though the run leaves it out now.
      const east = fake.client.scheduleSetup.bind(fake.client)
      fake.client.scheduleSetup = async (...args) => {
        const setup = await east(...args)
        return {
          ...setup,
          divisions: setup.divisions.map(division =>
            division.id === 'sea_f'
              ? { ...division, changedAt: '2027-02-01T12:00:00.000Z' }
              : division
          )
        }
      }
      const sent: unknown[] = []
      fake.client.sendSchedules = async (...args) => {
        sent.push(args)
        return { teams: 2, released: 0 }
      }
      await open(fake.client, 'szn_now')
      await tapText('Send notifications…')
      const rows = [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="schedule-send-sheet"] [role="checkbox"]'
        )
      ]
      expect(rows[2].textContent).includes('Changes not sent')
      expect(rows[1].textContent).not.includes('Changes not sent')
      expect(
        rows.map(row => [
          row.getAttribute('aria-label'),
          row.getAttribute('aria-checked')
        ])
      ).deep.equals([
        ['Demo Regular · Demo League A', 'true'],
        ['East Regular · Eastside', 'true'],
        ['East Fall · Eastside', 'true']
      ])
      await tapLabel('Send divisional notifications')
      await settle(20)
      expect(sent).deep.equals([
        ['lea_a', ['sea_a', 'sea_e', 'sea_f'], { runLeagueIds: [EAST] }]
      ])
    })

    it('writes what a group plays at into each of its divisions, and the rest into the run', async () => {
      const { fake, saved } = run(undefined, [majors()])
      await open(fake.client, 'szn_now')
      const both = (key: keyof ScheduleSettings): unknown =>
        fake.saves.map(([id, settings]) => [id, settings[key]])
      await tapLabel('Majors Field size: 50/70')
      await tapLabel('46/60')
      await settle(30)
      expect(both('fieldSize')).deep.equals([
        ['sea_a', '46/60'],
        ['sea_e', '46/60']
      ])
      fake.saves.length = 0
      await tapLabel('Majors Game minutes: 90')
      await settle(20)
      await fill('Edit Majors Game minutes', '100')
      await key('Enter')
      await settle(30)
      expect(both('gameMinutes')).deep.equals([
        ['sea_a', 100],
        ['sea_e', 100]
      ])
      await tapLabel('Majors: Make interleague exhibition')
      await tapLabel('Demo League A Demo Regular, interleague games: 1')
      await settle(20)
      await fill('Edit Demo League A Demo Regular, interleague games', '2')
      await key('Enter')
      await settle(700)
      expect(saved.at(-1)?.groups).deep.equals([
        {
          ...majors(),
          interleagueGames: { sea_a: 2, sea_e: 1 },
          exhibition: true
        }
      ])
      // Its divisions are scheduled whatever was chosen, at its count.
      expect(hasLabel('Demo Regular # Interleague: 2')).equals(true)
      expect(
        document
          .querySelector('[aria-label="East Regular Size: 46/60"]')
          ?.getAttribute('aria-disabled')
      ).equals('true')
    })

    it('saves # Games in its division’s settings, and an equal share for the rest of its group at once', async () => {
      const { fake, saved } = run(undefined, [majors()])
      await open(fake.client, 'szn_now')
      await tapLabel('Eastside East Regular, games: 3')
      await settle(20)
      await fill('Edit Eastside East Regular, games', '8')
      await key('Enter')
      await settle(30)
      expect(
        fake.saves.map(([id, { regularGames }]) => [id, regularGames])
      ).deep.equals([['sea_e', 8]])
      // The division's own table shows it, and does not change it there.
      const shown = document.querySelector(
        '[aria-label="East Regular Games: 8"]'
      )
      expect(shown?.getAttribute('aria-disabled')).equals('true')
      await tapLabel('Eastside East Regular, interleague games: 1')
      await settle(20)
      await fill('Edit Eastside East Regular, interleague games', '4')
      await key('Enter')
      await settle(300)
      await tapLabel('Auto-calculate interleague games, Majors')
      await settle(700)
      // Sixteen games over seven teams.
      expect(saved.at(-1)?.groups).deep.equals([
        { ...majors(), interleagueGames: { sea_a: 2, sea_e: 4 } }
      ])
      expect(hasLabel('Auto-calculate interleague games, Majors')).equals(false)
    })

    it('shows # Games as typed while it is saved, and saves the number before it typed again', async () => {
      const { fake } = run(undefined, [majors()])
      const save = fake.client.saveScheduleSettings.bind(fake.client)
      const lands: Array<() => void> = []
      fake.client.saveScheduleSettings = async (...args) => {
        await new Promise<void>(resolve => {
          lands.push(resolve)
        })
        return await save(...args)
      }
      await open(fake.client, 'szn_now')
      for (const [shown, typed] of [
        ['3', '8'],
        ['8', '3']
      ]) {
        await tapLabel(`Eastside East Regular, games: ${shown}`)
        await settle(20)
        await fill('Edit Eastside East Regular, games', typed)
        await key('Enter')
        await settle(200)
        expect(hasLabel(`Eastside East Regular, games: ${typed}`)).equals(true)
      }
      for (const index of [0, 1])
        await act(async () => {
          lands[index]()
          await settle(20)
        })
      expect(
        fake.saves.map(([id, { regularGames }]) => [id, regularGames])
      ).deep.equals([
        ['sea_e', 8],
        ['sea_e', 3]
      ])
      expect(hasLabel('Eastside East Regular, games: 3')).equals(true)
    })

    it('waits for # Games before it builds or opens a division, and does neither when it fails', async () => {
      const { fake } = run(undefined, [majors()])
      let refuse = (): void => undefined
      fake.client.saveScheduleSettings = async () =>
        await new Promise((_resolve, reject) => {
          refuse = () => {
            reject(new Error('Too many games'))
          }
        })
      await open(fake.client, 'szn_now')
      const builds = fake.builds.length
      const pages = opened.length
      for (const go of [
        async () => {
          await tapText('Build Schedule')
        },
        async () => {
          await tapLabel('East Regular: Set constraints')
        }
      ]) {
        await tapLabel('Eastside East Regular, games: 3')
        await settle(20)
        await fill('Edit Eastside East Regular, games', '8')
        await key('Enter')
        await go()
        await settle(30)
        expect([fake.builds.length, opened.length]).deep.equals([builds, pages])
        await act(async () => {
          refuse()
          await settle(300)
        })
        expect(text()).includes('Too many games')
        expect([fake.builds.length, opened.length]).deep.equals([builds, pages])
        // The number that stands is the one stored.
        expect(hasLabel('Eastside East Regular, games: 3')).equals(true)
      }
    })

    it('stops one build for # Games that failed before its click, and says why again', async () => {
      const { fake } = run(undefined, [majors()])
      fake.client.saveScheduleSettings = async () => {
        throw new Error('Too many games')
      }
      await open(fake.client, 'szn_now')
      await tapLabel('Eastside East Regular, games: 3')
      await settle(20)
      await fill('Edit Eastside East Regular, games', '8')
      await key('Enter')
      await settle(300)
      expect(text()).includes('Too many games')
      await tapText('Build Schedule')
      await settle(50)
      expect(fake.builds).deep.equals([])
      expect(text()).includes('Too many games')
      // Seen, the number that stands is the one to build with.
      await tapText('Build Schedule')
      await settle(50)
      expect(fake.builds).length(1)
    })

    it('names every division whose # Games failed, but one typed again', async () => {
      const { fake } = run(undefined, [majors()])
      const save = fake.client.saveScheduleSettings.bind(fake.client)
      let online = false
      fake.client.saveScheduleSettings = async (...args) => {
        if (!online) throw new Error('No connection')
        return await save(...args)
      }
      await open(fake.client, 'szn_now')
      const type = async (label: string, games: string): Promise<void> => {
        await tapLabel(`${label}, games: 3`)
        await settle(20)
        await fill(`Edit ${label}, games`, games)
        await key('Enter')
        await settle(300)
      }
      const first = 'Demo Regular · Demo League A: No connection'
      const second = 'East Regular · Eastside: No connection'
      for (const again of [false, true]) {
        await type('Demo League A Demo Regular', '9')
        await type('Eastside East Regular', '8')
        online = again
        // Stored now, it is no reason to stop; the other division's still is.
        if (again) await type('Demo League A Demo Regular', '9')
        await tapText('Build Schedule')
        await settle(50)
        expect(fake.builds).deep.equals([])
        expect(text().includes(first)).equals(!again)
        expect(text()).includes(second)
      }
      await tapText('Build Schedule')
      await settle(50)
      expect(fake.builds).length(1)
    })

    it('says nothing of a refused # Games once the number typed after it is stored', async () => {
      const { fake } = run(undefined, [majors()])
      const save = fake.client.saveScheduleSettings.bind(fake.client)
      let refuse: (() => void) | undefined
      fake.client.saveScheduleSettings = async (...args) => {
        if (refuse != null) return await save(...args)
        await new Promise<void>(resolve => {
          refuse = resolve
        })
        throw new Error('No connection')
      }
      await open(fake.client, 'szn_now')
      await tapLabel('Eastside East Regular, games: 3')
      await settle(20)
      await fill('Edit Eastside East Regular, games', '10')
      await key('Enter')
      await settle(30)
      await tapLabel('Eastside East Regular, games: 10')
      await settle(20)
      await fill('Edit Eastside East Regular, games', '12')
      await key('Enter')
      await settle(30)
      refuse!()
      await settle(300)
      expect(text()).not.includes('No connection')
      await tapText('Build Schedule')
      await settle(50)
      expect(fake.builds).length(1)
    })

    it('says when a division’s # Games could not be saved', async () => {
      const { fake } = run(undefined, [majors()])
      fake.client.saveScheduleSettings = async () => {
        throw new Error('Too many games')
      }
      await open(fake.client, 'szn_now')
      await tapLabel('Eastside East Regular, games: 3')
      await settle(20)
      await fill('Edit Eastside East Regular, games', '8')
      await key('Enter')
      await settle(30)
      expect(text()).includes('Too many games')
    })

    it('says when a group’s divisions could not be saved', async () => {
      const { fake } = run(undefined, [majors()])
      fake.client.saveScheduleSettings = async () => {
        throw new Error('Too many games')
      }
      await open(fake.client, 'szn_now')
      await tapLabel('Majors Field size: 50/70')
      await tapLabel('46/60')
      await settle(30)
      expect(text()).includes('Too many games')
    })

    it('sends a group’s setting typed again to every division, after only some took it', async () => {
      const { fake } = run(undefined, [majors()])
      const save = fake.client.saveScheduleSettings.bind(fake.client)
      fake.client.saveScheduleSettings = async (id, settings) => {
        if (id === 'sea_e') throw new Error('Not Eastside')
        return await save(id, settings)
      }
      await open(fake.client, 'szn_now')
      const type = async (shown: string): Promise<void> => {
        await tapLabel(`Majors Game minutes: ${shown}`)
        await settle(20)
        await fill('Edit Majors Game minutes', '100')
        await key('Enter')
        await settle(200)
      }
      await type('90')
      expect(text()).includes('Not Eastside')
      expect(hasLabel('Demo Regular Game length in minutes: 100')).equals(true)
      expect(hasLabel('East Regular Game length in minutes: 90')).equals(true)
      fake.client.saveScheduleSettings = save
      await type('100')
      expect(text()).not.includes('Not Eastside')
      expect(hasLabel('East Regular Game length in minutes: 100')).equals(true)
      // Alike again, it is left as it is.
      const { length } = fake.saves
      await type('100')
      expect(fake.saves).length(length)
    })

    it('builds every league in its season with its groups, saying how many in the log', async () => {
      const { fake } = run(undefined, [majors()], false)
      let log = ''
      const build = fake.client.buildSchedulePreview.bind(fake.client)
      fake.client.buildSchedulePreview = async (...args) => {
        await settle(5)
        log =
          document.querySelector('[data-testid="schedule-build-log"]')
            ?.textContent ?? ''
        return await build(...args)
      }
      await open(fake.client, 'szn_now')
      await tapText('Build Schedule')
      await settle(40)
      expect(fake.builds).deep.equals([
        {
          mode: 'full',
          practices: true,
          run: {
            leagues: [
              {
                leagueId: 'lea_a',
                seasonId: 'szn_now',
                divisionIds: ['sea_a']
              },
              { leagueId: EAST, seasonId: 'szn_e', divisionIds: ['sea_e'] }
            ],
            groups: [majors()],
            countInBoth: false
          }
        }
      ])
      expect(log).includes('2 leagues, 1 division group')
      expect(opened.at(-1)?.[0]).equals('preview')
    })

    it('refuses to build a division with more interleague games than games in all, naming it and its league', async () => {
      const { fake } = run(undefined, [majors(4)])
      await open(fake.client, 'szn_now')
      await tapText('Build Schedule')
      await settle(40)
      expect(fake.builds).deep.equals([])
      expect(opened).deep.equals([
        [
          'notice',
          'Demo League A Demo Regular: 4 interleague games are more than its 3 games. Raise its # Games, or lower its # Interleague.',
          'error'
        ]
      ])
      expect(overTotal([majors(3)], [division()])).equals(undefined)
      // The other division's number is not this one's.
      const uneven = { ...majors(3), interleagueGames: { sea_a: 3, sea_e: 9 } }
      expect(overTotal([uneven], [division()])).equals(undefined)
    })

    it('passes over a division built for its practices alone, whatever it is still said to play its group', async () => {
      const { fake } = run(undefined, [majors(4)])
      const setup = setupOf({
        divisions: [
          division({
            settings: { ...SETTINGS, regularGames: 0 },
            practices: {
              fieldIds: ['fld_one'],
              fieldRanks: {},
              scheduled: true
            }
          })
        ],
        crossSchedule: {
          leagues: [{ leagueId: EAST, seasonId: 'szn_e' }],
          groups: [majors(4)],
          countInBoth: true
        }
      })
      const read = fake.client.scheduleSetup.bind(fake.client)
      fake.client.scheduleSetup = async (id, options) =>
        id === 'lea_a' ? setup : await read(id, options)
      await open(fake.client, 'szn_now')
      await tapText('Build Schedule')
      await settle(40)
      expect(opened.map(([name]) => name)).deep.equals(['preview'])
      // The server narrows the run's groups itself.
      expect(fake.builds[0].run?.groups).deep.equals([majors(4)])
    })

    for (const from of ['the run', 'elsewhere'])
      it(`reads an added league again once practice dates saved from ${from} land, with the screen never left`, async () => {
        const { fake, asked, control } = run()
        const eastern = (scheduled: boolean): Partial<ScheduleSetup> => ({
          divisions: [
            division({
              id: 'sea_e',
              name: 'East Regular',
              participants: 4,
              settings: { ...SETTINGS, regularGames: 0 },
              practices: { fieldIds: ['fld_one'], fieldRanks: {}, scheduled }
            })
          ]
        })
        control.setup = eastern(false)
        fake.client.practiceSettings = async () => ({
          ...asPracticeSettings({}),
          selectedFields: []
        })
        const finish = heldPracticeSaves(fake.client)
        await mount(
          <DivisionPracticesScreen
            client={fake.client}
            leagueId={EAST}
            divisionId="sea_e"
          />
        )
        await settle(30)
        if (from === 'the run') {
          // Its Auto-Scheduler has been read, and is under the page.
          await unmount()
          await open(fake.client, 'szn_now')
          await unmount()
          await mount(
            <DivisionPracticesScreen
              client={fake.client}
              leagueId={EAST}
              divisionId="sea_e"
            />
          )
          await settle(30)
        }
        await tapLabel('Example Park/Field 1')
        expect(finish).length(1)
        await unmount()
        await open(fake.client, 'szn_now')
        await settle(30)
        const waiting = asked.filter(line => line.startsWith(EAST)).length
        control.setup = eastern(true)
        await act(async () => {
          finish[0]()
        })
        await settle(400)
        expect(text()).not.includes('has no games or practices')
        expect(disabled(buildButton())).equals(false)
        // Read once for the save, whether it was waited for or marked.
        expect(
          asked.filter(line => line.startsWith(EAST)).length - waiting
        ).equals(1)
      })

    it('places canceled games again whatever a group’s interleague games come to', async () => {
      const { fake } = run(undefined, [majors(4)])
      fake.client.gamesToReschedule = async () => TO_RESCHEDULE
      await open(fake.client, 'szn_now')
      await tapText('Recalculate just these teams')
      await settle(40)
      expect(fake.builds.map(({ mode }) => mode)).deep.equals(['partial'])
      expect(opened.at(-1)?.[0]).equals('preview')
    })

    it('builds nothing until every league is read', async () => {
      const { fake, control } = run()
      control.fail = true
      await open(fake.client, 'szn_now')
      expect(disabled(buildButton())).equals(true)
      control.fail = false
      await press('Retry')
      await settle(60)
      expect(disabled(buildButton())).equals(false)
    })

    describe('and one of them still to be read', () => {
      const card = (testID: string): string | undefined =>
        document.querySelector(`[data-testid="${testID}"]`)?.textContent ??
        undefined
      /** Whether each of the group's cells, its check box last, is held. */
      const held = (): boolean[] =>
        [
          ...['fieldSize', 'gameMinutes', 'bufferMinutes'].map(
            column => `[data-testid="group-cell-grp_majors-${column}"]`
          ),
          '[data-testid="interleague-cell-sea_a-interleague"]',
          '[aria-label="Majors: Make interleague exhibition"]'
        ].map(
          css =>
            document.querySelector(css)!.getAttribute('aria-disabled') ===
            'true'
        )
      const SHORT =
        'Demo League A Demo Regular: 1 of its 7 teams will play 0 interleague games instead of 1.'
      const teams = (league: string, count: number): SetupDivision['teams'] =>
        Array.from({ length: count }, (_, n) => ({
          id: `tem_${league}_${n + 1}`,
          name: `${league} ${n + 1}`
        }))
      /** A run whose Majors have 7 teams here and `east` in Eastside. */
      function grouped(
        east: number,
        own: Partial<ScheduleSetup> = {}
      ): ReturnType<typeof run> & { land: () => Promise<void> } {
        const made = run(undefined, [majors()])
        made.control.setup = {
          divisions: [
            division({
              id: 'sea_e',
              name: 'East Regular',
              participants: east,
              teams: teams('east', east)
            })
          ]
        }
        const { client } = made.fake
        const read = client.scheduleSetup.bind(client)
        let go: () => void = () => undefined
        const landing = new Promise<void>(resolve => {
          go = resolve
        })
        client.scheduleSetup = async (...args) => {
          if (args[0] === EAST) {
            await landing
            return await read(...args)
          }
          return {
            ...(await read(...args)),
            divisions: [division({ participants: 7, teams: teams('west', 7) })],
            ...own
          }
        }
        return {
          ...made,
          land: async () => {
            await act(async () => {
              go()
              await settle(400)
            })
          }
        }
      }

      it('says nothing of a group whose games all fit, then or once it is read', async () => {
        const { fake, land } = grouped(7)
        await open(fake.client, 'szn_now')
        expect(text()).includes('Majors')
        expect(card('interleague-notes')).equals(undefined)
        await land()
        expect(row('run-fields', EAST).textContent).includes('1 field')
        expect(card('interleague-notes')).equals(undefined)
      })

      it('says who plays a game less once it is read, with every team counted', async () => {
        const { fake, land } = grouped(6)
        await open(fake.client, 'szn_now')
        expect(card('interleague-notes')).equals(undefined)
        await land()
        expect(card('interleague-notes')).equals(SHORT)
      })

      it('says nothing of pairing for a league that could not be read, only its own error, until Retry reads it', async () => {
        const { fake, control, land } = grouped(6)
        control.fail = true
        await open(fake.client, 'szn_now')
        await land()
        expect(row('run-season', EAST).textContent).includes('could not load')
        expect(card('interleague-notes')).equals(undefined)
        expect(held()).deep.equals([true, true, true, true, true])
        control.fail = false
        await press('Retry')
        await settle(400)
        expect(card('interleague-notes')).equals(SHORT)
        expect(held()).deep.equals([false, false, false, false, false])
      })

      it('counts no early warnings, nor says there are none, until then', async () => {
        const early = (): string =>
          propsOf<{ title: string; note?: string }>(StepHeader).find(
            ({ title }) => title === 'Early warnings'
          )!.note ?? ''
        for (const odd of [true, false]) {
          // Seven teams of 3 games in the division is odd; of 2 it is not.
          const { fake, land } = grouped(7, {
            divisions: [
              division({
                participants: 7,
                teams: teams('west', 7),
                settings: { ...SETTINGS, regularGames: odd ? 4 : 3 }
              })
            ]
          })
          await open(fake.client, 'szn_now')
          expect(text()).includes('Early warnings')
          expect(early()).equals('')
          expect(text()).not.includes('No early warnings.')
          expect(card('early-warnings')).equals(undefined)
          await land()
          expect(early()).equals(odd ? '1' : '0')
          expect(text().includes('No early warnings.')).equals(!odd)
          expect(card('early-warnings') != null).equals(odd)
          await unmount()
        }
      })

      it('misses no division or field that it may bring', async () => {
        const { fake, control, land } = grouped(7, {
          fields: [],
          fieldIds: []
        })
        control.fields = []
        await open(fake.client, 'szn_now')
        const missed = 'has no chosen field'
        expect(text()).not.includes(missed)
        await land()
        expect(card('early-warnings')).includes(missed)
      })
    })

    it('says that an added league’s season has no divisions', async () => {
      const { fake, control } = run()
      control.setup = { divisions: [], divisionIds: [] }
      await open(fake.client, 'szn_now')
      expect(text()).includes('Eastside has no divisions in this season yet.')
    })

    it('has one switch for head coaches over every league, off while one has it off, and puts back the league it could not write', async () => {
      const { fake, control } = run()
      control.setup = { avoidHeadCoachConflicts: false }
      await open(fake.client, 'szn_now')
      const on = (): boolean =>
        switchOf(COACHES).getAttribute('aria-checked') === 'true'
      expect(on()).equals(false)
      const written: unknown[] = []
      const refused = new Set<string>()
      fake.client.saveScheduleSetup = async (id, choice) => {
        written.push([id, choice])
        if (refused.has(id)) throw new Error('Not Eastside')
        return setupOf({
          leagueId: id,
          avoidHeadCoachConflicts: choice.avoidHeadCoachConflicts
        })
      }
      await act(async () => {
        switchOf(COACHES).click()
        await settle(20)
      })
      expect(written).deep.equals([
        ['lea_a', { avoidHeadCoachConflicts: true, seasonId: 'szn_now' }],
        [EAST, { avoidHeadCoachConflicts: true, seasonId: 'szn_e' }]
      ])
      expect(on()).equals(true)
      // Eastside keeps its divisions: only the switch was answered.
      expect(hasLabel('Open East Regular')).equals(true)
      refused.add(EAST)
      await act(async () => {
        switchOf(COACHES).click()
        await settle(20)
      })
      expect(text()).includes('Not Eastside')
      expect(on()).equals(false)
    })

    it('flips whether an interdivision game counts in both, on a row with no chevron', async () => {
      const { fake, saved } = run()
      await open(fake.client, 'szn_now')
      expect(switchOf(COUNT).getAttribute('aria-checked')).equals('true')
      expect(switchOf(COUNT).textContent).not.includes('chevron')
      expect(text()).includes(
        'Interdivision and interleague games count in both teams’ records and stats. When off, the visitors’ division doesn’t show them.'
      )
      await act(async () => {
        switchOf(COUNT).click()
      })
      expect(switchOf(COUNT).getAttribute('aria-checked')).equals('false')
      await settle(700)
      expect(saved.at(-1)?.countInBoth).equals(false)
    })

    it('takes a league out with Remove, its rows leaving every step', async () => {
      const { fake } = run()
      await open(fake.client, 'szn_now')
      await press('Remove Eastside')
      await settle(300)
      expect(row('run-season', EAST)).equals(null)
      expect(row('run-fields', EAST)).equals(null)
      expect(text()).includes('Only your league is in this schedule')
    })

    it('moves each heading, grid and block of buttons by itself as a league leaves with Reduce Motion on, never with a part that resizes', async () => {
      const { fake } = run()
      await open(fake.client, 'szn_now')
      const back = movingEverything()
      try {
        await press('Remove Eastside')
        const moved = movedViews()
        expect(moved).includes('Step 7: Select division schedule constraints')
        const warnings = document.querySelector(
          '[data-testid="early-warnings"]'
        )!.textContent
        expect(moved.filter(words => words === warnings)).length(1)
        expect(
          moved.filter(
            words => words !== warnings && words.includes('Demo Regular')
          )
        ).length(1)
        expect(moved).includes(BUTTONS)
      } finally {
        back()
      }
    })

    it('says in a notice, once, that a league left by itself', async () => {
      const { fake } = run()
      const seasons = fake.client.seasons.bind(fake.client)
      fake.client.seasons = async (leagueId, page) =>
        leagueId === EAST
          ? { seasons: [], more: false }
          : await seasons(leagueId, page)
      await open(fake.client, 'szn_now')
      expect(row('run-season', EAST)).equals(null)
      const said = [
        ['notice', 'Eastside left this schedule: it has no season.']
      ]
      expect(opened).deep.equals(said)
      await coverAndReveal()
      await settle(30)
      expect(opened).deep.equals(said)
    })

    it('says in its row that a league could not be read, and reads it on Retry', async () => {
      const { fake, control } = run()
      control.fail = true
      await open(fake.client, 'szn_now')
      expect(row('run-season', EAST).textContent).includes(
        'This league could not load.'
      )
      control.fail = false
      await press('Retry')
      await settle(50)
      expect(row('run-season', EAST).textContent).includes('East Spring')
    })

    it('says when the run cannot be saved, and saves it on Retry', async () => {
      const { fake, control } = run()
      control.failSave = true
      await open(fake.client, 'szn_now')
      await press('Remove Eastside')
      await settle(700)
      expect(text()).includes(
        'The leagues in this schedule could not be saved.'
      )
      control.failSave = false
      await press('Retry')
      await settle(50)
      const alert = propsOf<RevealProps>(Reveal).find(
        ({ children }) =>
          (children as { props?: { accessibilityRole?: string } } | null)?.props
            ?.accessibilityRole === 'alert'
      )
      expect(alert?.shown).equals(false)
    })
  })

  it('leaves the field priorities out of the settings it saves, so a table’s own save stands', async () => {
    const fake = fakeClient(
      setupOf({
        divisions: [
          division({ settings: { ...SETTINGS, fieldRanks: { fld_one: 5 } } })
        ]
      })
    )
    await show(fake.client, { fieldManager: 0, divisions: [], builds: 0 })
    await tapLabel('Demo Regular Games: 3')
    await fill('Edit Demo Regular Games', '4')
    await key('Enter')
    expect(fake.saves).length(1)
    expect(fake.saves[0][1].regularGames).equals(4)
    expect(fake.saves[0][1]).not.have.property('fieldRanks')
  })

  it('keeps Step 4 over a league with no divisions', async () => {
    await show(
      fakeClient(
        setupOf({ divisions: [], fields: [], divisionIds: [], fieldIds: [] })
      ).client,
      { fieldManager: 0, divisions: [], builds: 0 }
    )
    expect(
      above(
        drawn('Step 7: Select division schedule constraints'),
        drawn('This season has no divisions yet.')
      )
    ).equals(true)
    expect(
      document.querySelector('[data-testid="division-schedule-grid"]')
    ).equals(null)
  })

  it('draws its search, league, constraint and rescheduling rows in the card’s own colours on a dark theme', async () => {
    const fake = fakeClient(setupOf(), { listed: TO_RESCHEDULE })
    await mount(
      <ScopedThemeProvider theme={tsDark}>
        <AutoSchedulerScreen
          client={fake.client}
          leagueId="lea_a"
          leagueName="Demo League A"
          onBack={() => undefined}
          onOpenLeagueSearch={() => undefined}
          onOpenLeague={() => undefined}
          onOpenSeasons={() => undefined}
          onOpenGroups={() => undefined}
          onFieldManager={() => undefined}
          onOpenDivision={() => undefined}
          onOpenDivisionPage={() => undefined}
          onOpenRanks={() => undefined}
          onOpenPreview={() => undefined}
        />
      </ScopedThemeProvider>
    )
    await settle(50)
    // The dark theme's text is the card's own beige: read outside the
    // card's theme, these would not show at all.
    const card = getComputedStyle(
      document.querySelector<HTMLElement>(
        '[data-testid="needs-rescheduling"] > *'
      )!
    ).backgroundColor
    expect(card).equals('rgb(232, 228, 216)')
    for (const title of [
      'Search leagues',
      'Avoid manager/head coach double bookings',
      'Demo Owls at Demo Hawks',
      'Demo Hawks at Demo Foxes'
    ])
      expect(getComputedStyle(drawn(title)).color, title).equals(
        'rgb(31, 36, 24)'
      )
    const details = [...document.querySelectorAll<HTMLElement>('[dir="auto"]')]
      .filter(
        node =>
          node.textContent === 'Only your league is in this schedule' ||
          node.textContent?.startsWith('Declined\n') === true
      )
      .map(node => getComputedStyle(node).color)
    expect(details).deep.equals(['rgb(87, 93, 84)', 'rgb(87, 93, 84)'])
    // The card's theme is around the card, so its rows keep the divider
    // drawn between them.
    expect(
      document.querySelector('[data-testid="needs-rescheduling"] > *')!.children
    ).length(3)
  })

  it('defaults the manager constraint on and writes only its change', async () => {
    const fake = fakeClient(setupOf())
    await show(fake.client, { fieldManager: 0, divisions: [], builds: 0 })
    const row = document.querySelector<HTMLElement>(
      '[aria-label="Avoid manager/head coach double bookings"]'
    )!
    expect(row.getAttribute('role')).equals('switch')
    expect(row.getAttribute('aria-checked')).equals('true')
    await act(async () => {
      row.click()
      await settle(10)
    })
    expect(fake.choices.at(-1)).deep.equals({
      avoidHeadCoachConflicts: false,
      seasonId: 'szn_a'
    })
  })

  it('saves the preferred days, and moves them off a maximum set to 0', async () => {
    const fake = fakeClient(setupOf())
    await show(fake.client, { fieldManager: 0, divisions: [], builds: 0 })
    await tapLabel('Demo Regular Preferred days: Weekend')
    await settle(20)
    expect(fake.saves.at(-1)?.[1].preferGameOn).equals('weekdays')
    expect(hasLabel('Demo Regular Preferred days: Weekday')).equals(true)
    await tapLabel(
      'Demo Regular Most games a team plays on weekdays in a week: 1'
    )
    await fill(
      'Edit Demo Regular Most games a team plays on weekdays in a week',
      '0'
    )
    await act(async () => {
      document.querySelector('input')!.blur()
    })
    await settle(50)
    expect(fake.saves.at(-1)?.[1].maxGamesOnWeekdays).equals(0)
    expect(fake.saves.at(-1)?.[1].preferGameOn).equals('weekend')
    expect(hasLabel('Demo Regular Preferred days: Weekend')).equals(true)
    // Both at 0 leaves no day for a game: that blocks the build.
    await tapLabel(
      'Demo Regular Most games a team plays on the weekend in a week: 1'
    )
    await fill(
      'Edit Demo Regular Most games a team plays on the weekend in a week',
      '0'
    )
    await act(async () => {
      document.querySelector('input')!.blur()
    })
    await settle(50)
    expect(text()).includes(
      'Must fix: Demo Regular: Max weekday games and Max weekend games are both 0'
    )
    expect(disabled(buildButton())).equals(true)
  })

  for (const failChoice of [false, true]) {
    it(`shows the new manager switch immediately when the save ${failChoice ? 'fails' : 'succeeds'}`, async () => {
      let release = (): void => undefined
      const fake = fakeClient(setupOf(), {
        failChoice,
        holdChoice: new Promise(resolve => {
          release = resolve
        })
      })
      await show(fake.client, { fieldManager: 0, divisions: [], builds: 0 })
      const row = document.querySelector<HTMLElement>(
        '[aria-label="Avoid manager/head coach double bookings"]'
      )!
      const press = async (): Promise<void> => {
        await act(async () => {
          row.click()
          await settle(5)
        })
      }
      await press()
      expect(row.getAttribute('aria-checked')).equals('false')
      // While that save is out the row takes no other press.
      expect(disabled(row)).equals(true)
      await press()
      await act(async () => {
        row.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: ' ', bubbles: true })
        )
        await settle(5)
      })
      expect(fake.choices).deep.equals([
        { avoidHeadCoachConflicts: false, seasonId: 'szn_a' }
      ])
      await act(async () => {
        release()
        await settle(10)
      })
      expect(row.getAttribute('aria-checked')).equals(String(failChoice))
      expect(disabled(row)).equals(false)
    })
  }

  it(
    'grows a refused choice’s line in, and collapses it as the next starts',
    steadily(async () => {
      const putBack = preferMotion(false)
      try {
        const controls: Parameters<typeof fakeClient>[1] = { failChoice: true }
        const fake = fakeClient(setupOf(), controls)
        await show(fake.client, { fieldManager: 0, divisions: [], builds: 0 })
        const flip = async (): Promise<void> => {
          await press('Avoid manager/head coach double bookings')
          await settle(10)
        }
        await flip()
        const line = document.querySelector('[role="alert"]')!
        const held = (): RevealProps => propsAbove<RevealProps>(line, Reveal)[0]
        expect(held().shown).equals(true)
        await layOutAll()
        await settle(300)
        // The next one stays out.
        controls.holdChoice = new Promise(() => undefined)
        await flip()
        expect(held().shown).equals(false)
        expect(line.textContent).not.equals('')
        await settle(500)
        expect(document.querySelector('[role="alert"]')).equals(null)
      } finally {
        putBack()
      }
    })
  )

  it('chooses divisions and fields, and blocks building without a field of the size', async () => {
    const fake = fakeClient(setupOf())
    const calls = { fieldManager: 0, divisions: [] as string[], builds: 0 }
    await show(fake.client, calls)
    await tapLabel('Auto-schedule Demo Fall')
    await settle(20)
    expect(fake.choices.at(-1)).deep.equals({
      divisionIds: ['sea_a', 'sea_c'],
      fieldIds: ['fld_one'],
      // Choosing divisions adds and removes no field.
      addedFieldIds: [],
      removedFieldIds: [],
      seasonId: 'szn_a'
    })
    expect(text()).includes(
      'Must fix: Demo Fall has no chosen field that sets up as 55/80.'
    )
    expect(disabled(buildButton())).equals(true)
    await tapLabel('Auto-schedule Demo Fall')
    await settle(20)
    expect(fake.choices.at(-1)?.divisionIds).deep.equals(['sea_a'])
    expect(disabled(buildButton())).equals(false)
    expect(hasLabel('Example Park/Field 1')).equals(false)
  })

  it('reads the setup again on coming back, so a cell’s save keeps what the division’s screen saved', async () => {
    const fake = fakeClient(setupOf())
    await mount(
      <CoverableScene>
        <AutoSchedulerScreen
          client={fake.client}
          leagueId="lea_a"
          leagueName="Demo League A"
          onBack={() => undefined}
          onOpenLeagueSearch={() => undefined}
          onOpenLeague={() => undefined}
          onOpenSeasons={() => undefined}
          onOpenGroups={() => undefined}
          onFieldManager={() => undefined}
          onOpenDivision={() => undefined}
          onOpenDivisionPage={() => undefined}
          onOpenRanks={() => undefined}
          onOpenPreview={() => undefined}
        />
      </CoverableScene>
    )
    await settle(50)
    // Windows, on the division's own screen, pushed over this one.
    const blackouts = ['2027-05-01']
    await coverAndReveal(() => {
      fake.client.scheduleSetup = async () =>
        setupOf({
          divisions: [division({ settings: { ...SETTINGS, blackouts } })]
        })
    })
    await settle(50)
    await tapLabel('Demo Regular Game length in minutes: 90')
    await fill('Edit Demo Regular Game length in minutes', '75')
    await key('Enter')
    expect(fake.saves.at(-1)?.[1].gameMinutes).equals(75)
    expect(fake.saves.at(-1)?.[1].blackouts).deep.equals(blackouts)
  })

  it('holds a cell’s save until that read answers, and builds on what it read', async () => {
    const fake = fakeClient(setupOf())
    await showCoverable(fake.client)
    const blackouts = ['2027-05-01']
    let answer: () => void = () => undefined
    await coverAndReveal(() => {
      fake.client.scheduleSetup = async () => {
        await new Promise<void>(resolve => {
          answer = resolve
        })
        return setupOf({
          divisions: [division({ settings: { ...SETTINGS, blackouts } })]
        })
      }
    })
    const before = fake.saves.length
    await tapLabel('Demo Regular Game length in minutes: 90')
    await fill('Edit Demo Regular Game length in minutes', '75')
    await key('Enter')
    expect(fake.saves).has.lengthOf(before)
    await act(async () => {
      answer()
    })
    await settle(50)
    expect(fake.saves.at(-1)?.[1].gameMinutes).equals(75)
    expect(fake.saves.at(-1)?.[1].blackouts).deep.equals(blackouts)
  })

  it('refuses a save on an old copy when that read fails, and offers Retry', async () => {
    const fake = fakeClient(setupOf())
    await showCoverable(fake.client)
    const read = fake.client.scheduleSetup.bind(fake.client)
    await coverAndReveal(() => {
      fake.client.scheduleSetup = async () => {
        throw new Error('Offline')
      }
    })
    await settle(20)
    expect(text()).includes('could not load')
    const before = fake.saves.length
    await tapLabel('Demo Regular Game length in minutes: 90')
    await fill('Edit Demo Regular Game length in minutes', '75')
    await key('Enter')
    expect(fake.saves).has.lengthOf(before)
    expect(text()).includes('could not be read again')
    fake.client.scheduleSetup = read
    await press('Retry')
    await settle(50)
    expect(text()).not.includes('could not load')
  })

  it('edits a size, doubleheaders, a number and the dates from the grid', async () => {
    const fake = fakeClient(setupOf())
    const calls = { fieldManager: 0, divisions: [] as string[], builds: 0 }
    await show(fake.client, calls)
    await tapLabel('Demo Regular Size: 50/70')
    await press('60/90')
    await settle(20)
    expect(fake.saves.at(-1)?.[1].fieldSize).equals('60/90')
    expect(hasLabel('Demo Regular Size: 60/90')).equals(true)
    await tapLabel('Demo Regular Doubleheaders: Only if necessary')
    await press('Never')
    await settle(20)
    expect(fake.saves.at(-1)?.[1].doubleheaders).equals('never')
    await tapLabel('Demo Regular Game length in minutes: 90')
    await fill('Edit Demo Regular Game length in minutes', '92')
    await key('Enter')
    expect(text()).includes('Game MINS: choose 30 to 600, in 5-minute steps.')
    await fill('Edit Demo Regular Game length in minutes', '')
    await key('Enter')
    expect(text()).includes('Game MINS: choose 30 to 600')
    await fill('Edit Demo Regular Game length in minutes', '75')
    await key('Enter')
    expect(fake.saves.at(-1)?.[1].gameMinutes).equals(75)
    expect(hasLabel('Demo Regular Game length in minutes: 75')).equals(true)
    // Each cell's save sends the division's other settings unchanged.
    await tapLabel('Demo Regular Games: 3')
    await fill('Edit Demo Regular Games', '4')
    await key('Tab')
    expect(fake.saves.at(-1)).deep.equals([
      'sea_a',
      {
        ...SETTINGS,
        fieldSize: '60/90',
        doubleheaders: 'never',
        gameMinutes: 75,
        regularGames: 4
      }
    ])
    expect(text()).not.includes('an odd number')
    // Tab opened Max weekday games, past # Games: no exhibition column;
    // Escape leaves it as it was.
    expect(
      hasLabel(
        'Edit Demo Regular Most games a team plays on weekdays in a week'
      )
    ).equals(true)
    await key('Escape')
    expect(
      hasLabel('Demo Regular Most games a team plays on weekdays in a week: 1')
    ).equals(true)
    expect(hasLabel('Demo Regular Exhibition games: 1')).equals(false)
    // No dialog opens for a number.
    expect(text()).not.includes('Game length, in minutes')
    expect(fake.saves.length).equals(4)
  })

  it('saves and builds a division at the UTC default with no zone, as every other', async () => {
    const fake = fakeClient(
      setupOf({
        divisions: [
          division({ timezone: 'UTC' }),
          division({ id: 'sea_c', name: 'Demo Fall' })
        ],
        divisionIds: ['sea_a', 'sea_c']
      })
    )
    const calls = { fieldManager: 0, divisions: [] as string[], builds: 0 }
    await show(fake.client, calls)
    await tapLabel('Demo Regular Game length in minutes: 90')
    await fill('Edit Demo Regular Game length in minutes', '75')
    await key('Enter')
    await tapLabel('Demo Regular Games: 3')
    await fill('Edit Demo Regular Games', '4')
    await key('Enter')
    await tapLabel('Demo Fall Game length in minutes: 90')
    await fill('Edit Demo Fall Game length in minutes', '80')
    await key('Enter')
    expect(fake.saves.map(([divisionId]) => divisionId)).deep.equals([
      'sea_a',
      'sea_a',
      'sea_c'
    ])
    // A division is only dates: no save or build names a zone.
    expect(fake.extras).deep.equals([[], [], []])
    for (const [, saved] of fake.saves)
      expect(saved).not.have.property('timezone')
    await tapText('Build Schedule')
    await settle(20)
    expect(fake.builds).deep.equals([
      { mode: 'full', practices: true, run: runOf('sea_a', 'sea_c') }
    ])
  })

  it('saves a sheet’s choice after a cell’s save still in flight, onto what that save stored', async () => {
    let release = (): void => undefined
    const fake = fakeClient(
      setupOf({ divisions: [division({ timezone: 'UTC' })] }),
      {
        holdFirstSave: new Promise(resolve => {
          release = resolve
        })
      }
    )
    const calls = { fieldManager: 0, divisions: [] as string[], builds: 0 }
    await show(fake.client, calls)
    await tapLabel('Demo Regular Game length in minutes: 90')
    await fill('Edit Demo Regular Game length in minutes', '75')
    await key('Enter')
    // The cell's save is still on its way when the size is chosen.
    await tapLabel('Demo Regular Size: 50/70')
    await press('60/90')
    await settle(20)
    expect(fake.saves).length(1)
    release()
    await settle(50)
    expect(fake.saves).deep.equals([
      ['sea_a', { ...SETTINGS, gameMinutes: 75 }],
      ['sea_a', { ...SETTINGS, gameMinutes: 75, fieldSize: '60/90' }]
    ])
    expect(fake.extras).deep.equals([[], []])
    expect(hasLabel('Demo Regular Game length in minutes: 75')).equals(true)
    expect(hasLabel('Demo Regular Size: 60/90')).equals(true)
  })

  it('builds only after a cell’s save still in flight, and on what it stored', async () => {
    let release = (): void => undefined
    const fake = fakeClient(setupOf(), {
      holdFirstSave: new Promise(resolve => {
        release = resolve
      })
    })
    const calls = { fieldManager: 0, divisions: [] as string[], builds: 0 }
    await show(fake.client, calls)
    await tapLabel('Demo Regular Game length in minutes: 90')
    await fill('Edit Demo Regular Game length in minutes', '75')
    await key('Enter')
    // Build is tapped while the cell's save is still on its way.
    expect(disabled(buildButton())).equals(false)
    await tapText('Build Schedule')
    await settle(20)
    expect(fake.saves).length(1)
    expect(fake.builds).deep.equals([])
    release()
    await settle(50)
    expect(fake.builds).deep.equals([
      { mode: 'full', practices: true, run: runOf('sea_a') }
    ])
    expect(calls.builds).equals(1)
  })

  it('takes one build for a double tap, while it readies and while it runs', async () => {
    let release = (): void => undefined
    let finish = (): void => undefined
    const fake = fakeClient(setupOf(), {
      holdFirstSave: new Promise(resolve => {
        release = resolve
      }),
      engine: async () => {
        await new Promise<void>(resolve => {
          finish = resolve
        })
      }
    })
    const calls = { fieldManager: 0, divisions: [] as string[], builds: 0 }
    await show(fake.client, calls)
    await tapLabel('Demo Regular Game length in minutes: 90')
    await fill('Edit Demo Regular Game length in minutes', '75')
    await key('Enter')
    // Tapped twice while the cell's save is still on its way.
    await tapText('Build Schedule')
    await settle(20)
    expect(disabled(buildButton())).equals(true)
    await tapText('Build Schedule')
    release()
    await settle(50)
    expect(fake.saves).length(1)
    expect(fake.builds).deep.equals([
      { mode: 'full', practices: true, run: runOf('sea_a') }
    ])
    // And again while the build runs in the modal.
    expect(disabled(buildButton())).equals(true)
    await tapText('Build Schedule')
    await settle(20)
    expect(fake.builds).length(1)
    await act(async () => {
      finish()
    })
    await settle(20)
    expect(calls.builds).equals(1)
    expect(disabled(buildButton())).equals(false)
  })

  it('checks a build again on what a cell’s save in flight stored', async () => {
    let release = (): void => undefined
    const fake = fakeClient(
      setupOf({
        divisions: [division({ settings: { ...SETTINGS, exhibitionGames: 0 } })]
      }),
      {
        holdFirstSave: new Promise(resolve => {
          release = resolve
        })
      }
    )
    const calls = { fieldManager: 0, divisions: [] as string[], builds: 0 }
    await show(fake.client, calls)
    await tapLabel('Demo Regular Games: 3')
    await fill('Edit Demo Regular Games', '0')
    await key('Enter')
    await tapText('Build Schedule')
    await settle(20)
    release()
    await settle(50)
    // No games left to schedule: nothing is built.
    expect(fake.saves.at(-1)?.[1].regularGames).equals(0)
    expect(fake.builds).deep.equals([])
    expect(text()).includes(
      'Must fix: Demo Regular has no games or practices to schedule.'
    )
    expect(disabled(buildButton())).equals(true)
  })

  it('keeps a cell’s save that lands while a choice is on its way, when the choice answers last', async () => {
    let releaseSave = (): void => undefined
    let releaseChoice = (): void => undefined
    const fake = fakeClient(
      setupOf({
        fields: [field(), field({ id: 'fld_two', name: 'Field 2' })]
      }),
      {
        holdFirstSave: new Promise(resolve => {
          releaseSave = resolve
        }),
        holdChoice: new Promise(resolve => {
          releaseChoice = resolve
        })
      }
    )
    const calls = { fieldManager: 0, divisions: [] as string[], builds: 0 }
    await show(fake.client, calls)
    await tapLabel('Demo Regular Games: 3')
    await fill('Edit Demo Regular Games', '8')
    await key('Enter')
    // A field is checked while the cell's save is on its way; the choice
    // reads the old count, and answers after the save.
    await tapLabel('Auto-schedule Demo Fall')
    await settle(20)
    expect(fake.choices.at(-1)?.divisionIds).deep.equals(['sea_a', 'sea_c'])
    releaseSave()
    await settle(50)
    expect(hasLabel('Demo Regular Games: 8')).equals(true)
    releaseChoice()
    await settle(50)
    expect(hasLabel('Demo Regular Games: 8')).equals(true)
  })

  it('saves a cell still open before a native build or a division’s screen, and goes nowhere when it refuses', async () => {
    // A native tap on a button leaves the cell focused: no blur saves it.
    const was = Platform.OS
    try {
      Platform.OS = 'ios'
      const fake = fakeClient(setupOf(), {
        listed: [
          {
            previewId: 'spv_old',
            gameKey: 'g1',
            gameId: 'gam_1',
            divisionId: 'sea_a',
            homeTeamId: 'tem_hawks',
            awayTeamId: 'tem_owls',
            homeTeamName: 'Demo Hawks',
            awayTeamName: 'Demo Owls',
            startAt: '2027-04-17T14:00:00.000Z',
            endAt: '2027-04-17T15:30:00.000Z',
            timezone: 'America/New_York',
            exhibition: false,
            fieldId: null,
            reason: 'declined'
          }
        ]
      })
      const calls = { fieldManager: 0, divisions: [] as string[], builds: 0 }
      await show(fake.client, calls)
      await tapLabel('Demo Regular Game length in minutes: 90')
      await fill('Edit Demo Regular Game length in minutes', '75')
      await tapText('Build Schedule')
      await settle(50)
      expect(fake.sent).deep.equals(['save', 'build'])
      expect(fake.saves[0][1].gameMinutes).equals(75)
      expect(calls.builds).equals(1)
      // A refused number keeps the cell open, and nothing is built or opened.
      await tapLabel('Demo Regular Game length in minutes: 75')
      await fill('Edit Demo Regular Game length in minutes', '77')
      await tapText('Build Schedule')
      await settle(20)
      await tapText('Recalculate just these teams')
      await settle(20)
      await tapLabel('Demo Regular: Set constraints')
      await settle(20)
      expect(fake.sent).deep.equals(['save', 'build'])
      expect(text()).includes('Game MINS: choose')
      expect(calls.divisions).deep.equals([])
      // Fixed, it saves before the division's screen opens.
      await fill('Edit Demo Regular Game length in minutes', '80')
      await tapLabel('Demo Regular: Set constraints')
      await settle(50)
      expect(fake.sent).deep.equals(['save', 'build', 'save'])
      expect(fake.saves[1][1].gameMinutes).equals(80)
      expect(calls.divisions).deep.equals(['sea_a'])
      // And before a recalculation.
      await tapLabel('Demo Regular Game length in minutes: 80')
      await fill('Edit Demo Regular Game length in minutes', '85')
      await tapText('Recalculate everything')
      await settle(50)
      expect(fake.sent).deep.equals(['save', 'build', 'save', 'save', 'build'])
      expect(fake.saves[2][1].gameMinutes).equals(85)
      expect(calls.builds).equals(2)
    } finally {
      Platform.OS = was
    }
  })

  it('saves a cell still open before the native Field Manager row, and goes nowhere when it refuses', async () => {
    // A native tap on a button leaves the cell focused, and the Field
    // Manager's screen replaces this one with no blur to save it.
    const was = Platform.OS
    try {
      Platform.OS = 'ios'
      const fake = fakeClient(setupOf())
      await mount(
        <AutoSchedulerScreen
          client={fake.client}
          leagueId="lea_a"
          leagueName="Demo League A"
          onBack={() => undefined}
          onOpenLeagueSearch={() => undefined}
          onOpenLeague={() => undefined}
          onOpenSeasons={() => undefined}
          onOpenGroups={() => undefined}
          onFieldManager={() => {
            fake.sent.push('fieldManager')
          }}
          onOpenDivision={() => undefined}
          onOpenDivisionPage={() => undefined}
          onOpenRanks={() => undefined}
          onOpenPreview={() => undefined}
        />
      )
      await settle(50)
      const row = FIELD_MANAGER
      // The row saves the cell, then opens the Field Manager.
      await tapLabel('Demo Regular Game length in minutes: 90')
      await fill('Edit Demo Regular Game length in minutes', '75')
      await press(row)
      await settle(50)
      expect(fake.sent).deep.equals(['save', 'fieldManager'])
      expect(fake.saves[0][1].gameMinutes).equals(75)
      // A refused number keeps the cell open, and the row does not leave.
      await tapLabel('Demo Regular Game length in minutes: 75')
      await fill('Edit Demo Regular Game length in minutes', '77')
      await settle(20)
      await press(row)
      await settle(20)
      expect(fake.sent).deep.equals(['save', 'fieldManager'])
      expect(text()).includes('Game MINS: choose')
      // Fixed, the row saves it before the Field Manager opens.
      await fill('Edit Demo Regular Game length in minutes', '80')
      await press(row)
      await settle(50)
      expect(fake.sent).deep.equals([
        'save',
        'fieldManager',
        'save',
        'fieldManager'
      ])
      expect(fake.saves[1][1].gameMinutes).equals(80)
    } finally {
      Platform.OS = was
    }
  })

  it('scrolls the screen to lift an open cell the phone’s keyboard covers', async () => {
    const was = Platform.OS
    // The web's Keyboard, put back after; it has no metrics.
    const real = Object.getOwnPropertyDescriptors(Keyboard)
    const elements = window.HTMLElement.prototype
    const rect = Object.getOwnPropertyDescriptor(
      elements,
      'getBoundingClientRect'
    )
    try {
      // On Android the page does this for every field (`usePageKeyboard`).
      Platform.OS = 'ios'
      // The keyboard is up, its top 600 points down the window.
      Object.assign(Keyboard, {
        metrics: () => ({ screenX: 0, screenY: 600, width: 400, height: 300 }),
        isVisible: () => true
      })
      // The screen's scroll view starts 24 points down; the cell sits at 700.
      Object.defineProperty(elements, 'getBoundingClientRect', {
        configurable: true,
        value: function (this: HTMLElement): Partial<DOMRect> {
          return {
            top: this.tagName === 'INPUT' ? 700 : 24,
            left: 0,
            width: 80,
            height: 32
          }
        }
      })
      const fake = fakeClient(setupOf())
      await show(fake.client, { fieldManager: 0, divisions: [], builds: 0 })
      // The outermost scroll view is the screen's own.
      const page = [...document.querySelectorAll('div')].find(
        node => 'scrollResponderScrollNativeHandleToKeyboard' in node
      ) as unknown as Record<string, unknown>
      const asked: unknown[][] = []
      page.scrollResponderScrollNativeHandleToKeyboard = (
        ...args: unknown[]
      ) => {
        asked.push(args)
      }
      await tapLabel('Demo Regular Game length in minutes: 90')
      await settle(20)
      // 16 points clear of the keyboard, counting the scroll view's top.
      expect(asked).deep.equals([
        [document.querySelector('input'), 16 + 24, true]
      ])
    } finally {
      Platform.OS = was
      delete (Keyboard as { metrics?: unknown }).metrics
      Object.defineProperties(Keyboard, real)
      if (rect == null)
        delete (elements as { getBoundingClientRect?: unknown })
          .getBoundingClientRect
      else Object.defineProperty(elements, 'getBoundingClientRect', rect)
    }
  })

  it('details a run field by who owns its venue, leaving the venue to its label', () => {
    expect(setupFieldDetail(field({ sizes: ['46/60', '50/70'] }))).equals(
      '46/60 · 50/70'
    )
    expect(setupFieldDetail(HARBOR_DIAMOND)).equals('50/70 · 60/90 · unclaimed')
    expect(
      setupFieldDetail(
        field({
          venueName: 'Pier Park',
          ours: false,
          ownerNames: ['Demo League B', 'Demo League C']
        })
      )
    ).equals('50/70 · claimed by Demo League B, Demo League C')
    expect(setupFieldDetail(field({ deleted: true, ours: false }))).equals(
      'Deleted. Uncheck it to leave it out.'
    )
  })

  it('says when a save fails, and leaves a deleted field out of changes', async () => {
    const fake = fakeClient(
      setupOf({
        fieldIds: ['fld_one', 'fld_gone'],
        fields: [
          field(),
          field({ id: 'fld_gone', name: 'Field 2', deleted: true })
        ]
      }),
      { failSave: true }
    )
    const calls = { fieldManager: 0, divisions: [] as string[], builds: 0 }
    await show(fake.client, calls)
    expect(hasLabel('Example Park/Field 2')).equals(false)
    await tapLabel('Auto-schedule Demo Fall')
    await settle(20)
    expect(fake.choices.at(-1)?.fieldIds).deep.equals(['fld_one'])
    await tapLabel('Demo Regular Game length in minutes: 90')
    await fill('Edit Demo Regular Game length in minutes', '60')
    await key('Enter')
    // The cell stays open with the reason under the grid, and the rest of
    // the screen stays usable.
    expect(
      document.querySelector('[data-testid="division-schedule-grid"]')!
        .textContent
    ).includes('That could not be saved. Try again.')
    expect(hasLabel('Edit Demo Regular Game length in minutes')).equals(true)
    expect(
      disabled(
        document.querySelector<HTMLElement>(
          '[aria-label="Auto-schedule Demo Fall"]'
        )!
      )
    ).equals(false)
    // A sheet's failure shows at the top of the screen instead.
    await key('Escape')
    await tapLabel('Demo Regular Size: 50/70')
    await press('60/90')
    await settle(20)
    expect(text()).includes('That could not be saved. Try again.')
    expect(hasLabel('Demo Regular Size: 50/70')).equals(true)
  })

  it('names a refused choice, and an empty league', async () => {
    const fake = fakeClient(setupOf(), { failChoice: true })
    const calls = { fieldManager: 0, divisions: [] as string[], builds: 0 }
    await show(fake.client, calls)
    await tapLabel('Auto-schedule Demo Fall')
    await settle(20)
    expect(text()).includes('Choose fields that exist')
    await unmount()
    await show(
      fakeClient(
        setupOf({ divisions: [], fields: [], divisionIds: [], fieldIds: [] })
      ).client,
      calls
    )
    expect(text()).includes('This season has no divisions yet.')
    expect(text()).not.includes('Fields for this run')
    expect(text()).not.includes('Your league has no fields yet.')
    expect(text()).includes('Must fix: Choose a division to schedule.')
  })

  it('asks whether to replace or work around existing games, and says when a build fails', async () => {
    const fake = fakeClient(setupOf(), { existing: 2 })
    const calls = { fieldManager: 0, divisions: [] as string[], builds: 0 }
    await show(fake.client, calls)
    await tapText('Build Schedule')
    await settle(20)
    expect(text()).includes('2 upcoming games are already scheduled')
    await press('Work around them')
    await settle(20)
    expect(fake.builds).deep.equals([
      { mode: 'full', practices: true, run: runOf('sea_a') },
      {
        mode: 'full',
        existing: 'workAround',
        practices: true,
        run: runOf('sea_a')
      }
    ])
    expect(calls.builds).equals(1)
    await tapText('Build Schedule')
    await settle(20)
    await press('Replace them')
    await settle(20)
    expect(fake.builds.at(-1)).deep.equals({
      run: runOf('sea_a'),
      mode: 'full',
      existing: 'replace',
      practices: true
    })
    await tapText('Build Schedule')
    await settle(20)
    await tapLabel('Close')
    await unmount()
    await show(fakeClient(setupOf(), { failBuild: true }).client, calls)
    await tapText('Build Schedule')
    await settle(20)
    expect(text()).includes('The schedule couldn’t be built')
    expect(text()).includes('The engine stopped')
  })

  it('on iOS asks about existing games once the build’s window has gone, and builds once the question has', async () => {
    const was = Platform.OS
    try {
      Platform.OS = 'ios'
      let answer = (): void => undefined
      const fake = fakeClient(setupOf(), {
        existing: 2,
        engine: async () => {
          await new Promise<void>(resolve => {
            answer = resolve
          })
        }
      })
      const calls = { fieldManager: 0, divisions: [] as string[], builds: 0 }
      const question = '2 upcoming games are already scheduled'
      /** The server's answer to the build under way. */
      const answered = async (): Promise<void> => {
        expect(text()).includes('Building schedule')
        await act(async () => {
          answer()
        })
        await settle(20)
      }
      /** What iOS says of each modal on its way out, once it has gone. */
      const gone = async (): Promise<void> => {
        // The question's sheet slides down first, and only then is dismissed.
        await settle(EXIT_MS + 120)
        await act(async () => {
          for (const { visible, onDismiss } of propsOf<AppModalProps>(Native))
            if (visible === false) onDismiss?.()
        })
        await settle(20)
      }
      // Nothing here waits for a time: only what iOS says lets a modal come.
      await show(fake.client, calls, createModalPresence(60_000))
      // The question comes each time.
      for (const round of [1, 2]) {
        await tapText('Build Schedule')
        await answered()
        expect(fake.builds).length(round * 2 - 1)
        expect(text(), 'the window is still going').not.includes(question)
        await gone()
        expect(text()).includes(question)
        await press('Replace them')
        await settle(20)
        expect(fake.builds, 'the question is still going').length(round * 2 - 1)
        await gone()
        expect(fake.builds).length(round * 2)
        expect(fake.builds.at(-1)).deep.equals({
          run: runOf('sea_a'),
          mode: 'full',
          existing: 'replace',
          practices: true
        })
        await answered()
        await gone()
        expect(calls.builds, 'the preview opened').equals(round)
      }
    } finally {
      Platform.OS = was
    }
  })

  it('lists games that need rescheduling, and recalculates their teams or everything', async () => {
    const listed: GameToReschedule[] = [
      {
        previewId: 'spv_old',
        gameKey: 'g1',
        gameId: 'gam_1',
        divisionId: 'sea_a',
        homeTeamId: 'tem_hawks',
        awayTeamId: 'tem_owls',
        homeTeamName: 'Demo Hawks',
        awayTeamName: 'Demo Owls',
        startAt: '2027-04-17T14:00:00.000Z',
        endAt: '2027-04-17T15:30:00.000Z',
        timezone: 'America/New_York',
        exhibition: false,
        fieldId: null,
        reason: 'declined'
      },
      {
        previewId: 'spv_old',
        gameKey: 'g2',
        gameId: null,
        divisionId: 'sea_a',
        homeTeamId: 'tem_foxes',
        awayTeamId: 'tem_hawks',
        homeTeamName: 'Demo Foxes',
        awayTeamName: 'Demo Hawks',
        startAt: '2027-04-24T14:00:00.000Z',
        endAt: null,
        timezone: 'America/New_York',
        exhibition: false,
        fieldId: null,
        reason: 'teamWithdrew'
      }
    ]
    const fake = fakeClient(setupOf(), { listed })
    const calls = { fieldManager: 0, divisions: [] as string[], builds: 0 }
    await show(fake.client, calls)
    expect(text()).includes('Needs rescheduling')
    expect(text()).includes('Demo Owls at Demo Hawks')
    expect(text()).includes('Declined')
    expect(text()).includes('A team withdrew')
    // In the viewer's time, naming the zone of the field it was placed in.
    expect(text()).includes(
      'Saturday, April 17, 7:00 AM – 8:30 AM · 10:00 AM EDT at the field'
    )
    await tapText('Recalculate just these teams')
    await settle(20)
    expect(fake.builds.at(-1)).deep.equals({
      run: runOf('sea_a'),
      mode: 'partial',
      existing: 'replace',
      teamIds: ['tem_hawks', 'tem_owls', 'tem_foxes']
    })
    await tapText('Recalculate everything')
    await settle(20)
    expect(fake.builds.at(-1)).deep.equals({
      mode: 'full',
      practices: true,
      run: runOf('sea_a')
    })
    expect(calls.builds).equals(2)
  })

  it('lists, counts and places again only the canceled games of the divisions it schedules, in the season it is on', async () => {
    const fall: GameToReschedule = {
      ...TO_RESCHEDULE[0],
      gameKey: 'g3',
      divisionId: 'sea_c',
      homeTeamId: 'tem_geese',
      awayTeamId: 'tem_ducks',
      homeTeamName: 'Demo Geese',
      awayTeamName: 'Demo Ducks'
    }
    const fake = fakeClient(setupOf())
    const asked: string[][] = []
    fake.client.gamesToReschedule = async (...of) => {
      asked.push(of)
      return [...TO_RESCHEDULE, fall]
    }
    await show(fake.client, { fieldManager: 0, divisions: [], builds: 0 })
    expect(asked).deep.equals([['lea_a', SPRING.id]])
    const count = (): string | undefined =>
      propsOf<{ title: string; note?: string }>(StepHeader).find(
        ({ title }) => title === 'Needs rescheduling'
      )?.note
    expect(count()).equals(String(TO_RESCHEDULE.length))
    expect(text()).not.includes('Demo Ducks at Demo Geese')
    await tapText('Recalculate just these teams')
    await settle(20)
    expect(fake.builds.at(-1)?.teamIds).not.includes('tem_geese')
    await tapLabel('Auto-schedule Demo Fall')
    await settle(50)
    expect(count()).equals(String(TO_RESCHEDULE.length + 1))
    expect(text()).includes('Demo Ducks at Demo Geese')
    await tapText('Recalculate just these teams')
    await settle(20)
    expect(fake.builds.at(-1)?.teamIds).includes('tem_geese')
  })

  it('shows a build in the modal, with its log, and opens the preview', async () => {
    let session: BuildSession | undefined
    let finish = (): void => undefined
    const fake = fakeClient(setupOf(), {
      engine: async given => {
        session = given
        await new Promise<void>(resolve => {
          finish = resolve
        })
      }
    })
    const calls = { fieldManager: 0, divisions: [] as string[], builds: 0 }
    await show(fake.client, calls)
    await tapText('Build Schedule')
    await settle(20)
    expect(text()).includes('Building schedule')
    // The button keeps its label: the modal shows the build.
    expect(buildButton().textContent).equals('Build Schedule')
    await act(async () => {
      session?.onProgress?.({
        kind: 'phase',
        phase: 'model',
        ms: 1200,
        detail: { columns: 23776, rows: 10685 }
      })
    })
    expect(text()).includes(
      'Model: 23,776 possible games, 10,685 rules (1.2 s)'
    )
    await act(async () => {
      finish()
    })
    await settle(20)
    expect(calls.builds).equals(1)
    expect(
      document.querySelector('[data-testid="schedule-build-modal"]')
    ).equals(null)
  })

  it('cancels a build from the modal, and opens nothing', async () => {
    let session: BuildSession | undefined
    const fake = fakeClient(setupOf(), {
      engine: async given => {
        session = given
        await new Promise<void>((_resolve, reject) => {
          given.signal?.addEventListener('abort', () => {
            reject(new EngineFailureError('canceled', 'The build was canceled'))
          })
        })
      }
    })
    const calls = { fieldManager: 0, divisions: [] as string[], builds: 0 }
    await show(fake.client, calls)
    await tapText('Build Schedule')
    await settle(20)
    await tapText('Cancel')
    await settle(20)
    expect(session?.signal?.aborted).equals(true)
    expect(calls.builds).equals(0)
    expect(text()).not.includes('Building schedule')
    expect(text()).not.includes('could not')
  })

  it('says when this device can’t run the scheduler', async () => {
    const fake = fakeClient(setupOf(), {
      engine: async () => {
        throw new EngineFailureError(
          'noSolver',
          'This browser has no WebAssembly'
        )
      }
    })
    const calls = { fieldManager: 0, divisions: [] as string[], builds: 0 }
    await show(fake.client, calls)
    await tapText('Build Schedule')
    await settle(20)
    expect(text()).includes('This device can’t run the scheduler')
    expect(text()).includes('This browser has no WebAssembly')
    expect(calls.builds).equals(0)
    await tapText('Close')
    await settle(20)
    expect(text()).not.includes('This device can’t run the scheduler')
  })

  it('offers the league’s previous preview above Build Schedule, and opens it', async () => {
    const latest: LatestPreview = {
      id: 'spv_last',
      status: 'open',
      createdAt: '2027-03-02T20:15:00.000Z',
      divisionIds: ['sea_a'],
      publishedAt: null
    }
    const opened: string[] = []
    await mount(
      <AutoSchedulerScreen
        client={fakeClient(setupOf(), { latest }).client}
        leagueId="lea_a"
        leagueName="Demo League A"
        onBack={() => undefined}
        onOpenLeagueSearch={() => undefined}
        onOpenLeague={() => undefined}
        onOpenSeasons={() => undefined}
        onOpenGroups={() => undefined}
        onFieldManager={() => undefined}
        onOpenDivision={() => undefined}
        onOpenDivisionPage={() => undefined}
        onOpenRanks={() => undefined}
        onOpenPreview={id => {
          opened.push(id)
        }}
      />
    )
    await settle(50)
    const labels = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].map(node => node.textContent)
    const previous = labels.indexOf('Show previous schedule preview')
    expect(previous).at.least(0)
    expect(previous).below(labels.indexOf('Build Schedule'))
    expect(text()).matches(/Built Mar 2, \d{1,2}:\d{2} [AP]M/)
    await tapText('Show previous schedule preview')
    expect(opened).deep.equals(['spv_last'])
  })

  it('hides the previous preview when the league has none, or it can’t be read', async () => {
    for (const latest of [null, new Error('down')]) {
      await show(fakeClient(setupOf(), { latest }).client, {
        fieldManager: 0,
        divisions: [],
        builds: 0
      })
      expect(text()).includes('Build Schedule')
      expect(text()).not.includes('Show previous schedule preview')
      await unmount()
    }
  })

  for (const reduced of [false, true])
    it(`swaps its early-warnings card for “No early warnings.” and back, a line that has gone leaving the card, with Reduce Motion ${reduced ? 'on' : 'off'}`, async () => {
      const odd: SchedulingCheck = {
        kind: 'oddTotal',
        divisionId: 'sea_a',
        message: 'Demo Regular is one game short.',
        blocking: false
      }
      const none: SchedulingCheck = {
        kind: 'noGames',
        divisionId: 'sea_a',
        message: 'Demo Regular has no games or practices to schedule.',
        blocking: true
      }
      let draw: (checks?: SchedulingCheck[]) => void = () => undefined
      function Host(): React.ReactElement {
        const [checks, setChecks] = React.useState<
          SchedulingCheck[] | undefined
        >([none, odd])
        draw = setChecks
        return <EarlyWarnings checks={checks} gap={16} />
      }
      const change = async (checks?: SchedulingCheck[]): Promise<void> => {
        await act(async () => {
          draw(checks)
        })
        await settle(600)
      }
      const card = (): string | undefined =>
        document.querySelector('[data-testid="early-warnings"]')?.textContent ??
        undefined
      const undo = preferMotion(reduced)
      try {
        await mount(<Host />)
        expect(card()).equals(`Must fix: ${none.message}${odd.message}`)
        await change([odd])
        expect(card()).equals(odd.message)
        await change([])
        expect(card()).equals(undefined)
        expect(text()).includes('No early warnings.')
        await act(async () => {
          draw([none])
        })
        if (reduced)
          // Each in a place of its own, so that the note fades where it stood.
          expect(propsOf(InPlaceFade)).length(0)
        else {
          // In one box, which grows once: the note goes over the card, taking no
          // room of its own.
          let over: HTMLElement | null = drawn('No early warnings.')
          while (over != null && over.style.position !== 'absolute')
            over = over.parentElement
          expect(over?.parentElement?.textContent).equals(
            `Must fix: ${none.message}No early warnings.`
          )
        }
        await settle(600)
        expect(card()).equals(`Must fix: ${none.message}`)
        expect(text()).not.includes('No early warnings.')
        // Neither while a league is still to be read, whichever stood there.
        await change()
        expect(text()).equals('')
        await change([])
        expect(text()).equals('No early warnings.')
        await change()
        expect(text()).equals('')
      } finally {
        undo()
      }
    })

  it('gives the early warnings and the note that there are none a box each on a phone, whose lines then move the page themselves', async () => {
    const check = (message: string): SchedulingCheck => ({
      kind: 'oddTotal',
      divisionId: 'sea_a',
      message,
      blocking: false
    })
    let draw: (checks: SchedulingCheck[]) => void = () => undefined
    function Host(): React.ReactElement {
      const [checks, setChecks] = React.useState([check('One.')])
      draw = setChecks
      return <EarlyWarnings checks={checks} gap={16} />
    }
    // Laid out, for the card to have a height to shrink from.
    const undo = [preferMotion(false), onPhone(), layOutEach(() => 40)]
    try {
      await mount(<Host />)
      const boxes = (): RevealProps[] => propsOf<RevealProps>(Reveal)
      // None of them learns its height from the line in it.
      expect(boxes().some(({ resizes }) => resizes === true)).equals(false)
      expect(propsOf(InPlaceFade)).length(0)
      expect(text()).equals('One.')
      await act(async () => {
        draw([])
      })
      // The words that go stand while they fade, as the others come.
      expect(text()).includes('One.')
      expect(text()).includes('No early warnings.')
      expect(boxes().some(({ resizes }) => resizes === true)).equals(false)
    } finally {
      for (const one of undo.reverse()) one()
    }
  })

  it('moves its buttons with Reduce Motion on as an early warning or the previous preview comes or goes above them', async () => {
    const fake = fakeClient(setupOf())
    await showCoverable(fake.client)
    const back = movingEverything()
    const shownAgain = async (
      answers: Partial<TeamStationClient>
    ): Promise<string[]> => {
      standStill()
      await coverAndReveal(() => {
        Object.assign(fake.client, answers)
      })
      return movedViews()
    }
    const setup = (regularGames: number): Partial<TeamStationClient> => ({
      scheduleSetup: async () =>
        setupOf({
          divisions: [
            division({
              settings: { ...SETTINGS, regularGames, exhibitionGames: 0 }
            })
          ]
        })
    })
    try {
      await shownAgain(setup(4))
      expect(await shownAgain(setup(0))).includes(BUTTONS)
      expect(text()).includes(
        'Must fix: Demo Regular has no games or practices to schedule.'
      )
      expect(await shownAgain(setup(4))).includes(BUTTONS)
      expect(text()).includes('No early warnings.')
      const latest: LatestPreview = {
        id: 'spv_last',
        status: 'open',
        createdAt: '2027-03-02T20:15:00.000Z',
        divisionIds: ['sea_a'],
        publishedAt: null
      }
      expect(
        await shownAgain({ latestSchedulePreview: async () => latest })
      ).includes(BUTTONS)
      expect(text()).includes('Show previous schedule preview')
      expect(
        await shownAgain({ latestSchedulePreview: async () => null })
      ).includes(BUTTONS)
    } finally {
      back()
    }
  })

  it('moves the early warnings’ card whole with Reduce Motion on, its lines easing also as what is above it changes with them', async () => {
    const check = (message: string): SchedulingCheck => ({
      kind: 'oddTotal',
      divisionId: 'sea_a',
      message,
      blocking: false
    })
    let draw: (state: {
      checks: SchedulingCheck[]
      above: string
    }) => void = () => undefined
    function Host(): React.ReactElement {
      const [state, setState] = React.useState({
        checks: [check('One.'), check('Two.')],
        above: ''
      })
      draw = setState
      return (
        <MoveScope
          arrangement={[
            state.above,
            ...state.checks.map(({ message }) => message)
          ].join(' ')}
        >
          <EarlyWarnings checks={state.checks} gap={16} />
        </MoveScope>
      )
    }
    const change = async (
      messages: string[],
      above = ''
    ): Promise<string[]> => {
      standStill()
      await act(async () => {
        draw({ checks: messages.map(check), above })
      })
      await settle(50)
      const moved = movedViews()
      const card = document.querySelector('[data-testid="early-warnings"]')
      // The card's own box, not a line in it.
      expect(card?.closest('[style*="REA-LAYOUT"]') != null).equals(
        moved.length > 0
      )
      await settle(600)
      return moved
    }
    await mount(<Host />)
    const back = movingEverything()
    try {
      // As tall as it was in the render that changes its lines: it moves whole,
      // and they change once it is out of sight.
      expect(await change(['Two.'], 'An alert')).deep.equals(['One.Two.'])
      expect(await change(['Two.'])).deep.equals(['Two.'])
      expect(await change(['Two.', 'Three.'], 'An alert')).deep.equals(['Two.'])
      expect(text()).equals('Two.Three.')
      const lines = propsOf<RevealProps>(Reveal).filter(
        ({ layout, eases }) => layout == null && eases === true
      )
      expect(lines).length(2)
      expect(await change([], 'An alert')).deep.equals([])
    } finally {
      back()
    }
  })

  it('says when the previous preview was built or published', () => {
    const latest: LatestPreview = {
      id: 'spv_last',
      status: 'published',
      createdAt: '2027-03-01T20:15:00.000Z',
      divisionIds: [],
      publishedAt: '2027-03-02T20:15:00.000Z'
    }
    expect(latestLabel(latest)).equals('Published Mar 2')
    expect(latestLabel({ ...latest, publishedAt: null })).matches(
      /^Built Mar 1, \d{1,2}:15 [AP]M$/
    )
    expect(latestLabel({ ...latest, status: 'open' })).matches(/^Built Mar 1/)
  })
})
