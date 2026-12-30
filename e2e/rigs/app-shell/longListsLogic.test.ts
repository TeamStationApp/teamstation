import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  acrossScreen,
  belowHeader,
  type Bounds,
  byId,
  centre,
  columnsSide,
  columnStep,
  columnValue,
  contentOf,
  datesOnScreen,
  divisionOrder,
  dragStep,
  flatten,
  footerHeight,
  gameAt,
  gripOf,
  grips,
  heroCounts,
  highest,
  idsWith,
  lastDay,
  leastPlace,
  movedPast,
  openingRow,
  pastStored,
  percentOf,
  pillsBottom,
  pillsTop,
  placeOf,
  reachesScreen,
  readsCertification,
  replaced,
  rowBelow,
  rowDistance,
  rowShift,
  rowsOf,
  scaleOf,
  screenOf,
  sectionPill,
  slidesTo,
  statsPill,
  strokesTo,
  tallestRow,
  travel,
  travelPoints,
  type ViewNode,
  within
} from './longListsLogic'
import { drag } from './longListsPhone'

const PREFIX = 'gam_long_ab12cd34_'
const box = (
  x: number,
  y: number,
  width: number,
  height: number
): ViewNode['bounds'] => ({ x, y, width, height })
const SCREEN: ViewNode = { id: 'root', bounds: box(0, 0, 402, 874) }

/** A schedule row at `y`, with the next game's controls when `place` is given. */
function row(y: number, words: string[], place?: number): ViewNode[] {
  const game = place == null ? undefined : `${PREFIX}${place}`
  return [
    { id: 'scheduleGame', bounds: box(0, y, 402, 80) },
    ...words.map((text, index) => ({
      text,
      type: 'StaticText',
      bounds: box(10 + index * 40, y + 10, 30, 20)
    })),
    ...(game == null
      ? []
      : [
          { id: `schedule-rsvps-${game}`, bounds: box(300, y + 40, 60, 20) },
          {
            id: `schedule-rsvp-control-${game}`,
            bounds: box(300, y + 10, 60, 20)
          },
          {
            id: 'player-rsvp-count-yes',
            text: '1 yes',
            bounds: box(200, y + 40, 40, 20)
          }
        ])
  ]
}

const pills = (y: number): ViewNode[] => [
  { text: 'Stats', type: 'Button', bounds: box(10, y, 60, 30) },
  { text: 'Schedule', bounds: box(80, y, 80, 30) },
  { text: 'Schedule', bounds: box(80, 800, 80, 30) }
]

describe('longListsLogic', function () {
  it('counts a part as on the screen from a tenth of it', function () {
    const screen = { x: 0, y: 0, width: 400, height: 800 }
    const wide = (x: number, y: number): Bounds => ({
      x,
      y,
      width: 1000,
      height: 50
    })
    expect(reachesScreen(wide(0, 300), screen)).equals(true)
    expect(reachesScreen(wide(-900, 300), screen)).equals(true)
    expect(reachesScreen(wide(-901, 300), screen)).equals(false)
    expect(reachesScreen(wide(0, 800), screen)).equals(false)
    expect(reachesScreen(wide(0, -200), screen)).equals(false)
    expect(reachesScreen({ x: 10, y: 10, width: 0, height: 0 }, screen)).equals(
      false
    )
  })

  it('strokes toward a far row one short of it, and four at the most', function () {
    expect(strokesTo(190, 100)).equals(1)
    expect(strokesTo(10, 100)).equals(1)
    expect(strokesTo(350, 100)).equals(2)
    expect(strokesTo(550, 100)).equals(4)
    expect(strokesTo(9000, 100)).equals(4)
    expect(strokesTo(-350, 100)).equals(2)
  })

  it('slides a cell to the middle in equal slides of at most half the screen', function () {
    const screen = { x: 0, y: 0, width: 400, height: 800 }
    const at = (middle: number): Bounds => ({
      x: middle - 50,
      y: 300,
      width: 100,
      height: 50
    })
    expect(slidesTo(at(200), screen)).deep.equals([])
    expect(slidesTo(at(340), screen)).deep.equals([])
    // 900 points to the right: five slides of 180.
    expect(slidesTo(at(1100), screen)).deep.equals(
      Array.from({ length: 5 }, () => ({ start: '80%, 60%', end: '35%, 60%' }))
    )
    expect(slidesTo(at(400), screen)).deep.equals([
      { start: '80%, 60%', end: '30%, 60%' }
    ])
    // Partly on the screen, on its left.
    expect(slidesTo(at(20), screen)).deep.equals([
      { start: '30%, 60%', end: '75%, 60%' }
    ])
  })

  it('flattens a tree and reads its screen, scale and points', function () {
    const tree: ViewNode = {
      ...SCREEN,
      children: [{ id: 'a', children: [{ id: 'b' }] }]
    }
    expect(flatten(tree).map(node => node.id)).deep.equals(['root', 'a', 'b'])
    expect(screenOf(flatten(tree))).deep.equals(SCREEN.bounds)
    expect(() => screenOf([{ id: 'x' }])).throws('No screen')
    // A hub's Android tree: the system navigation bar comes before the screen.
    expect(
      screenOf([
        { type: 'Root' },
        { bounds: box(0, 2196, 1080, 144) },
        { bounds: box(0, 0, 1080, 2340) }
      ])
    ).deep.equals(box(0, 0, 1080, 2340))
    // An iOS list read to its end: its content runs ten thousand points above
    // the screen, which is the Application.
    expect(
      screenOf([
        { type: 'Other', bounds: box(0, -10093, 393, 10945) },
        { type: 'Application', bounds: box(0, 0, 393, 852) }
      ])
    ).deep.equals(box(0, 0, 393, 852))
    expect(scaleOf([{ bounds: box(0, 0, 1206, 2622) }])).equals(3)
    expect(percentOf(201, 437, SCREEN.bounds!)).equals('50%, 50%')
    expect(centre(box(10, 20, 30, 40)!)).equals('25,40')
  })

  it('drags a page by a swipe over its duration on iOS and Android', function () {
    // Since Mason 2.1.0 an iOS swipe moves over its duration and stops with
    // the finger, as an Android one does: one step serves both platforms.
    expect(dragStep('50%, 75%', '50%, 40%', 1600)).deep.equals({
      command: 'swipe',
      options: { start: '50%, 75%', end: '50%, 40%', duration: 1600 }
    })
  })

  it('drags the phone by that swipe on iOS and Android', async function () {
    for (const android of [false, true]) {
      const sent: unknown[] = []
      const m = {
        hierarchy: async () => SCREEN,
        swipe: async (options: unknown) => {
          sent.push(['swipe', options])
        },
        dragPath: async (options: unknown) => {
          sent.push(['dragPath', options])
        }
      }
      await drag({ m, android }, -100, 1600)
      expect(sent).deep.equals([
        [
          'swipe',
          { start: '49.8%, 80.1%', end: '49.8%, 68.6%', duration: 1600 }
        ]
      ])
    }
  })

  it('finds nodes by id, the highest by text, and ids by prefix', function () {
    const nodes: ViewNode[] = [
      { id: 'one', bounds: box(0, 10, 1, 1) },
      { id: 'one' },
      { text: 'Schedule', bounds: box(0, 800, 1, 1) },
      { text: 'Schedule', bounds: box(0, 100, 1, 1) },
      { id: 'notification-row-a' },
      { id: 'notification-row-b' }
    ]
    expect(byId(nodes, 'one')?.bounds?.y).equals(10)
    expect(byId(nodes, 'none')).equals(undefined)
    expect(highest(nodes, 'Schedule')?.bounds?.y).equals(100)
    expect(idsWith(nodes, 'notification-row-')).deep.equals([
      'notification-row-a',
      'notification-row-b'
    ])
  })

  it('says how far a page scrolls to bring a pill just below the header', function () {
    const header = { id: 'app-header', bounds: box(0, 0, 402, 107) }
    const pill = (y: number, scale = 1): ViewNode => ({
      text: 'History',
      bounds: box(190, y, 85, 36 * scale)
    })
    const lower = { text: 'History', bounds: box(20, 700, 60, 20) }
    expect(belowHeader([SCREEN, header, lower, pill(174)], 'History')).equals(
      55
    )
    // There, it is clear of the header; past it, there is a way back.
    expect(belowHeader([SCREEN, header, pill(119)], 'History')).equals(0)
    expect(belowHeader([SCREEN, header, pill(82)], 'History')).equals(-37)
    // An Android tree is in pixels, three to a point here.
    expect(
      belowHeader(
        [
          { id: 'root', bounds: box(0, 0, 1206, 2622) },
          { id: 'app-header', bounds: box(0, 0, 1206, 240) },
          pill(444, 3)
        ],
        'History'
      )
    ).equals(168)
    expect(() => belowHeader([SCREEN, pill(174)], 'History')).throws(
      /No header/
    )
    expect(() => belowHeader([SCREEN, header], 'History')).throws(/no History/)
  })

  it('knows a list replaced from one that stayed or is not read yet', function () {
    expect(replaced(['a', 'b'], ['c', 'd'])).equals(true)
    expect(replaced(['a', 'b'], ['a', 'b'])).equals(false)
    // Scrolled on, it shows a new row beside one it had.
    expect(replaced(['a', 'b'], ['b', 'c'])).equals(false)
    expect(replaced(['a', 'b'], [])).equals(false)
  })

  it('reads a game’s place from any id that holds it', function () {
    expect(placeOf(`schedule-rsvps-${PREFIX}123`, PREFIX)).equals(123)
    expect(placeOf(`umpire-game-${PREFIX}007`, PREFIX)).equals(7)
    expect(Number.isNaN(placeOf(`umpire-game-${PREFIX}tied_1`, PREFIX))).equals(
      true
    )
    expect(Number.isNaN(placeOf('schedule-rsvps-gam_other_1', PREFIX))).equals(
      true
    )
    expect(Number.isNaN(placeOf(undefined, PREFIX))).equals(true)
  })

  it('reads schedule rows, their names, replies and words', function () {
    const nodes = [
      SCREEN,
      ...row(300, ['Practice']),
      ...row(200, ['Demo Hawks', 'Demo Owls'], 41),
      { text: 'Android only', bounds: box(10, 330, 40, 20) }
    ]
    const ios = rowsOf(nodes, false)
    expect(ios.map(found => found.y)).deep.equals([200, 300])
    expect(ios[0].name).equals(`schedule-rsvps-${PREFIX}41`)
    expect(ios[0].replies).equals('1 yes')
    expect(ios[0].words).equals('Demo Hawks Demo Owls')
    expect(ios[1].name).equals(undefined)
    expect(ios[1].words).equals('Practice')
    expect(rowsOf(nodes, true)[1].words).equals('Android only Practice')
    expect(gameAt(nodes, PREFIX, false)).equals(41)
    expect(
      Number.isNaN(gameAt([SCREEN, ...row(10, ['x'])], PREFIX, false))
    ).equals(true)
  })

  it('finds the pills, their foot and a section pill by the strip', function () {
    const nodes = [SCREEN, ...pills(120)]
    expect(statsPill(nodes).type).equals('Button')
    expect(pillsBottom(nodes)).equals(150)
    expect(sectionPill(nodes, 'Schedule').bounds?.y).equals(120)
    expect(() => sectionPill(nodes, 'Videos')).throws('No Videos pill')
    const plain = [
      { text: 'Stats', type: 'StaticText', bounds: box(0, 5, 1, 1) }
    ]
    expect(statsPill(plain).bounds?.y).equals(5)
    expect(() => statsPill([SCREEN])).throws('No section pills')
    expect(pillsTop([{ text: 'Past', bounds: box(0, 77, 1, 1) }])).equals(77)
    expect(() => pillsTop([SCREEN])).throws('No Past pill')
  })

  it('measures travel by the content’s foot on iOS and by games on Android', function () {
    const content = (y: number, height: number): ViewNode => ({
      id: 'teamTabContent',
      bounds: box(0, y, 402, height)
    })
    const from = [
      SCREEN,
      content(-1000, 5000),
      ...row(100, ['a'], 50),
      ...row(300, ['b'], 52)
    ]
    const to = [
      SCREEN,
      content(-1800, 5000),
      ...row(100, ['c'], 60),
      ...row(300, ['d'], 62)
    ]
    expect(contentOf(from).height).equals(5000)
    expect(() => contentOf([SCREEN])).throws('No tab content')
    expect(travel(from, to, false, PREFIX)).equals(800)
    expect(travelPoints(from, to, false, PREFIX, 1)).equals(800)
    expect(travel(from, to, true, PREFIX)).equals(10)
    // Two games over 200 units: 100 a game, at three units a point.
    expect(travelPoints(from, to, true, PREFIX, 3)).equals(333)
    expect(() =>
      travelPoints([SCREEN, ...row(100, ['a'], 50)], to, true, PREFIX, 1)
    ).throws('Two games')
  })

  it('counts on Android the tied games a move passes, which have no place', function () {
    // Eight games at one start stand between seeded games 139 and 140.
    const tie = { place: 140, games: 8 }
    const at = (place: number): ViewNode[] => [
      SCREEN,
      ...row(100, ['a'], place),
      ...row(300, ['b'], place + 1)
    ]
    expect(travel(at(144), at(135), true, PREFIX, tie)).equals(17)
    expect(travel(at(135), at(144), true, PREFIX, tie)).equals(17)
    expect(travel(at(140), at(139), true, PREFIX, tie)).equals(9)
    // Short of the tie, or past it, a move counts its places alone.
    expect(travel(at(159), at(144), true, PREFIX, tie)).equals(15)
    expect(travel(at(140), at(150), true, PREFIX, tie)).equals(10)
    expect(travel(at(133), at(117), true, PREFIX, tie)).equals(16)
    expect(travel(at(144), at(135), true, PREFIX)).equals(9)
  })

  it('reads the latest date the schedule rows draw, next year’s past this month', function () {
    // A row's date box: weekday, month and day, beside its RSVP badge.
    const dated = (y: number, month: string, day: string): ViewNode[] => [
      { id: 'schedule-date', bounds: box(16, y, 80, 160) },
      { text: 'Tue', bounds: box(30, y + 10, 50, 20) },
      { text: month, bounds: box(30, y + 50, 50, 20) },
      { text: day, bounds: box(30, y + 90, 50, 40) },
      { text: '7', bounds: box(340, y + 100, 30, 30) }
    ]
    const december = 11
    const screen = [
      SCREEN,
      ...dated(100, 'Dec', '28'),
      ...dated(300, 'Jan', '05')
    ]
    expect(lastDay(screen, december)).equals((0 + 12) * 32 + 5)
    expect(lastDay([SCREEN, ...dated(100, 'Dec', '28')], december)).equals(
      11 * 32 + 28
    )
    expect(lastDay([SCREEN], december)).equals(-Infinity)
  })

  it('takes only a row dated past the stored page as a page read', function () {
    const dated = (y: number, month: string, day: string): ViewNode[] => [
      { id: 'schedule-date', bounds: box(16, y, 80, 160) },
      { text: month, bounds: box(30, y + 50, 50, 20) },
      { text: day, bounds: box(30, y + 90, 50, 40) }
    ]
    const december = 11
    const stored = lastDay([SCREEN, ...dated(500, 'Jan', '05')], december)
    // The footer collapsing uncovers the stored page's own rows above.
    const uncovered = [
      SCREEN,
      ...dated(100, 'Dec', '30'),
      ...dated(300, 'Jan', '02'),
      ...dated(500, 'Jan', '05')
    ]
    expect(pastStored(uncovered, december, stored)).equals(false)
    expect(
      pastStored([SCREEN, ...dated(100, 'Jan', '06')], december, stored)
    ).equals(true)
    expect(pastStored([SCREEN], december, stored)).equals(false)
  })

  // An iPhone's schedule rows as Legend List pools them: a fixed set of
  // containers, those parked far above the screen among them, each labelled
  // with its game but not its date.
  const pooled = (onScreen: Array<[number, string]>): ViewNode[] => [
    SCREEN,
    ...[-8453, -8312, -8170].map((y, n) => ({
      id: 'schedule-display-row',
      text: `Parked ${n}, Sat · 9:00 AM`,
      bounds: box(16, y, 361, 100)
    })),
    ...onScreen.map(([y, text]) => ({
      id: 'schedule-display-row',
      text,
      bounds: box(16, y, 361, 100)
    }))
  ]
  const game = (n: number): string => `Demo Hawks @ Game ${n}, Sat · 10:00 AM`
  const shown = (
    first: number,
    top: number,
    count: number
  ): Array<[number, string]> =>
    Array.from({ length: count }, (_, n) => [top + n * 141, game(first + n)])
  // The stored page's end: games 10 to 15, nothing past them to scroll to.
  const storedEnd = pooled(shown(10, 44, 6))

  it('lists as many rows on an iPhone however far a read goes', function () {
    // Why rows are not counted: games 20 to 25 after a page was read list
    // as many rows as the stored page's end did.
    const later = pooled(shown(20, 44, 6))
    expect(
      later.filter(node => node.id === 'schedule-display-row').length
    ).equals(
      storedEnd.filter(node => node.id === 'schedule-display-row').length
    )
  })

  it('measures how far a scroll moved the rows on the screen, parked ones aside', function () {
    // Two rows up: game 12, at 326 on the stored end's screen, now at 44.
    expect(rowShift(storedEnd, pooled(shown(12, 44, 6)))).equals(-282)
    expect(rowShift(storedEnd, pooled(shown(10, 104, 6)))).equals(60)
    expect(rowShift(storedEnd, storedEnd)).equals(0)
    // Nothing on the screen in common: no measure.
    expect(rowShift(storedEnd, pooled(shown(40, 44, 6)))).equals(undefined)
    // A label shown twice on a screen is no measure of it.
    const twice = pooled([
      [44, game(10)],
      [185, game(10)]
    ])
    expect(rowShift(twice, twice)).equals(undefined)
  })

  it('measures the footer under the last row and the tallest row', function () {
    // The failed end's own box, which an iPhone lists without its texts.
    const end = [
      ...storedEnd,
      { id: 'paged-list-end-failed', bounds: box(16, 863, 361, 120) }
    ]
    // Game 15 ends at 849; the footer at 983.
    expect(footerHeight(end)).equals(134)
    expect(footerHeight(storedEnd)).equals(undefined)
    expect(tallestRow(end)).equals(100)
  })

  it('takes a scroll past the stored end as rows read past it, and a taller footer as none', function () {
    // A page read: game 13 rises from 467 to 26, games 16 to 18 beneath it.
    expect(movedPast(storedEnd, storedEnd, pooled(shown(13, 26, 6)))).equals(
      true
    )
    // The footer grows by as much as a row, and the same rows rise by it.
    expect(
      movedPast(storedEnd, storedEnd, pooled(shown(10, 44 - 100, 6)))
    ).equals(false)
    // Rising further, with the stored page's own last row still last.
    expect(
      movedPast(storedEnd, storedEnd, pooled(shown(10, 44 - 141, 6)))
    ).equals(false)
    expect(
      movedPast(storedEnd, storedEnd, pooled(shown(10, 44 - 160, 6)))
    ).equals(false)
    // At the stored end nothing moves, and the footer going lowers the rows.
    expect(movedPast(storedEnd, storedEnd, storedEnd)).equals(false)
    expect(movedPast(storedEnd, storedEnd, pooled(shown(10, 104, 6)))).equals(
      false
    )
  })

  it('finds where the list opens under the pills', function () {
    const next = `schedule-rsvp-control-${PREFIX}60`
    const opening = [
      SCREEN,
      ...pills(100),
      ...row(160, ['Practice']),
      ...row(240, ['Demo Hawks'], 60)
    ]
    expect(openingRow(opening, next, false, 2)).deep.include({ under: 30 })
    expect(openingRow(opening, next, false, 2)?.row.words).equals('Practice')
    // iOS: the practice asks too, and is named only by its title's label.
    const ios = [
      SCREEN,
      ...pills(100),
      ...row(160, ['9:00 AM'], 57),
      { id: 'Practice, Thu · 9:00 AM', bounds: box(100, 170, 200, 30) },
      ...row(240, ['Demo Hawks'], 60)
    ]
    expect(openingRow(ios, next, false, 2)).deep.include({ under: 30 })
    // A game already asking before it is not where the list opens.
    const asking = [
      SCREEN,
      ...pills(100),
      ...row(160, ['Demo Owls'], 59),
      ...row(240, ['Demo Hawks'], 60)
    ]
    expect(openingRow(asking, next, false, 2)?.under).equals(110)
    expect(openingRow([SCREEN, ...pills(100)], next, false, 2)).equals(
      undefined
    )
  })

  it('reads the hero’s figures under their names', function () {
    const nodes: ViewNode[] = [
      { text: 'Games', bounds: box(10, 100, 50, 20) },
      { text: '276', bounds: box(12, 130, 40, 20) },
      { text: 'Videos', bounds: box(200, 100, 50, 20) },
      { text: '61', bounds: box(205, 125, 40, 20) },
      { text: '9', bounds: box(205, 400, 40, 20) }
    ]
    expect(heroCounts(nodes)).equals('276 games, 61 videos')
    // The tab bar's Videos comes first in an Android tree.
    const tab: ViewNode = { text: 'Videos', bounds: box(300, 2143, 80, 40) }
    expect(heroCounts([tab, ...nodes])).equals('276 games, 61 videos')
    expect(heroCounts([])).equals('undefined games, undefined videos')
  })

  it('counts the dates on the screen', function () {
    const nodes: ViewNode[] = [
      SCREEN,
      { id: 'schedule-date', bounds: box(10, 100, 10, 10) },
      { id: 'schedule-date', bounds: box(10, 900, 10, 10) },
      { id: 'schedule-date', bounds: box(-50, 100, 10, 10) },
      { id: 'schedule-date' }
    ]
    expect(datesOnScreen(nodes)).equals(1)
  })

  it('reads the umpire sort, the grips and the divisions’ order', function () {
    expect(
      readsCertification([{ text: 'Certification', bounds: box(0, 0, 1, 1) }])
    ).equals(true)
    expect(
      readsCertification([{ text: 'Division', bounds: box(0, 0, 1, 1) }])
    ).equals(false)
    const nodes: ViewNode[] = [
      { text: 'Drag Demo Regular', bounds: box(0, 300, 1, 1) },
      { text: 'Drag Demo Regular', bounds: box(0, 300, 1, 1) },
      { text: 'Drag Demo Playoffs', bounds: box(0, 200, 1, 1) },
      { text: 'Drag Demo Gone' },
      { text: 'Demo Regular', bounds: box(0, 300, 1, 1) },
      { text: 'Demo Playoffs', bounds: box(0, 200, 1, 1) }
    ]
    expect(grips(nodes)).deep.equals([
      'Drag Demo Regular',
      'Drag Demo Playoffs'
    ])
    expect(divisionOrder(nodes)).deep.equals(['Demo Playoffs', 'Demo Regular'])
    expect(gripOf(nodes, 'Demo Playoffs')?.bounds?.y).equals(200)
    // An Android tree: the row is one node, its grip a drawn ≡ inside it.
    const android: ViewNode[] = [
      { text: '≡', bounds: box(87, 843, 48, 87) },
      { text: 'Reorder Demo Playoffs', bounds: box(45, 700, 990, 400) },
      { text: 'Reorder Demo Regular', bounds: box(45, 1100, 990, 400) },
      { text: '≡', bounds: box(87, 1253, 48, 87) }
    ]
    expect(grips(android)).deep.equals([
      'Drag Demo Playoffs',
      'Drag Demo Regular'
    ])
    expect(gripOf(android, 'Demo Regular')?.bounds?.y).equals(1253)
    expect(gripOf(android, 'Demo Gone')).equals(undefined)
    expect(
      grips([{ text: 'Demo Regular', bounds: box(0, 1, 1, 1) }])
    ).deep.equals([])
    expect(
      divisionOrder([
        { text: 'Demo Regular', bounds: box(0, 100, 1, 1) },
        { text: 'Demo Playoffs', bounds: box(0, 200, 1, 1) }
      ])
    ).deep.equals(['Demo Regular', 'Demo Playoffs'])
    expect(() => divisionOrder([])).throws('No two divisions')
  })

  it('places cells on rows and the screen, and finds the reader’s row', function () {
    expect(within(box(0, 100, 400, 60), box(10, 110, 30, 20))).equals(true)
    expect(within(box(0, 100, 400, 60), box(10, 170, 30, 20))).equals(false)
    expect(within(undefined, box(0, 0, 1, 1))).equals(false)
    expect(acrossScreen(box(10, 0, 100, 10)!, SCREEN.bounds!)).equals(true)
    expect(acrossScreen(box(350, 0, 100, 10)!, SCREEN.bounds!)).equals(false)
    const rows: ViewNode[] = [
      { id: `umpire-game-${PREFIX}100`, bounds: box(0, 400, 400, 50) },
      { id: `umpire-game-${PREFIX}099`, bounds: box(0, 300, 400, 50) },
      { id: `umpire-game-${PREFIX}098`, bounds: box(0, 150, 400, 50) },
      { id: `umpire-game-${PREFIX}tied_0`, bounds: box(0, 500, 400, 50) },
      { id: 'umpire-sticky-stack' }
    ]
    expect(rowBelow(rows, 'umpire-game-', 200)?.id).equals(
      `umpire-game-${PREFIX}099`
    )
    expect(rowBelow(rows, 'umpire-game-', 900)).equals(undefined)
    expect(leastPlace(rows, 'umpire-game-', PREFIX)).equals(98)
    expect(Number.isNaN(leastPlace([SCREEN], 'umpire-game-', PREFIX))).equals(
      true
    )
  })

  it('steps an Android wheel toward a row it does not draw', function () {
    const days = Array.from({ length: 30 }, (unused, i) => String(i + 1))
    const prefix = 'umpire-notifications-days-wheel'
    const drawn = (...shown: number[]): ViewNode[] => [
      SCREEN,
      ...shown.map((day, at) => ({
        id: `${prefix}-${day}`,
        bounds: box(400, 1000 + at * 115, 300, 115)
      }))
    ]
    // The column opens at 7, showing 6, 7 and 8: 6 is the way to 3.
    expect(columnStep(drawn(6, 7, 8), prefix, days, '3')?.id).equals(
      `${prefix}-6`
    )
    expect(columnStep(drawn(2, 3, 4), prefix, days, '3')?.id).equals(
      `${prefix}-3`
    )
    // And down the column, toward a later row.
    expect(columnStep(drawn(1, 2), prefix, days, '9')?.id).equals(`${prefix}-2`)
    expect(columnStep([SCREEN], prefix, days, '3')).equals(undefined)
    // It stands on the middle row of the three.
    expect(columnValue(drawn(6, 7, 8), prefix, days)).equals('7')
    expect(columnValue(drawn(2, 3, 4), prefix, days)).equals('3')
    expect(columnValue([SCREEN], prefix, days)).equals(undefined)
    // At the first row the column is padded above it: the column says so.
    const column = { id: prefix, bounds: box(400, 885, 300, 345) }
    expect(columnValue([column, ...drawn(1, 2)], prefix, days)).equals('1')
    expect(() => columnStep(drawn(6), prefix, days, '31')).throws(
      /not an option/
    )
  })

  it('measures the way to an umpire row from the rows drawn', function () {
    const ROW = 'umpire-game-'
    // Rows of 50 from y 100: places 200 to 209, the window 200 to 600.
    const drawn = (first: number, count: number, y = 100): ViewNode[] => [
      SCREEN,
      { id: 'umpire-sticky-stack', bounds: box(0, 0, 402, 200) },
      { id: `${ROW}${PREFIX}tied_0`, bounds: box(0, 40, 402, 50) },
      ...Array.from({ length: count }, (unused, at) => ({
        id: `${ROW}${PREFIX}${String(first + at).padStart(3, '0')}`,
        bounds: box(0, y + at * 50, 402, 50)
      }))
    ]
    const to = (nodes: ViewNode[], target: number): number =>
      rowDistance(nodes, ROW, PREFIX, target, 200, 600)
    // Drawn within the window: there already.
    expect(to(drawn(200, 10), 204)).equals(0)
    // Drawn above it, under the header: down to the aim, 300.
    expect(to(drawn(200, 10), 201)).equals(150 - 300)
    // Drawn below it: up.
    expect(to(drawn(200, 12), 211)).equals(650 - 300)
    // Not drawn, further down: counted from the last row drawn.
    expect(to(drawn(200, 10), 260)).equals(550 + 51 * 50 - 300)
    // Not drawn, further up: counted from the first.
    expect(to(drawn(200, 10), 150)).equals(100 - 50 * 50 - 300)
    // No row of the world's drawn: a page is loading.
    expect(Number.isNaN(to([SCREEN], 200))).equals(true)
  })

  it('says which way columns lie from the headings a header draws', function () {
    const header = (...headings: Array<[string, number]>): ViewNode[] => [
      SCREEN,
      { id: 'umpire-table-header', bounds: box(10, 100, 392, 50) },
      ...headings.map(([text, x]) => ({ text, bounds: box(x, 110, 90, 30) })),
      // Below the header: a cell, not a heading.
      { text: 'Uniform', bounds: box(100, 300, 90, 30) }
    ]
    const side = (nodes: ViewNode[]): string | undefined =>
      columnsSide(
        nodes,
        'umpire-table-header',
        ['Date', 'Notes'],
        ['Uniform', 'Conflicts']
      )
    expect(side(header(['Date', 10], ['Away team', 380]))).equals('later')
    // A heading off the screen does not count.
    expect(side(header(['Date', 10], ['Uniform', 410]))).equals('later')
    expect(side(header(['Field', 10], ['Uniform', 200]))).equals('earlier')
    // Both, or only the positions: they are on the screen.
    expect(side(header(['Notes', -40], ['Uniform', 300]))).equals(undefined)
    expect(side(header(['Plate', 10], ['Field', 200]))).equals(undefined)
    expect(side(header(['Plate', -100]))).equals(undefined)
    expect(side([SCREEN])).equals(undefined)
  })
})
