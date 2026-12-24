/**
 * The shape every theme fills in.
 *
 * Structured the way edge-react-gui does it: a theme file declares a private
 * `palette` of raw colours, then maps **component-level names** onto it. A
 * screen therefore asks for `theme.cardBackgroundColor`, never for a hex code
 * and never for `palette.tsBeige`, so a colour can be changed in one place and
 * a second theme is a second mapping rather than a second app.
 */
import type { ScoringSurface } from './scoringSurface'

export interface ThemeGradientPoint {
  x: number
  y: number
}

export interface Theme {
  chatAttentionBackgroundColor: string
  chatAttentionTextColor: string
  /** Scales a size against the device, so 1 rem is one comfortable line. */
  rem: (size: number) => number
  isDark: boolean
  scoringSurface: ScoringSurface
  /** Set only within scoring sheets; main scoring controls keep their theme. */
  scoringSheet?: boolean

  defaultBorderColor: string

  // Backgrounds
  backgroundColor: string
  cardBackgroundColor: string
  cardBackgroundDark: string
  containerBackgroundColor: string
  /**
   * The fill behind a text button while it is held. It stands in for
   * `containerBackgroundColor` there, so a derived theme that overrides that
   * token sets this one too.
   */
  textButtonPressedColor: string
  inactiveBackgroundColor: string
  overlayBackgroundColor: string

  // Text
  primaryTextFont: string
  primaryTextFontSizeRem: number
  primaryTextColor: string
  secondaryTextColor: string
  tertiaryTextColor: string
  placeholderTextColor: string
  secondaryTextFont: string
  regularTextFont: string
  boldTextFont: string
  semiBoldTextFont: string

  // Buttons
  primaryButtonColor: string
  primaryButtonPressedColor: string
  secondaryButtonColor: string
  secondaryButtonPressedColor: string
  secondaryButtonTextColor: string
  buttonGrayColor: string
  clearButtonColor: string
  /** The disc behind the × that empties a field, and the × itself. */
  clearIconBackgroundColor: string
  clearIconColor: string
  buttonTextColor: string
  /** `Button`'s `dark` kind: black with white text, reversed in a dark theme. */
  darkButtonColor: string
  darkButtonPressedColor: string
  darkButtonTextColor: string
  /** The Score action on a game's hero. */
  scoreActionColor: string
  /**
   * The green of an action that adds or starts: Start assessments, Complete
   * and finalize assessment, the create-player plus.
   */
  addActionColor: string
  /** The grey fill of an action that has nothing to do yet, such as Save with no change. */
  idleActionColor: string
  /** The blue pill of the Videos tab's camera setup. */
  streamActionColor: string
  streamActionTextColor: string
  /** A week's day button that is off: its label, white on `tertiaryTextColor`. */
  dayOffTextColor: string
  djActionColor: string

  // Inputs
  inputBackgroundColor: string
  inputBorderColor: string
  inputFocusBorderColor: string
  inputTextColor: string

  // Scoring instruction and decision surfaces
  scoringInstructionBackground: string
  scoringInstructionBorder: string
  scoringNoticeFill: string
  scoringNoticeText: string
  scoringStatusText: string
  scoringInstructionText: string
  scoringCountdownColor: string
  scoringMenuActiveBackground: string
  scoringMenuActiveText: string
  scoringSafeColor: string
  scoringSafeIdleColor: string
  scoringOutColor: string
  scoringOutIdleColor: string
  scoringDecisionText: string

  // Status
  activeColor: string
  /**
   * Initials and icons on an untinted emblem's plate. It stands in for
   * `activeColor` there, so a derived theme that overrides that token sets
   * this one too.
   */
  emblemColor: string
  /**
   * Icons on that same plate, such as the settings gear. It stands in for
   * `secondaryTextColor` there, so a derived theme that overrides that token
   * sets this one too.
   */
  plateIconColor: string
  successColor: string
  warningColor: string
  dangerColor: string
  /**
   * Destructive text on `cardBackgroundColor`: `dangerColor` on a shared card
   * whose surface matches the canvas text. A derived theme that overrides
   * `dangerColor` or `cardBackgroundColor` sets this one too.
   */
  cardDangerColor: string
  /**
   * Approving text on `cardBackgroundColor`: `successColor` on such a card.
   * A derived theme that overrides either sets this one too.
   */
  cardSuccessColor: string
  /**
   * Quieter detail text on `cardBackgroundColor`: `secondaryTextColor` on
   * such a card. A derived theme that overrides either sets this one too.
   */
  cardDetailColor: string
  addEventCardColor: string
  addEventCardTextColor: string
  linkTextColor: string
  liveColor: string
  /**
   * The Live button on a game's hero: white on it, at least 4.5:1. Its own
   * token, so the small live marks drawn in `liveColor` keep their red.
   */
  liveActionColor: string
  /** The Replay button on a game's hero: white on it, at least 4.5:1. */
  replayActionColor: string
  /**
   * The draft's your-turn card, which calls the person to pick: white on it,
   * at least 4.5:1.
   */
  turnCallColor: string
  /** The your-turn card's text, on `turnCallColor`. */
  turnCallTextColor: string
  scheduledColor: string

  /**
   * Badges. A result badge is read at a glance down a list of games, so a win
   * and a loss differ in hue and not only in wording.
   */
  winBadgeBackground: string
  winBadgeTextColor: string
  lossBadgeBackground: string
  lossBadgeTextColor: string
  honourBadgeBackground: string
  honourBadgeTextColor: string
  neutralBadgeBackground: string
  neutralBadgeTextColor: string

  /** The pill tab strip, which repeats on nearly every screen. */
  pillBackground: string
  pillPressedBackground: string
  pillTextColor: string
  /** Six-digit `#RRGGBB`: the iOS glass pill appends its alpha (`GlassTabs`). */
  pillActiveBackground: string
  pillActiveTextColor: string
  /**
   * The gray circle, and its white X, that removes a chosen search location
   * (`LocationPill`, which is otherwise drawn as the neutral kind pill).
   */
  pillCloseColor: string
  pillCloseMarkColor: string
  /** The rail of a sliding choice, which sits straight on the page. */
  sliderTrackBackground: string

  // The header, and the navigation that becomes a sidebar on a wide screen.
  headerBackgroundColor: string
  headerBorderColor: string
  headerTextColor: string
  navBackgroundColor: string
  /**
   * The glass: a translucent fill with the content blurred behind it.
   *
   * Three tokens rather than a colour, because the fallback where a browser
   * cannot blur has to be a different, opaque colour — a tint that reads well
   * over a blur is unreadable over a photograph.
   */
  /**
   * The mark's gradient, from its top-left corner to its bottom-right: the
   * two colours the strokes of the square and its arcs run between.
   */
  markGradientStart: string
  markGradientEnd: string
  glassBackgroundColor: string
  glassFallbackColor: string
  glassBorderColor: string
  glassBlur: string
  navActiveColor: string
  /** The tab capsule's selected highlight where the bar is translucent. */
  navSelectedColor: string
  /** The tab capsule's selected icon and label where the bar is translucent. */
  navTabActiveColor: string
  /** The tab capsule's other icons and labels where the bar is translucent. */
  navTabInactiveColor: string
  navOpaqueBackgroundColor: string
  navOpaqueSelectedColor: string
  navOpaqueActiveColor: string
  navOpaqueInactiveColor: string
  navInactiveColor: string

  /** The dark scoreboard panel a game's score is set on. */
  scoreboardBackground: string
  scoreboardTextColor: string
  scoreboardMutedTextColor: string
  scoreboardAccentColor: string

  /** A Plays tab half-inning's header band, and its words. */
  playsHalfBackground: string
  playsHalfTextColor: string
  /** The outline and words of a play's result pill. */
  playsOutcomeColor: string
  /** The side that scored on a scoring play's score line. */
  playsScoredColor: string

  // The watch path's own names
  highlightRowBackground: string
  highlightRowActiveBackground: string
  scoringControlBackground: string
  scoringControlText: string
  scoringPlayColor: string
  videoBackgroundColor: string
  gridGutterRem: number

  shadowColor: string
  /**
   * The lift under a button or a pill. Stronger than `shadowColor`, which is
   * for large surfaces: the same 10% that reads on a card the width of the
   * screen is invisible under something three centimetres wide.
   */
  scoringSelectorIdle: string
  buttonShadowColor: string
  backgroundGradientColors: string[]
  backgroundGradientStart: ThemeGradientPoint
  backgroundGradientEnd: ThemeGradientPoint

  // Shape and rhythm. Kept here for the same reason as the colours: a corner
  // radius repeated as a number in twelve screens is twelve places to miss.
  radiusSmallRem: number
  radiusRem: number
  radiusLargeRem: number
  /** Fully round, for tabs and status badges. Not a rem — it is a sentinel. */
  radiusPill: number

  spaceXsRem: number
  spaceSmRem: number
  spaceMdRem: number
  spaceLgRem: number
  spaceXlRem: number

  /** Content inset from a card edge or either side of a row divider. */
  cardContentInsetRem: number

  /**
   * How wide the content may grow. The designs are all drawn at phone width;
   * on a desktop a line of text that runs the full window is unreadable, so
   * the container stops here and centres.
   */
  maxContentWidthRem: number
}
