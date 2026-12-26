import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  anchoredUnder,
  atOrPastEnd,
  barScale,
  type Bounds,
  cardOf,
  centre,
  deviceLayout,
  dragLine,
  END_MARGIN,
  feedPairs,
  flatten,
  gapAbove,
  type HierarchyNode,
  highlightMarks,
  inside,
  label,
  navTop,
  near,
  OFF_SCREEN,
  phonePageEnd,
  pillNamed,
  PLAYER_CARD_LINE,
  rowsRose,
  TEAM_CARD_LINE,
  TEAM_CARD_SELECTOR,
  teamPath,
  topsOf,
  unitsPerPoint
} from './pinnedHeadLogic'

const box = (
  y: number,
  height = 20,
  x = 0,
  width = 300
): { x: number; y: number; width: number; height: number } => ({
  x,
  y,
  width,
  height
})

describe('pinned head logic', function () {
  it('takes two points either way as the same place', function () {
    expect(near(10, 12)).equals(true)
    expect(near(10, 12.5)).equals(false)
    expect(near(undefined, 1)).equals(false)
    expect(near(1, undefined)).equals(false)
    expect(near(10, 15, 5)).equals(true)
  })

  it('anchors a row right under the pills, or at a page that ends first', function () {
    const middle = { atEnd: false, spacer: 0 }
    const ended = { atEnd: true, spacer: 0 }
    expect(anchoredUnder(middle, 101, 100)).equals(true)
    expect(anchoredUnder(middle, 160, 100)).equals(false)
    expect(anchoredUnder(ended, 160, 100)).equals(true)
    expect(anchoredUnder(ended, 90, 100)).equals(false)
    expect(anchoredUnder({ atEnd: true, spacer: 40 }, 160, 100)).equals(false)
    expect(anchoredUnder(ended, undefined, 100)).equals(false)
  })

  it('finds the nav bar’s top: the capsule’s, iOS’s tab bar, or the foot', function () {
    expect(
      navTop(
        [
          { id: 'tab-bar-capsule', bounds: box(2143, 163) },
          { id: 'tab-home', bounds: box(2169, 137) },
          { id: 'scheduleGame', bounds: box(100) },
          { id: 'tab-chat' }
        ],
        2424
      )
    ).equals(2143)
    expect(navTop([{ id: 'Tab Bar', bounds: box(780, 72) }], 852)).equals(780)
    expect(navTop([{ text: 'Stats', bounds: box(10) }, {}], 852)).equals(852)
  })

  it('reads a phone page at its end, and the room under its last row', function () {
    // The finished division on a cloud Pixel: opened at its own end, the card
    // showing, @ Marlins resting one card margin (16 pt, 42 px) above the
    // capsule.
    const opened = {
      card: box(520, 40),
      pill: box(665, 95),
      rows: { '@ Comets': box(785, 375), '@ Marlins': box(1630, 387) },
      rowTexts: []
    }
    const same = phonePageEnd(opened, opened, 2059, 2.625, 5)
    expect(same).deep.equals({ atEnd: true, spacer: 0 })
    // The same rows with room added under them.
    // 2559 − 2017 − 16 × 2.625.
    expect(phonePageEnd(opened, opened, 2559, 2.625, 5).spacer).to.be.closeTo(
      500,
      0.001
    )
    const rose = { ...opened, rows: { '@ Marlins': box(1500, 387) } }
    expect(phonePageEnd(opened, rose, 2143, 2.625, 5).atEnd).equals(false)
    const pillMoved = { ...opened, pill: box(600, 95) }
    expect(phonePageEnd(opened, pillMoved, 2143, 2.625, 5).atEnd).equals(false)
    const cardGone = { ...opened, card: undefined }
    expect(phonePageEnd(opened, cardGone, 2143, 2.625, 5).atEnd).equals(false)
    const cardMoved = { ...opened, card: box(400, 40) }
    expect(phonePageEnd(opened, cardMoved, 2143, 2.625, 5).atEnd).equals(false)
    const rowGone = { ...opened, rows: { '@ Comets': box(785, 375) } }
    expect(phonePageEnd(opened, rowGone, 2143, 2.625, 5).atEnd).equals(false)
    const noRows = { ...opened, rows: {} }
    expect(phonePageEnd(noRows, noRows, 2143, 2.625)).deep.equals({
      atEnd: false,
      spacer: Infinity
    })
    const noCards = { ...opened, card: undefined }
    expect(phonePageEnd(noCards, noCards, 2143, 2.625, 5).atEnd).equals(true)
  })

  it('keeps one card margin between a page’s last row and the nav bar', function () {
    expect(END_MARGIN).equals(16)
  })

  it('reads a phone’s real scale from the capsule it draws, 62 points tall', function () {
    // A Galaxy S23 with display zoom: 3 px a point, not its width's 2.625.
    expect(
      barScale([{ id: 'tab-bar-capsule', bounds: box(1947, 186) }])
    ).equals(3)
    // iOS draws its own tab bar, in points.
    expect(barScale([{ id: 'Tab Bar', bounds: box(769, 83) }])).equals(
      undefined
    )
    expect(barScale([])).equals(undefined)
  })

  it('finds the card a row’s words sit in, as an iPhone lists them', function () {
    // An iPhone names a game by its pressable, inside the card's padding.
    const nodes = [
      { id: 'scheduleGame', bounds: box(461, 139, 16, 361) },
      { id: 'scheduleGame', bounds: box(614, 139, 16, 361) },
      { text: '@ Marlins', bounds: box(631, 60, 101, 259) }
    ]
    expect(cardOf(nodes, box(631, 60, 101, 259))).deep.equals(
      box(614, 139, 16, 361)
    )
    expect(cardOf(nodes, box(10, 20))).equals(undefined)
    expect(cardOf(nodes, undefined)).equals(undefined)
  })

  it('reads the room under a page’s last card when it is given the cards', function () {
    const layout = {
      card: undefined,
      pill: box(100, 48),
      rows: { '@ Marlins': box(631, 60, 101, 259) },
      rowTexts: []
    }
    // The words end 78 points above the bar, their card 16: no spacer.
    expect(
      phonePageEnd(layout, layout, 769, 1, 2, [box(614, 139, 16, 361)]).spacer
    ).equals(0)
    expect(phonePageEnd(layout, layout, 769, 1, 2).spacer).equals(62)
    // Under iOS's compact bar, reported ten points lower, the margin is 26.
    expect(
      phonePageEnd(layout, layout, 779, 1, 2, [box(614, 139, 16, 361)], 26)
        .spacer
    ).equals(0)
  })

  it('measures the gap from a row’s bottom to the nav bar in points', function () {
    expect(gapAbove(1947, box(1361, 538), 3)).equals(16)
    expect(gapAbove(769, box(584, 169), 1)).equals(16)
    expect(gapAbove(769, undefined, 1)).equals(undefined)
  })

  it('sees rows rise only when a row in both reads moved up', function () {
    expect(rowsRose({ a: { top: 100 } }, { a: { top: 50 } })).equals(true)
    expect(rowsRose({ a: { top: 100 } }, { a: { top: 99 } })).equals(false)
    expect(rowsRose({ a: { top: 100 } }, { b: { top: 0 } })).equals(false)
    expect(topsOf({ a: box(40) })).deep.equals({ a: { top: 40 } })
  })

  it('flattens a hierarchy and reads a node by what it says', function () {
    const tree: HierarchyNode = {
      text: 'root',
      children: [{ accessibilityText: 'a', text: 'b' }, { text: 'c' }]
    }
    expect(flatten(tree).map(label)).deep.equals(['root', 'a', 'c'])
    expect(label({})).equals('')
  })

  it('holds a box inside another, a point either way', function () {
    expect(inside(box(0, 100), box(10, 20, 1, 100))).equals(true)
    expect(inside(box(0, 100), box(-1, 20))).equals(true)
    expect(inside(box(0, 100), box(90, 20))).equals(false)
  })

  it('reads a team screen: its card, pills, content and the rows under them', function () {
    const nodes = flatten({
      children: [
        { text: 'Mudcats', bounds: box(100) },
        { text: '5–3 · 8 played', bounds: box(130) },
        { text: 'Stats', bounds: box(200, 30) },
        // The nav bar's Stats-free destinations at the bottom.
        { text: 'Schedule', bounds: box(800) },
        { id: 'teamTabContent', bounds: box(240, 500) },
        // Scrolled up under the held card: not in view.
        { id: 'scheduleGame', bounds: box(150, 40) },
        { text: '@ Owls, Owls Field', bounds: box(155) },
        {
          id: 'scheduleGame',
          bounds: box(250, 40),
          children: [{ text: 'vs Falcons' }, { text: 'Riverside Park' }]
        },
        { text: 'vs Falcons', bounds: box(252) },
        { text: 'Riverside Park', bounds: box(270) }
      ]
    })
    const layout = deviceLayout(nodes)
    expect(layout.card).deep.equals(box(130))
    expect(layout.pill).deep.equals(box(200, 30))
    expect(layout.content).deep.equals(box(240, 500))
    expect(layout.rows).deep.equals({
      '@ Owls': box(150, 40),
      'vs Falcons': box(250, 40)
    })
    expect(layout.rowTexts).deep.equals(['vs Falcons Riverside Park'])
  })

  it('reads a player screen, and a screen whose pills are off it', function () {
    const player = deviceLayout(
      flatten({
        children: [
          { text: PLAYER_CARD_LINE, bounds: box(130) },
          { id: 'playerTabContent', bounds: box(240) }
        ]
      })
    )
    expect(player.card).deep.equals(box(130))
    expect(player.pill).deep.equals(OFF_SCREEN)
    expect(player.content).deep.equals(box(240))
    expect(player.rows).deep.equals({})
    expect(deviceLayout([{ text: 'nothing' }]).card).equals(undefined)
  })

  it('knows the record line and nothing else', function () {
    expect(TEAM_CARD_LINE.test('5–3 · 8 played')).equals(true)
    expect(TEAM_CARD_LINE.test('3–3–2 · 8 played')).equals(true)
    expect(TEAM_CARD_LINE.test('8 played')).equals(false)
    expect(
      new RegExp(`^${TEAM_CARD_SELECTOR}$`).test('5–9 · 14 played')
    ).equals(true)
  })

  it('marks each highlight by its date line', function () {
    expect(
      highlightMarks([
        { text: 'Nov 3, 2026 · 2nd', bounds: box(300) },
        { text: 'Single', bounds: box(320) },
        { text: 'Nov 1, 2026 · 1st' }
      ])
    ).deep.equals({ 'Nov 3, 2026 · 2nd': 300 })
  })

  it('finds the pill nearest the strip, not the nav bar’s', function () {
    const nodes = [
      { text: 'Schedule', bounds: box(800) },
      { text: 'Schedule', bounds: box(205) },
      { text: 'Schedule' }
    ]
    expect(pillNamed(nodes, 'Schedule', box(200), 390)).deep.equals(box(205))
    expect(pillNamed(nodes, 'Videos', box(200), 390)).equals(undefined)
    // Scrolled off either side, where a tap has no point on the screen.
    for (const x of [-60, 380])
      expect(
        pillNamed(
          [{ text: 'Videos', bounds: box(205, 30, x, 74) }],
          'Videos',
          box(200),
          390
        )
      ).equals(undefined)
    // The strip has scrolled its own Schedule away: the bar's is not it.
    expect(pillNamed(nodes.slice(0, 1), 'Schedule', box(200), 390)).equals(
      undefined
    )
    expect(centre(box(205, 30, 10, 100))).equals('60,220')
  })

  it('counts a phone’s units per point', function () {
    expect(unitsPerPoint(true, 1179)).equals(1)
    expect(unitsPerPoint(false, 1080)).closeTo(2.625, 0.001)
    expect(unitsPerPoint(false, 300)).equals(1)
  })

  it('draws a drag from 40% down, or from 80% up, in units', function () {
    expect(dragLine(400, 1000, 300, 1)).deep.equals({
      x: 200,
      from: 400,
      to: 700
    })
    expect(dragLine(400, 1000, -250, 2)).deep.equals({
      x: 200,
      from: 800,
      to: 300
    })
  })

  it('reads a feed row’s two teams on two lines or on one', function () {
    expect(feedPairs('Falcons\n@ Mudcats', 'Falcons', 'Mudcats')).equals(true)
    expect(feedPairs('Falcons @ Mudcats', 'Falcons', 'Mudcats')).equals(true)
    expect(
      feedPairs('Falcons\nlong gap here\n@ Mudcats', 'Falcons', 'Mudcats')
    ).equals(false)
    expect(feedPairs('Mudcats\n@ Pelicans', 'Mudcats', 'Pelicans')).equals(true)
  })

  it('lets a finished division defer only with its last game at, or below, the page’s end', function () {
    const card = (top: number, bottom: number): Bounds => ({
      x: 16,
      y: top,
      width: 361,
      height: bottom - top
    })
    // An iPhone after a slow drag: the last game's card one card margin
    // over the bar at 769, or still under it on its way.
    expect(atOrPastEnd(card(600, 753), 769, 1, 16, 2)).equals(true)
    expect(atOrPastEnd(card(700, 800), 769, 1, 16, 2)).equals(true)
    // Under iOS's compact bar the end's gap reads 26.
    expect(atOrPastEnd(card(600, 753), 779, 1, 26, 2)).equals(true)
    // An Android phone drawing 3 units a point.
    expect(atOrPastEnd(card(1440, 1899), 1947, 3, 16, 2)).equals(true)
    // The last game stopped mid-screen, room under it: its anchor never ran.
    expect(atOrPastEnd(card(350, 500), 769, 1, 16, 2)).equals(false)
    expect(atOrPastEnd(card(1000, 1500), 1947, 3, 16, 2)).equals(false)
    expect(atOrPastEnd(undefined, 769, 1, 16, 2)).equals(false)
  })

  it('opens a division’s team by its path', function () {
    const world = { ids: { normalTeam: 't1', overTeam: 't2' } }
    expect(teamPath(world)).equals('teams/t1')
    expect(teamPath(world, 'over')).equals('teams/t2')
  })
})
