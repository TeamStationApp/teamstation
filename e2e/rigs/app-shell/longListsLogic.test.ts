import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  acrossScreen,
  byId,
  centre,
  columnsSide,
  columnStep,
  columnValue,
  contentOf,
  datesOnScreen,
  dragStep,
  flatten,
  gameAt,
  gripOf,
  grips,
  heroCounts,
  highest,
  idsWith,
  leastPlace,
  openingRow,
  percentOf,
  pillsBottom,
  pillsTop,
  placeOf,
  readsCertification,
  rowBelow,
  rowDistance,
  rowsOf,
  scaleOf,
  screenOf,
  seasonOrder,
  sectionPill,
  statsPill,
  travel,
  travelPoints,
  type ViewNode,
  within
} from './longListsLogic'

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

  it('drags an iOS page along a path at its pace, an Android one by a swipe', function () {
    // WebDriverAgent's swipe holds its duration before it moves, then moves
    // at XCUITest's pace and lets go moving: a fling, not a drag.
    expect(dragStep(false, '50%, 75%', '50%, 40%', 1600)).deep.equals({
      command: 'dragPath',
      options: { points: ['50%, 75%', '50%, 40%'], duration: 1600 }
    })
    expect(dragStep(true, '50%, 75%', '50%, 40%', 1600)).deep.equals({
      command: 'swipe',
      options: { start: '50%, 75%', end: '50%, 40%', duration: 1600 }
    })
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

  it('reads the umpire sort, the grips and the seasons’ order', function () {
    expect(
      readsCertification([{ text: 'Certification', bounds: box(0, 0, 1, 1) }])
    ).equals(true)
    expect(
      readsCertification([{ text: 'Season', bounds: box(0, 0, 1, 1) }])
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
    expect(seasonOrder(nodes)).deep.equals(['Demo Playoffs', 'Demo Regular'])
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
      seasonOrder([
        { text: 'Demo Regular', bounds: box(0, 100, 1, 1) },
        { text: 'Demo Playoffs', bounds: box(0, 200, 1, 1) }
      ])
    ).deep.equals(['Demo Regular', 'Demo Playoffs'])
    expect(() => seasonOrder([])).throws('No two seasons')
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
