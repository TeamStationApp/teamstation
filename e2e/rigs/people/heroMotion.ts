/**
 * What the screens with a hero card change once they are on show, as lists of
 * steps: `people/slugs/show#motion` makes them on a stack, and the motion job
 * `e2e/motion/heroScreens.ts` over a stand-in server with Reduce Motion on.
 * A step names controls by what they say, holds and refuses requests by the
 * fault server's class names (`requestRules.ts`), and says what must show
 * once it is done.
 */

interface Person {
  userId: string
  name: string
  /** As somebody who may not read the whole name reads it. */
  short: string
}
interface Group {
  id: string
  name: string
  /**
   * What its settings call the row it changes the place by, or a division's
   * the dates.
   */
  place: string
}

/** The groups and people the steps name. */
export interface HeroWorld {
  /** Its name takes three lines beside the emblem on a phone. */
  team: Group
  opponent: Group
  division: Group
  /** It has one season more than its page shows at first. */
  league: Group
  /**
   * Another league the manager runs, whose one season holds two divisions,
   * the first with two teams under it, and the coach and the assistant on its
   * staff; and one
   * with a division and no season.
   */
  groups: Record<
    | 'harbor'
    | 'season'
    | 'morning'
    | 'evening'
    | 'gulls'
    | 'terns'
    | 'cove'
    | 'lone',
    { id: string; name: string }
  >
  comingGame: string
  /** A game that has been played, with a video. */
  finishedGame: string
  people: {
    /** Administers the groups, and the site. */
    manager: Person
    coach: Person
    /** Signed in, on no team. */
    outsider: Person
    player: Person
    teammate: Person
    /** A guardian of the player. */
    relative: Person
    /** Coaches the division named first in `groups`, and nothing else. */
    assistant: Person
  }
  /** The one its league's page shows last, after See more. */
  firstSeason: string
  /** Who has been invited to the team and has not answered. */
  invited: string
  /** A division in which the player has no game. */
  noGames: string
  /** The row that says how players' names show, in a team's and a division's. */
  privacyRow: string
  /** Whom the manager has blocked. */
  blocked: string
  /** An API key the manager made before. */
  apiKey: string
  /** An address the manager has yet to add. */
  newAddress: string
}
export type HeroReader = Exclude<keyof HeroWorld['people'], 'assistant'>

/** How a step drives a page, whichever server is behind it. */
export interface HeroStage {
  /** Opens an address of the app, afresh, for one person or nobody. */
  open: (path: string, reader: HeroReader | null) => Promise<void>
  /**
   * Holds one kind of request until `release`, which answers it; or fails it
   * and every later one, until it is released again.
   */
  hold: (kind: string, then?: 'answer' | 'fail') => Promise<void>
  /** Waits until a request of one kind is held. */
  waits: (kind: string) => Promise<void>
  /** Refuses one kind of request until `release`. */
  refuse: (kind: string) => Promise<void>
  release: (kind: string) => Promise<void>
  /** Presses the control that says `label`. */
  tap: (label: string, role?: string) => Promise<void>
  /** The same, unless `text` comes first with no press. */
  tapUnless: (label: string, text: string) => Promise<void>
  /** Puts text in place of what a field holds. */
  fill: (label: string, text: string) => Promise<void>
  /** Brings what says `label` to the middle of the screen, at once. */
  near: (label: string, role?: string) => Promise<void>
  /** The code mailed to an address. */
  codeFor: (address: string) => Promise<string>
  /** Slides the knob of the control that says `label` to its end. */
  slide: (label: string) => Promise<void>
  /**
   * From here the page's browser has yet to be asked about notifications, and
   * allows them when it is.
   */
  asksForNotifications: () => Promise<void>
  sees: (text: string) => Promise<void>
  gone: (text: string) => Promise<void>
}

/** One change on a page, watched frame by frame. */
export interface HeroChange {
  label: string
  /** Brings the page to just before it; not watched. */
  before?: (on: HeroStage) => Promise<void>
  act: (on: HeroStage) => Promise<void>
  /**
   * It is flagged for what #686 lists: a sheet closes in one frame on the
   * web, a busy button in one swaps its label in one, and so does the Clear
   * of a field that is first typed in.
   */
  known?: true
  /**
   * Two changes, one after the other: what is below follows a line or a step
   * that closes up, and then goes down as the rows its read answers open.
   */
  dips?: true
  /**
   * A line too long for its row goes on scrolling sideways on the page it
   * starts or ends on, so that page may never rest.
   */
  drifts?: true
  /**
   * It opens its page itself, so it can be made again. The app gives a read
   * up after ten seconds, and one held while a slow step opened the page and
   * began to record has then failed by itself.
   */
  repeats?: true
  /**
   * The part that cuts or snaps in it with Reduce Motion on, by a rule of its
   * own that this screen only uses: the job names it beside the step.
   */
  cuts?: string
  /**
   * Labels `checkMotion` leaves out: what moves by an animation of its own
   * that this screen only uses, named where it is used.
   */
  ignore?: Array<string | RegExp>
  /** The same, on a desktop, which has a sidebar. */
  ignoreWide?: Array<string | RegExp>
  /** What a film scrolls to first, for a change below a phone's first screen. */
  filmed?: string
}
/** What `checkMotion` leaves out of a change at one width. */
export const leftOut = (
  change: HeroChange,
  width: number
): Array<string | RegExp> => [
  ...UNDRAWN,
  ...(change.ignore ?? []),
  ...(width > 1000 ? (change.ignoreWide ?? []) : [])
]
/** The changes of one screen, in the order they are made. */
export type HeroChanges = (world: HeroWorld) => HeroChange[]

/**
 * Boxes that draw nothing, so what they do is not seen: the room the pinned
 * pills leave under a short tab, the box around a tab's content, and the one
 * around the header's copy of a name, which fades by itself. And the picture
 * behind a sponsored row, whose box has the row's shape until the picture's
 * own size has come over the network. Every step leaves them out.
 */
export const UNDRAWN = [
  'pinnedSpacer',
  'teamTabContent',
  'playerTabContent',
  'headerHandoff',
  'sponsored-row-background'
]

/** What the fault server says when it fails a request. */
export const FAILED = 'The fault server failed this request'

/** A held answer let go, and what shows, and what no longer, once it has come. */
export const answered = (
  label: string,
  kind: string,
  text: string,
  before?: HeroChange['before'],
  gone?: string
): HeroChange => ({
  label,
  before: async on => {
    await before?.(on)
    await on.waits(kind)
  },
  act: async on => {
    await on.release(kind)
    if (gone !== undefined) await on.gone(gone)
    await on.sees(text)
  }
})
/** A control pressed, and what shows once it has been. */
export const pressed = (
  label: string,
  control: string,
  shows: string,
  before?: HeroChange['before']
): HeroChange => ({
  label,
  before: async on => {
    await before?.(on)
    await on.near(control)
  },
  act: async on => {
    await on.tap(control)
    await on.sees(shows)
  }
})

/** A change that a sheet comes, goes or is busy in (`HeroChange.known`). */
export const inSheet = (change: HeroChange): HeroChange => ({
  ...change,
  known: true
})
/** A screen's changes, each named after it. */
export const named = (screen: string, changes: HeroChange[]): HeroChange[] =>
  changes.map(change => ({ ...change, label: `${screen}: ${change.label}` }))
