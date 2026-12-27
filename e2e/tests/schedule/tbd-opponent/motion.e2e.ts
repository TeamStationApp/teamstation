import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'

import { expect } from 'chai'

import {
  checkMotion,
  type MotionFlag,
  type MotionSamples,
  seriesOf
} from '../../../core/motion'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  apiAs,
  button,
  centred,
  GATE,
  gateChoice,
  gateUp,
  gone,
  heroOffers,
  inPlace,
  labelled,
  lineUpGuests,
  motionPage,
  nameSide,
  onWeb,
  open,
  openReduced,
  painted,
  present,
  propose,
  proposed,
  scoreWalk,
  seeded,
  sees,
  sides,
  signedIn,
  tapButton,
  tapCss,
  tapHero,
  tapStill,
  TBD,
  until
} from '../../../rigs/schedule/gameScene'

/**
 * The motion of a TBD game's screens (#203), on the `tbd-opponent` world:
 * the sheet that asks before scoring (`sheet`), Create Game and Game Settings
 * with their team selector and pickers (`form`), and the proposal cards and
 * the game page's hero card (`cards`). Each change is one `checkMotion`: the
 * page's elements, sampled on every frame, must rest before and after it,
 * change, and never snap, jump, pop or swap in one frame. A check's action
 * is a tap in the app or a call to the API, never an address, and it returns
 * once the page shows the last of its new state.
 *
 * Each part is recorded, and `motion-check.log` holds a line for each check.
 * A Mason browser cannot turn Reduce Motion on (mason#79). The swap is checked
 * with the setting answered from inside the page (`openReduced`); unit tests
 * hold it for the rest.
 */

/** What a scenario's checks found, in every part of it. */
class Findings {
  private readonly problems: string[] = []

  constructor(private readonly ctx: HarnessContext) {}

  note(label: string, line: string, found: string[]): void {
    appendFileSync(
      this.ctx.artifact('motion-check.log'),
      [`${label}: ${line}`, ...found.map(each => `  ${each}`), ''].join('\n')
    )
    this.problems.push(...found.map(each => `${label}: ${each}`))
  }

  /** Fails with everything found: one run shows every change that is wrong. */
  none(): void {
    expect(this.problems, 'motion that is not eased').deep.equals([])
  }
}

/** One part of a scenario, recorded, on one page. */
interface Film {
  /**
   * One change: `surface` are the names its elements go by (a test id, a
   * label or a text), each of which the samples must hold.
   */
  check: (
    label: string,
    surface: string[],
    act: () => Promise<void>,
    /** Elements this change alone leaves out. */
    but?: RegExp
  ) => Promise<void>
  stop: () => Promise<void>
}

interface FilmOptions {
  /** The surface alone is judged: what else is on the page is not its change. */
  only?: RegExp
  /** Elements whose flags are no change of what is drawn, and why. */
  ignore?: RegExp[]
  /** The page is in Reduce Motion: a slide is flagged too. */
  reduced?: boolean
}

/** Half of a 60 Hz screen's refresh, in milliseconds. */
const HALF_REFRESH = 8

/**
 * Whether the flag shows nobody anything:
 *
 * - an element with no words of its own (a named box, a button whose
 *   accessible name follows the text inside it) takes, gains or loses a name
 *   in one frame while what it draws stands: the words in it are sampled
 *   apart, and flagged themselves when they jump;
 * - a move from a frame in which the element was not drawn yet (opacity 0);
 * - a view that fades in, sampled in its first frame just before its fade
 *   started there: a frame later it is as faint as a fade a frame old. One
 *   still at nothing then is let by only when that frame came within half a
 *   refresh, too soon for the first to have been on show: a whole refresh
 *   later it had been painted whole, and flashed.
 */
function unseen(flag: MotionFlag, samples: MotionSamples): boolean {
  const { tracks } = samples
  const [before, after] = flag.frames
  const series = seriesOf(samples)
  const opacity = (track: string, frame: number): number => {
    const box = series.get(track)![frame]
    return box == null ? 0 : box[4]
  }
  const drawn = (track: string, frame: number): boolean =>
    opacity(track, frame) > 0.02
  const named = Object.keys(tracks).filter(track =>
    flag.elements.includes(tracks[track].label)
  )
  if (flag.kind === 'snap') return named.every(track => !drawn(track, before))
  if (!['swap', 'pop-in', 'pop-out', 'exit-snap'].includes(flag.kind))
    return false
  const changed = named.filter(
    track => drawn(track, before) !== drawn(track, after)
  )
  if (changed.length === 0) return false
  if (
    changed.every(track => !tracks[track].text && tracks[track].content == null)
  )
    return true
  // The frame its fade started in: whole there alone, then faint and rising.
  const started = flag.kind === 'pop-in' ? after : before
  const { frames } = samples
  const soon =
    started + 1 < frames.length &&
    frames[started + 1].t - frames[started].t < HALF_REFRESH
  return (
    flag.kind !== 'swap' &&
    changed.every(
      track =>
        !drawn(track, started - 1) &&
        opacity(track, started + 1) <= 0.25 &&
        (drawn(track, started + 1) || soon) &&
        opacity(track, started + 2) > opacity(track, started + 1)
    )
  )
}

async function filmed(
  ctx: HarnessContext,
  session: WebSession,
  findings: Findings,
  file: string,
  { only, ignore = [], reduced = false }: FilmOptions = {}
): Promise<Film> {
  const page = motionPage(session.m)
  const entered = new Set<string>()
  const name = file.replace(/\.mp4$/, '')
  await session.m.startRecording({ path: name })
  return {
    check: async (label, surface, act, but) => {
      const report = await checkMotion(page, label, act, {
        dir: ctx.runDir,
        strip: false,
        reducedMotion: reduced,
        entered,
        ignore: but == null ? ignore : [...ignore, but]
      })
      const { samples } = JSON.parse(readFileSync(report.report, 'utf8')) as {
        samples: MotionSamples
      }
      const names = Object.values(samples.tracks).map(track => track.label)
      const lacking = surface.filter(
        wanted => !names.some(name => name.includes(wanted))
      )
      const drawn = report.flags.filter(flag => !unseen(flag, samples))
      const flags = drawn.filter(
        flag => only == null || flag.elements.some(name => only.test(name))
      )
      findings.note(
        label,
        `${report.frames} frames (median ${report.frameMs.median} ms, longest ${report.frameMs.max} ms), settled ${report.settled.before} and ${report.settled.after}, changed ${report.changed}, flags on the surface ${flags.length}, elsewhere on the page ${drawn.length - flags.length}`,
        [
          ...(report.changed ? [] : ['nothing changed']),
          ...(report.settled.before ? [] : ['not settled before']),
          ...(report.settled.after ? [] : ['not settled after']),
          ...lacking.map(name => `"${name}" was never sampled`),
          ...flags.map(
            flag => `${flag.kind} at ${flag.times.join('-')} ms: ${flag.detail}`
          )
        ]
      )
    },
    stop: async () => {
      // The recording stays with the device: the run keeps a copy.
      const stopped = await session.m.stopRecording({ path: name })
      const kept: unknown = stopped?.data
      const video: Uint8Array = await session.m.artifact(
        typeof kept === 'string' && kept !== ''
          ? kept
          : `recordings/${name}.mp4`
      )
      expect(video.length, `${file}, recorded`).gt(0)
      writeFileSync(ctx.artifact(file), video)
    }
  }
}

/**
 * The sheet and what stands under it. The page it opens over and the field it
 * leaves scoring on are other screens, which navigation and scoring draw as
 * they always have.
 */
const SHEET =
  /openSideGate|(are|is|against) TBD$|^Choose t(eam|he team)|^Cancel$|^Only a scorekeeper|scoring-loading|Exit Current Game|Loading game/

/**
 * What the form's checks leave out. Its two side boxes trade names in a swap,
 * where they stand, the page's own box draws nothing, and two modals share the
 * name [dialog]: the words in each are sampled. The search field's clear
 * button is the field's own look, as on every other screen.
 */
const NAMES_ONLY = [
  /^game-side-(home|away)$/,
  /^game-form-page$/,
  /^\[dialog\]$/,
  /^(Clear search|close|search-field-input)$/
]

/** The bell in the page's header counts what waits, as on every screen. */
const HEADER = [/^notification-pending-dot$/]

/** A side just chosen changes under the selector, which covers it. */
const UNDER =
  /^(Choose Away Team|Away|TBD|TB|groups|Away · Team to be decided)$/

/** The foot of a card is covered in the first frame of its eased collapse. */
const FOOT =
  /^(Delete declined entry|Open game proposal|settings-pill-button|game-proposal-delete-.*)$/

/** The first play reorders the page's sections in one frame, as it always has. */
const SECTIONS = /^(pill-slot|glass-tab-.*|Info|Box score|Videos|Plays)$/

/** A button that saves gives its label's place to a spinner, as every button does. */
const BUSY = /^(Score against TBD|Save)$/

const id = (testId: string): string => `[data-testid="${testId}"]`

/** Waits for the element at `css` to read `wanted`, and not `old`. */
async function reads(
  session: WebSession,
  css: string,
  wanted: string,
  old?: string
): Promise<void> {
  await until(
    session,
    `${css} reading "${wanted}"`,
    30_000,
    (selector: string, now: string, was: string) => {
      const node = document.querySelector(selector)
      const text = node == null ? '' : String(node.textContent)
      return text.includes(now) && (was === '' || !text.includes(was))
    },
    css,
    wanted,
    old ?? ''
  )
}

/** Opens the game's page and goes as far as Full game scoring's button. */
async function toScoreChoices(
  ctx: HarnessContext,
  session: WebSession,
  gameId: string
): Promise<void> {
  await open(ctx, session, `/games/${encodeURIComponent(gameId)}`)
  await heroOffers(session, ['Score'])
  await backToScoreChoices(session)
}

async function backToScoreChoices(session: WebSession): Promise<void> {
  await tapHero(session, 'Score')
  await sees(session, 'Full game scoring')
  await painted(session)
}

/**
 * The sheet comes up over scoring and goes; its title follows a side named
 * elsewhere; it goes for good once both are; a refused write's line comes
 * and goes; and, in Coach Game, it comes up again on the way back from Game
 * Settings.
 */
async function sheet(ctx: HarnessContext): Promise<void> {
  onWeb(ctx)
  const findings = new Findings(ctx)
  const world = await seeded(ctx)
  const { division, ravens, herons } = world.ids
  const admin = await apiAs(ctx, world.accounts.divisionAdmin)
  const scorer = world.accounts.divisionScorekeeper.userId
  const both = async (key: string): Promise<string> =>
    await proposed(
      admin,
      world,
      { kind: 'division', id: division },
      { home: null, away: null },
      key
    )
  const named = await both('motion-named')
  const refused = await both('motion-refused')
  const coached = await proposed(
    await apiAs(ctx, world.accounts.ravensCoach),
    world,
    { kind: 'team', id: ravens },
    { home: ravens, away: null },
    'motion-coached'
  )

  const session = await signedIn(ctx, 'divisionScorekeeper')
  await toScoreChoices(ctx, session, named)
  const film = await filmed(
    ctx,
    session,
    findings,
    'open-side-card-motion.mp4',
    { only: SHEET }
  )
  const choices = ['openSideGate', 'Score against TBD', 'Choose team', 'Cancel']
  await film.check(
    'sheet comes up over scoring',
    [...choices, 'Both teams are TBD'],
    async () => {
      await tapButton(session, 'Full game scoring')
      await gateUp(session, 'Both teams are TBD')
    }
  )
  await film.check('sheet goes on Cancel', choices, async () => {
    await tapStill(session, gateChoice('Cancel'))
    await gone(session, GATE)
    await heroOffers(session, ['Score'])
  })
  await backToScoreChoices(session)
  await tapButton(session, 'Full game scoring')
  await gateUp(session, 'Both teams are TBD')
  await film.check(
    'title follows a side named elsewhere',
    ['Both teams are TBD', 'The opponent is TBD'],
    async () => {
      await nameSide(admin, world, named, { homeTeamId: ravens })
      await reads(session, GATE, 'The opponent is TBD', 'Both teams are TBD')
    }
  )
  await film.check(
    'sheet goes once both sides are named, and scoring opens',
    ['openSideGate', 'The opponent is TBD', 'scoring-loading'],
    async () => {
      await nameSide(admin, world, named, { awayTeamId: herons })
      await gone(session, GATE)
      await present(session, 'canvas[data-field-ready="true"]', 60_000)
      await gone(session, id('scoring-loading'))
      await inPlace(session, '[aria-label="Ball"]', 60_000)
    }
  )

  await toScoreChoices(ctx, session, refused)
  await tapButton(session, 'Full game scoring')
  await gateUp(session, 'Both teams are TBD')
  await admin.client.removeRole('division', division, scorer, 'scorekeeper')
  await film.check(
    'a refused write says so',
    choices,
    async () => {
      await tapStill(session, gateChoice('Score against TBD'))
      await present(session, `${GATE} [role="alert"]`)
      await inPlace(session, GATE)
    },
    BUSY
  )
  await admin.client.addRole('division', division, scorer, 'scorekeeper')
  await film.check(
    'the refusal goes on the next tap',
    choices,
    async () => {
      await tapStill(session, gateChoice('Score against TBD'))
      await gone(session, `${GATE} [role="alert"]`)
      await gone(session, GATE)
      await sees(session, 'Assign a pitcher', 60_000)
    },
    BUSY
  )
  await film.stop()
  await session.close()

  const coach = await signedIn(ctx, 'ravensCoach')
  await open(ctx, coach, `/games/${encodeURIComponent(coached)}`)
  await doneWithRsvp(coach)
  await heroOffers(coach, ['Coach'])
  await tapHero(coach, 'Coach')
  await gateUp(coach, 'The opponent is TBD')
  await tapStill(coach, gateChoice('Choose team'))
  await sees(coach, 'Away · Team to be decided')
  const again = await filmed(
    ctx,
    coach,
    findings,
    'open-side-card-coach-motion.mp4',
    { only: SHEET }
  )
  const cancel = await button(coach, id('game-form-game'), 'Cancel')
  await centred(coach, cancel)
  await again.check(
    'sheet comes up again on the way back to Coach Game',
    ['openSideGate', 'Set lineup against TBD', 'The opponent is TBD'],
    async () => {
      await tapStill(coach, cancel)
      await gateUp(coach, 'The opponent is TBD')
    }
  )
  await again.stop()
  await ctx.checkpoint('coach-gate-again', {
    expect: [{ text: 'Set lineup against TBD' }]
  })
  findings.none()
}

/** Closes the RSVP sheet a member who has not replied is shown over a game. */
async function doneWithRsvp(session: WebSession): Promise<void> {
  const rsvp = id('event-rsvp-modal')
  try {
    await present(session, rsvp, 5000)
  } catch {
    return
  }
  await tapStill(session, `${rsvp} ${id('settings-pill-button')}`)
  await gone(session, rsvp)
}

const SWAP = labelled('Swap home and away')
const HOME = id('game-side-home')
const AWAY = id('game-side-away')

/** Swaps the sides, and waits for Home to hold what Away did, at rest. */
async function swap(session: WebSession, home: string): Promise<void> {
  await tapStill(session, SWAP)
  await reads(session, HOME, home, 'Away')
  await inPlace(session, HOME)
  await inPlace(session, AWAY)
}

/** Types into the field `label` in place of what it held. */
async function type(
  session: WebSession,
  label: string,
  text: string
): Promise<void> {
  const css = `input${labelled(label)}`
  await tapStill(session, css)
  await session.m.eraseText()
  await session.m.inputText({ text })
}

/** Create Game's own part, as the division's administrator, who may keep a placeholder. */
async function formParts(
  ctx: HarnessContext,
  findings: Findings
): Promise<void> {
  const world = await seeded(ctx)
  const { ravens, herons, ravensName, heronsName, venueName } = world.ids
  const session = await signedIn(ctx, 'divisionAdmin')
  await open(
    ctx,
    session,
    `/groups/team/${encodeURIComponent(ravens)}/create-game`,
    'Create Game'
  )
  await sees(session, 'Choose Away Team')
  await centred(session, SWAP)
  await painted(session)
  const film = await filmed(ctx, session, findings, 'form-motion.mp4', {
    ignore: NAMES_ONLY
  })

  await film.check(
    'swap with Away unchosen',
    [ravensName, 'Choose Away Team', 'Choose Home Team'],
    async () => {
      await swap(session, 'Choose Home Team')
    }
  )
  await film.check(
    'swap back with Home unchosen',
    [ravensName, 'Choose Away Team', 'Choose Home Team'],
    async () => {
      await swap(session, ravensName)
    }
  )

  const selector = id('team-selector')
  const result = id(`team-result-${herons}`)
  await film.check(
    'team selector comes up',
    ['team-selector', 'team-tbd', 'team-create-placeholder', 'Suggested'],
    async () => {
      await tapStill(session, '[aria-label^="Choose Away Team"]')
      await present(session, id('team-suggested'))
      await gone(session, id('team-loading'))
      await reads(
        session,
        id('team-create-placeholder'),
        'A team that is not on TeamStation yet'
      )
      await inPlace(session, selector)
    }
  )
  await film.check(
    'a search takes the place of the suggestions',
    ['Suggested', 'team-create-placeholder', heronsName],
    async () => {
      await type(session, 'Search all teams', heronsName)
      await gone(session, id('team-suggested'))
      await inPlace(session, result)
    }
  )
  await film.check(
    'a search that matches nothing',
    [heronsName, 'team-unmatched', 'team-create-placeholder'],
    async () => {
      await type(session, 'Search all teams', `Nobody ${world.nonce}`)
      await gone(session, result)
      await reads(session, id('team-unmatched'), `Nobody ${world.nonce}`)
    }
  )
  await film.check(
    'the placeholder form takes the place of the list',
    ['team-tbd', 'team-selector-search', `Kept by ${ravensName}`, 'Continue'],
    async () => {
      await tapStill(session, id('team-create-placeholder'))
      await sees(session, `Kept by ${ravensName}`)
      await gone(session, id('team-selector-list'))
    }
  )
  const step = async (label: string): Promise<void> => {
    await tapStill(
      session,
      await button(session, id('placeholder-step'), label)
    )
  }
  await type(session, 'Team name', 'Owls')
  await film.check(
    'name step to location step',
    ['Team name', 'Location not set', 'Skip', 'Previous step'],
    async () => {
      await step('Continue')
      await reads(
        session,
        id('placeholder-step'),
        'Choose where this team plays',
        'Team name'
      )
    }
  )
  const scene = `input${labelled('City')}`
  await film.check('location scene comes up', ['City', 'Save'], async () => {
    await tapStill(
      session,
      `${id('placeholder-step')} [aria-label^="Location not set"]`
    )
    await inPlace(session, scene)
  })
  await film.check('location scene goes', ['City', 'Save'], async () => {
    // The scene is drawn last, over the selector and the form.
    await tapStill(session, await button(session, 'body', 'Cancel'))
    await gone(session, scene)
  })
  await film.check(
    'location step to logo step',
    ['Location not set', 'Use Placeholder Team'],
    async () => {
      await step('Skip')
      await reads(
        session,
        id('placeholder-step'),
        'Use Placeholder Team',
        'Choose where this team plays'
      )
    }
  )
  await film.check(
    'logo step back to location step',
    ['Use Placeholder Team', 'Location not set'],
    async () => {
      await step('Previous step')
      await reads(
        session,
        id('placeholder-step'),
        'Choose where this team plays',
        'Use Placeholder Team'
      )
    }
  )
  await film.check(
    'location step back to name step',
    ['Location not set', 'Team name'],
    async () => {
      await step('Previous step')
      await inPlace(session, `input${labelled('Team name')}`)
      await gone(session, `${id('placeholder-step')} [aria-label^="Location"]`)
    }
  )
  await film.check(
    'the list comes back in place of the form',
    [`Kept by ${ravensName}`, 'team-tbd', 'team-unmatched'],
    async () => {
      await step('Cancel')
      await present(session, id('team-tbd'))
      await gone(session, id('team-selector-form'))
    }
  )
  await film.check(
    'team selector goes on a choice',
    ['team-selector', 'team-tbd'],
    async () => {
      await tapStill(session, id('team-tbd'))
      await gone(session, selector)
      await reads(session, AWAY, 'Team to be decided')
    },
    UNDER
  )
  await film.check(
    'swap with Away TBD',
    [ravensName, 'Away · Team to be decided', 'Home · Team to be decided'],
    async () => {
      await swap(session, 'Home · Team to be decided')
    }
  )

  const eventType = (label: string): string =>
    `[role="radio"][aria-label*="${label}"]`
  await centred(session, eventType('Practice'))
  await film.check(
    'Event Type to Practice',
    ['game-form-game', 'game-form-event', 'Create Game', 'Create Practice'],
    async () => {
      await tapStill(session, eventType('Practice'))
      await gone(session, id('game-form-game'))
      await sees(session, 'Create event')
    }
  )
  await film.check('Event Type to Other', ['event-title'], async () => {
    await tapStill(session, eventType('Other'))
    await inPlace(session, `input${labelled('Title')}`)
  })
  await film.check('Event Type back to Practice', ['event-title'], async () => {
    await tapStill(session, eventType('Practice'))
    await gone(session, `input${labelled('Title')}`)
  })
  await film.check(
    'Event Type back to Game',
    ['game-form-game', 'game-form-event'],
    async () => {
      await tapStill(session, eventType('Game'))
      await gone(session, id('game-form-event'))
      await present(session, HOME)
    }
  )

  const picker = id('field-picker')
  await centred(session, id('game-field'))
  await film.check(
    'field picker comes up',
    ['field-picker', 'field-picker-search'],
    async () => {
      await tapStill(session, id('game-field'))
      await inPlace(session, picker)
      await gone(session, id('field-picker-loading'))
    }
  )
  await type(session, 'Search venues', venueName)
  const venue = `[aria-label^=${JSON.stringify(`${venueName},`)}]`
  await inPlace(session, venue)
  await film.check(
    'a field is chosen',
    ['field-picker', 'Clear field', `${venueName}/Field 1`],
    async () => {
      await tapStill(session, venue)
      await gone(session, picker)
      await reads(session, id('game-field'), `${venueName}/Field 1`)
      await inPlace(session, id('game-clear-field'))
    }
  )
  const clear = await button(session, id('game-clear-field'), 'Clear field')
  await centred(session, clear)
  await film.check(
    'the field is cleared',
    ['Clear field', `${venueName}/Field 1`],
    async () => {
      await tapStill(session, clear)
      await gone(session, id('game-clear-field'))
      await reads(
        session,
        id('game-field'),
        'Choose a field from the registry',
        venueName
      )
    }
  )
  for (const [what, row] of [
    ['end date', 'event-schedule-end-date-row'],
    ['end time', 'event-schedule-end-time-row']
  ] as const) {
    await centred(session, labelled(`Set ${what}`))
    await film.check(
      `${what} is set`,
      [`Set ${what}`, `Remove ${what}`, 'Ends three hours after the start.'],
      async () => {
        await tapStill(session, labelled(`Set ${what}`))
        await inPlace(session, id(row))
        await gone(session, labelled(`Set ${what}`))
      }
    )
    await film.check(
      `${what} is removed`,
      [`Set ${what}`, `Remove ${what}`, 'Ends three hours after the start.'],
      async () => {
        await tapStill(session, labelled(`Remove ${what}`))
        await gone(session, id(row))
        await gone(session, labelled(`Remove ${what}`))
      }
    )
  }

  const days = id('calendar-days')
  const month = id('calendar-month')
  await centred(session, id('event-schedule-date'))
  await film.check(
    'date dialog comes up',
    ['Choose date', 'calendar-days', 'Use date'],
    async () => {
      await tapStill(session, id('event-schedule-date'))
      await inPlace(session, days)
    }
  )
  await film.check('month list comes', ['calendar-days', 'Mar'], async () => {
    await tapStill(session, month)
    await inPlace(session, `${days} ${labelled('March')}`)
    await gone(session, `${days} [aria-label^="Choose "]`)
  })
  await film.check(
    'another month is chosen',
    ['calendar-month', 'calendar-days'],
    async () => {
      await tapStill(session, `${days} ${labelled('March')}`)
      await reads(session, month, 'March')
      await gone(session, `${days} ${labelled('March')}`)
    }
  )
  await film.check(
    'the month before',
    ['calendar-month', 'February', 'March'],
    async () => {
      await tapStill(session, labelled('Previous month'))
      await reads(session, month, 'February', 'March')
      await gone(session, `${days} [aria-label*="-03-"]`)
    }
  )
  const day = `${days} [aria-label$="-02-10"]`
  await film.check('a day is chosen', ['10'], async () => {
    await tapStill(session, day)
    // Its mark stands behind its number once it is the chosen day.
    await present(session, `${day} > :nth-child(2)`)
  })
  // The last column's: a row its cell no longer fitted would lose it.
  const sunday = await sundayAfter(session, day)
  const bars = await scrollBarsTakeRoom(session)
  await film.check('a Sunday is chosen', [String(sunday)], async () => {
    const strays = await strayCopies(session)
    await tapStill(session, `${days} [aria-label$="-02-${sunday}"]`)
    expect(await strays(), 'numbers and marks out of their cells').deep.equals(
      []
    )
  })
  await bars()
  await film.check(
    'date dialog goes',
    ['Choose date', 'event-schedule-date'],
    async () => {
      await tapStill(session, await button(session, 'body', 'Use date'))
      await gone(session, days)
      await reads(session, id('event-schedule-date'), `-02-${sunday}`)
    }
  )

  const zones = id('timezone-picker')
  await centred(session, id('event-schedule-timezone'))
  await film.check(
    'time zone picker comes up',
    ['timezone-picker', 'timezone-search', 'Choose time zone'],
    async () => {
      await tapStill(session, id('event-schedule-timezone'))
      await inPlace(session, id('timezone-search'))
    }
  )
  await film.check(
    'time zone picker goes',
    ['timezone-picker', 'timezone-search', 'Choose time zone'],
    async () => {
      await tapStill(session, labelled('Cancel time zone picker'))
      await gone(session, zones)
    }
  )
  await film.stop()
  await ctx.checkpoint('form-at-rest', {
    expect: [{ text: ravensName }, { text: TBD }]
  })
  await session.close()
}

/** The day of the month of the Sunday after the day `css` finds, in its month. */
async function sundayAfter(session: WebSession, css: string): Promise<number> {
  const date = await session.web.evaluate(
    (selector: string) =>
      document
        .querySelector(selector)!
        .getAttribute('aria-label')!
        .replace('Choose ', ''),
    css
  )
  const at = new Date(`${date}T00:00:00Z`)
  return at.getUTCDate() + 7 - at.getUTCDay()
}

/**
 * Has every scroll bar take room on the page, as a mouse's do, until the
 * function returned is called: only some of the browsers draw them so.
 */
async function scrollBarsTakeRoom(
  session: WebSession
): Promise<() => Promise<void>> {
  await session.web.evaluate(() => {
    const style = document.createElement('style')
    style.id = 'room-for-scroll-bars'
    style.textContent = '::-webkit-scrollbar { width: 15px }'
    document.head.append(style)
  })
  return async () => {
    await session.web.evaluate(() => {
      document.getElementById('room-for-scroll-bars')!.remove()
    })
  }
}

/**
 * Watches the calendar's days on every frame from now, and answers, when the
 * function returned is called, whatever one of them drew out of its own cell.
 */
async function strayCopies(
  session: WebSession
): Promise<() => Promise<string[]>> {
  await session.web.evaluate(() => {
    const strays: string[] = []
    Object.assign(window, { strayCopies: strays })
    const watch = (): void => {
      for (const cell of document.querySelectorAll(
        '[data-testid="calendar-days"] [aria-label^="Choose "]'
      )) {
        const around = cell.getBoundingClientRect()
        for (const part of cell.children) {
          const { top, left } = part.getBoundingClientRect()
          const [down, across] = [top - around.top, left - around.left]
          if (
            Math.min(down, across) < -1 ||
            down > around.height ||
            across > around.width
          )
            strays.push(
              `${cell.getAttribute('aria-label')}: ${part.textContent}, ${Math.round(down)} down, ${Math.round(across)} across`
            )
        }
      }
      requestAnimationFrame(watch)
    }
    watch()
  })
  return async () => {
    // Past the fade of what the tap changed.
    await new Promise(resolve => setTimeout(resolve, 400))
    return await session.web.evaluate(
      () => (window as unknown as { strayCopies: string[] }).strayCopies
    )
  }
}

/** With Reduce Motion on, a swap moves nothing: each row fades where it stands. */
async function swapReduced(
  ctx: HarnessContext,
  findings: Findings
): Promise<void> {
  const { ravens, ravensName } = (await seeded(ctx)).ids
  const session = await signedIn(ctx, 'divisionAdmin')
  await openReduced(
    ctx,
    session,
    `/groups/team/${encodeURIComponent(ravens)}/create-game`
  )
  await sees(session, 'Choose Away Team')
  await centred(session, SWAP)
  await painted(session)
  const film = await filmed(ctx, session, findings, 'swap-reduced.mp4', {
    ignore: NAMES_ONLY,
    reduced: true
  })
  const rows = [ravensName, 'Choose Away Team', 'Choose Home Team']
  await film.check('swap with Reduce Motion on', rows, async () => {
    await swap(session, 'Choose Home Team')
  })
  await film.check('swap back with Reduce Motion on', rows, async () => {
    await swap(session, ravensName)
  })
  await film.stop()
  await session.close()
}

/** The lines the form shows a coach who may not approve for the other team. */
async function formLines(
  ctx: HarnessContext,
  findings: Findings
): Promise<void> {
  const world = await seeded(ctx)
  const { ravens, herons, division, ravensName, heronsName } = world.ids
  const coach = await apiAs(ctx, world.accounts.ravensCoach)
  const played = await proposed(
    coach,
    world,
    { kind: 'team', id: ravens },
    { home: ravens, away: null },
    'motion-played'
  )
  const scorer = await apiAs(ctx, world.accounts.ravensScorekeeper)
  await lineUpGuests(scorer, played, 'away', 'Away')
  await scoreWalk(scorer, played)
  const divisionGame = await proposed(
    await apiAs(ctx, world.accounts.divisionAdmin),
    world,
    { kind: 'division', id: division },
    { home: ravens, away: herons },
    'motion-withdraw'
  )

  const session = await signedIn(ctx, 'ravensCoach')
  const pick = async (row: string, chosen: string): Promise<void> => {
    await tapCss(session, `[aria-label^=${JSON.stringify(row)}]`)
    await gone(session, id('team-loading'))
    await tapStill(session, chosen)
    await gone(session, id('team-selector'))
  }
  await open(
    ctx,
    session,
    `/groups/team/${encodeURIComponent(ravens)}/create-game`,
    'Create Game'
  )
  await sees(session, 'Choose Away Team')
  const heronsRow = id(`team-result-${herons}`)
  const approval = id('game-approval-line')
  const film = await filmed(ctx, session, findings, 'form-lines-motion.mp4', {
    ignore: NAMES_ONLY
  })
  // The line stands above Save, at the form's foot: the selector is opened
  // and the form then brought there under it, so the check sees the line.
  const under = async (row: string): Promise<void> => {
    await tapCss(session, `[aria-label^=${JSON.stringify(row)}]`)
    await gone(session, id('team-loading'))
    await inPlace(session, id('team-selector'))
    await centred(session, await button(session, id('game-form-game'), 'Save'))
  }
  await under('Choose Away Team')
  await film.check(
    'must approve comes with the team',
    ['game-approval-line', 'must approve', 'Save'],
    async () => {
      await tapStill(session, heronsRow)
      await gone(session, id('team-selector'))
      await inPlace(session, approval)
    }
  )
  await under(`${heronsName}, Away`)
  await film.check(
    'must approve goes with TBD',
    ['game-approval-line', 'must approve', 'Save'],
    async () => {
      await tapStill(session, id('team-tbd'))
      await gone(session, id('team-selector'))
      await gone(session, approval)
    }
  )

  await open(
    ctx,
    session,
    `/games/${encodeURIComponent(played)}/settings`,
    'Game Settings'
  )
  await pick(`${TBD}, Away`, heronsRow)
  const save = await button(session, id('game-form-game'), 'Save')
  await centred(session, save)
  const refusal = 'Keep played games on their original teams'
  await film.check(
    'a refused save says so',
    ['game-form-error', 'Reload game settings', refusal],
    async () => {
      await tapStill(session, save)
      await reads(session, id('game-form-error'), refusal)
      await inPlace(session, id('game-form-error'))
    },
    BUSY
  )
  const reload = await button(
    session,
    id('game-form-error'),
    'Reload game settings'
  )
  await film.check(
    'reloading takes the form out and back in',
    ['game-form-game', 'game-form-loading'],
    async () => {
      await tapStill(session, reload)
      await gone(session, id('game-form-error'))
      await gone(session, id('game-form-loading'))
      await reads(session, AWAY, TBD, heronsName)
    }
  )

  await open(
    ctx,
    session,
    `/games/${encodeURIComponent(divisionGame)}/settings`,
    'Game Settings'
  )
  const withdraw = await button(
    session,
    id(`game-withdraw-${ravens}`),
    `Withdraw ${ravensName}`
  )
  await centred(session, withdraw)
  await film.check(
    'the withdrawal question comes',
    ['game-withdrawal', 'Keep game', 'Confirm withdrawal'],
    async () => {
      await tapStill(session, withdraw)
      await reads(session, id('game-withdrawal'), 'Keep game')
      await inPlace(session, id('game-withdrawal'))
    }
  )
  const keep = await button(session, id('game-withdrawal'), 'Keep game')
  await centred(session, keep)
  await film.check(
    'the withdrawal question goes',
    ['game-withdrawal', 'Keep game', 'Confirm withdrawal'],
    async () => {
      await tapStill(session, keep)
      await gone(session, id('game-withdrawal'))
    }
  )
  await film.stop()
  await ctx.checkpoint('withdrawal-kept', {
    expect: [{ text: ravensName }],
    readBack: async () => {
      expect(await sides(coach, divisionGame)).deep.equals({
        home: ravens,
        away: herons
      })
    }
  })
  await session.close()
}

async function form(ctx: HarnessContext): Promise<void> {
  onWeb(ctx)
  const findings = new Findings(ctx)
  await formParts(ctx, findings)
  await swapReduced(ctx, findings)
  await formLines(ctx, findings)
  findings.none()
}

/** Ravens' proposals, as the division's administrator reads and clears them. */
async function proposalCards(
  ctx: HarnessContext,
  findings: Findings
): Promise<void> {
  const world = await seeded(ctx)
  const { ravens, herons } = world.ids
  const sender = await apiAs(ctx, world.accounts.ravensCoach)
  const refuser = await apiAs(ctx, world.accounts.heronsCoach)
  const ask = async (key: string, days: number): Promise<string> => {
    const made = await propose(
      sender,
      world,
      { kind: 'team', id: ravens },
      { home: ravens, away: herons },
      key,
      days
    )
    expect(made.status, 'waiting for Herons').equals('pending')
    return made.id
  }
  const first = await ask('motion-first', 0)
  const second = await ask('motion-second', 1)
  await refuser.client.decideGameRequest(first, 'decline')

  const session = await signedIn(ctx, 'divisionAdmin')
  await open(
    ctx,
    session,
    `/groups/team/${encodeURIComponent(ravens)}/settings`
  )
  const card = (request: string): string => id(`game-proposal-${request}`)
  const remove = async (request: string): Promise<string> =>
    await button(session, card(request), 'Delete declined entry')
  const removeFirst = await remove(first)
  await centred(session, removeFirst)
  await reads(session, card(second), 'Awaiting approval')
  const film = await filmed(ctx, session, findings, 'proposals-motion.mp4', {
    ignore: HEADER
  })
  await film.check(
    'a deleted card goes, and the next turns declined',
    [
      `game-proposal-${first}`,
      `game-proposal-status-${second}`,
      `game-proposal-delete-${second}`
    ],
    async () => {
      await refuser.client.decideGameRequest(second, 'decline')
      await tapStill(session, removeFirst)
      await gone(session, card(first))
      await reads(session, card(second), 'Declined', 'Awaiting approval')
      await inPlace(session, id(`game-proposal-delete-${second}`))
    },
    FOOT
  )
  const removeSecond = await remove(second)
  await centred(session, removeSecond)
  const third = `game-proposal-${await ask('motion-third', 2)}`
  await film.check(
    'a deleted card goes, and a new one comes',
    [`game-proposal-${second}`, third],
    async () => {
      await tapStill(session, removeSecond)
      await gone(session, card(second))
      await inPlace(session, id(third))
    },
    FOOT
  )
  await film.stop()
  await ctx.checkpoint('third-proposal', {
    expect: [{ text: 'Awaiting approval.*' }]
  })
  await session.close()
}

/** The hero card of a game whose TBD side is named and whose first play comes. */
async function heroCard(
  ctx: HarnessContext,
  findings: Findings
): Promise<void> {
  const world = await seeded(ctx)
  const { ravens, herons, division, heronsName } = world.ids
  const admin = await apiAs(ctx, world.accounts.divisionAdmin)
  const scorer = await apiAs(ctx, world.accounts.divisionScorekeeper)
  const gameId = await proposed(
    admin,
    world,
    { kind: 'division', id: division },
    { home: ravens, away: null },
    'motion-hero'
  )
  const session = await signedIn(ctx, 'heronsCoach')
  await open(ctx, session, `/games/${encodeURIComponent(gameId)}`)
  await reads(session, id('event-hero'), TBD)
  // On Videos a browser holds the Live button's pulse still.
  await tapStill(session, `${labelled('Game sections')} ${labelled('Videos')}`)
  await painted(session)
  const film = await filmed(ctx, session, findings, 'cards-motion.mp4')
  await film.check(
    'the TBD side gets its team, and its coach the actions',
    [TBD, heronsName, 'Coach', 'Event settings', 'Game sections'],
    async () => {
      await nameSide(admin, world, gameId, { awayTeamId: herons })
      await reads(session, id('event-hero'), heronsName, TBD)
      await heroOffers(session, ['Coach'])
      await inPlace(session, labelled('Event settings'))
    }
  )
  await film.check(
    'the first play comes',
    ['game-hero-stats', 'game-hero-replay-row', 'Game sections', '–', '0'],
    async () => {
      await scoreWalk(scorer, gameId)
      await inPlace(session, id('game-hero-replay-row'))
      await reads(session, id('game-hero-stats'), '1 BB')
    },
    SECTIONS
  )
  await film.stop()
  await ctx.checkpoint('hero-card-scored', { expect: [{ text: heronsName }] })
}

async function cards(ctx: HarnessContext): Promise<void> {
  onWeb(ctx)
  const findings = new Findings(ctx)
  await proposalCards(ctx, findings)
  await heroCard(ctx, findings)
  findings.none()
}

export default defineHarness({
  id: 'schedule/tbd-opponent/motion',
  title:
    'The sheet before scoring a TBD game, the game form and its pickers, and the cards that show the game move from state to state',
  kind: 'e2e',
  covers: [
    'src/app/scoring/OpenSideGate.tsx',
    'src/app/screens/CoachGameScreen.tsx',
    'src/app/screens/GameFormScreen.tsx',
    'src/app/screens/TeamSelectorScene.tsx',
    'src/app/screens/PlaceholderTeamForm.tsx',
    'src/app/screens/FieldPickerScene.tsx',
    'src/app/screens/EventDetailsForm.tsx',
    'src/app/screens/GroupGameSchedule.tsx',
    'src/app/components/EventScheduleFields.tsx',
    'src/app/components/FadingText.tsx',
    'src/app/components/GameHeroCard.tsx',
    'src/app/components/Sheet.tsx',
    'src/server/dev/fixtures/tbdOpponent.ts'
  ],
  stack: 'isolated',
  fixtures: ['tbd-opponent'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  sendsNoMail: true,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  scenarios: { sheet, form, cards }
})
