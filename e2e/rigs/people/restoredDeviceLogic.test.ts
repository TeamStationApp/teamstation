import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  boundsOf,
  buttonAround,
  FIELD_SEARCH_EACH_WAY,
  fieldOf,
  fieldSearchStep,
  fieldStep,
  flatten,
  isButton,
  isTextField,
  keyboardAwayStep,
  middleOf,
  named,
  type Node,
  percentOf,
  rowHeight,
  tapStep,
  viewportOf,
  wordsOf
} from './restoredDeviceLogic'

const SCREEN = { x: 0, y: 0, width: 400, height: 800 }

function screen(...children: Node[]): Node {
  return { bounds: SCREEN, children }
}

describe('restored team page phone steps', () => {
  it('flattens a hierarchy depth first', () => {
    const tree = screen({ text: 'a', children: [{ text: 'b' }] }, { text: 'c' })
    expect(flatten(tree).map(n => n.text)).deep.equals([
      undefined,
      'a',
      'b',
      'c'
    ])
  })

  it('knows buttons and fields on both platforms', () => {
    expect(isButton({ type: 'Button' })).equals(true)
    expect(isButton({ type: 'android.widget.Button' })).equals(true)
    expect(isButton({ type: 'StaticText' })).equals(false)
    expect(isButton({})).equals(false)
    expect(isTextField({ type: 'SecureTextField' })).equals(true)
    expect(isTextField({ type: 'android.widget.EditText' })).equals(true)
    expect(isTextField({ type: 'EditText' })).equals(true)
    expect(isTextField({})).equals(false)
  })

  it('finds the row drawn around a badge, where the tree has the badge', () => {
    const badge = { x: 300, y: 214, width: 60, height: 20 }
    const row = { x: 10, y: 200, width: 380, height: 48 }
    const tree = screen(
      { type: 'android.widget.Button', bounds: SCREEN },
      { type: 'android.widget.Button', text: 'Babe Ruth', bounds: row },
      { type: 'android.widget.TextView', text: 'League admin', bounds: badge },
      {
        type: 'android.widget.Button',
        text: 'Ichiro Suzuki',
        bounds: { ...row, y: 248 }
      }
    )
    expect(buttonAround(tree, 'League admin')).deep.equals({
      button: row,
      text: badge
    })
    // iOS reads the row as one button, with no node for its badge.
    expect(
      buttonAround(
        screen({ type: 'Button', text: 'Babe Ruth, Admin', bounds: row }),
        'League admin'
      )
    ).equals(undefined)
    // A badge no button holds.
    expect(
      buttonAround(
        screen({ text: 'League admin', bounds: badge }),
        'League admin'
      )
    ).equals(undefined)
  })

  it('measures the row of a name, not a smaller button that shares it', () => {
    const button = (height: number): Node => ({
      type: 'Button',
      text: 'Babe Ruth',
      bounds: { x: 0, y: 100, width: 300, height }
    })
    const words: Node = {
      type: 'StaticText',
      text: 'Babe Ruth',
      bounds: { x: 0, y: 0, width: 300, height: 90 }
    }
    expect(
      rowHeight(screen(button(32), button(72), words), 'Babe Ruth')
    ).equals(72)
    expect(rowHeight(screen(words), 'Babe Ruth')).equals(undefined)
    expect(
      rowHeight(screen({ type: 'Button', text: 'Babe Ruth' }), 'Babe Ruth')
    ).equals(undefined)
  })

  it('finds the words of a row, not the button that bears them too', () => {
    const words = { x: 87, y: 2120, width: 819, height: 61 }
    const row: Node = {
      type: 'android.widget.Button',
      accessibilityText: 'Babe Ruth',
      bounds: { x: 45, y: 2078, width: 990, height: 145 },
      children: [
        { type: 'android.widget.TextView', text: 'Babe Ruth', bounds: words }
      ]
    }
    expect(wordsOf(screen(row), 'Babe Ruth')).deep.equals(words)
    // iOS reads the row as one button.
    expect(wordsOf(screen({ ...row, children: [] }), 'Babe Ruth')).equals(
      undefined
    )
  })

  it('names points and percentages as maestro-d takes them', () => {
    expect(middleOf({ x: 10, y: 20, width: 31, height: 11 })).equals('26,26')
    expect(percentOf(200, 800)).equals(25)
  })

  it('taps a button in plain view by its text', () => {
    const tree = screen({
      type: 'Button',
      text: 'Manage',
      bounds: { x: 10, y: 200, width: 80, height: 40 }
    })
    expect(tapStep(tree, 'Manage')).deep.equals({ kind: 'tap-text' })
  })

  it('finds a control by its accessibility label', () => {
    const tree = screen({
      type: 'android.widget.Button',
      accessibilityText: 'Manage',
      bounds: { x: 10, y: 200, width: 80, height: 40 }
    })
    expect(tapStep(tree, 'Manage')).deep.equals({ kind: 'tap-text' })
  })

  it('finds an iOS row by its name, which its label leads with', () => {
    // iOS reads a team row as one button: "Demo Eagles X, Away".
    const row = {
      type: 'Button',
      text: 'Demo Eagles X, Away',
      bounds: { x: 17, y: 252, width: 359, height: 74 }
    }
    expect(named(row, 'Demo Eagles X')).equals(true)
    expect(named(row, 'Demo Eagles')).equals(false)
    expect(named({ text: 'Withdraw Demo Eagles X' }, 'Demo Eagles X')).equals(
      false
    )
    // A row is tapped where it is: its full label is not the name typed.
    expect(tapStep(screen(row), 'Demo Eagles X')).deep.equals({
      kind: 'tap-point',
      point: '197,289'
    })
  })

  it('taps a control a swipe could not move where it is, when it is on screen', () => {
    // The foot of a full-screen modal: below the tab bar's band, but the
    // modal has no tab bar and its list scrolls no further.
    const foot = {
      type: 'Button',
      text: 'Create Placeholder Team, A team that is not on TeamStation yet',
      bounds: { x: 16, y: 650, width: 360, height: 90 }
    }
    const tree = screen(foot)
    expect(tapStep(tree, 'Create Placeholder Team').kind).equals('swipe')
    expect(tapStep(tree, 'Create Placeholder Team', foot.bounds)).deep.equals({
      kind: 'tap-point',
      point: '196,695'
    })
    // One that did move, or that is off the screen, is still swiped.
    expect(
      tapStep(tree, 'Create Placeholder Team', { ...foot.bounds, y: 700 }).kind
    ).equals('swipe')
    const below = { ...foot, bounds: { ...foot.bounds, y: 780 } }
    expect(
      tapStep(screen(below), 'Create Placeholder Team', below.bounds).kind
    ).equals('swipe')
  })

  it('swipes a tab row back to a tab it scrolled past the left edge', () => {
    const tab = {
      type: 'Button',
      text: 'Videos',
      bounds: { x: -46, y: 380, width: 74, height: 40 }
    }
    expect(tapStep(screen(tab), 'Videos')).deep.equals({
      kind: 'swipe',
      start: '35%,50%',
      end: '90%,50%'
    })
  })

  it('hides the keyboard before tapping a button', () => {
    const tree = screen(
      {
        type: 'Button',
        text: 'Save name',
        bounds: { x: 10, y: 200, width: 80, height: 40 }
      },
      { type: 'Keyboard', bounds: { x: 0, y: 500, width: 400, height: 300 } }
    )
    expect(tapStep(tree, 'Save name')).deep.equals({ kind: 'hide-keyboard' })
  })

  it('taps a section tab where it is, not the tab bar’s of the same name', () => {
    const tree = screen(
      {
        type: 'StaticText',
        text: 'Schedule',
        bounds: { x: 100, y: 760, width: 60, height: 30 }
      },
      {
        type: 'StaticText',
        text: 'Schedule',
        bounds: { x: 100, y: 300, width: 60, height: 30 }
      }
    )
    expect(tapStep(tree, 'Schedule')).deep.equals({
      kind: 'tap-point',
      point: '130,315'
    })
  })

  it('swipes a row that runs off the screen sideways', () => {
    const tree = screen({
      text: 'Include Exhibitions',
      bounds: { x: 350, y: 390, width: 120, height: 20 }
    })
    expect(tapStep(tree, 'Include Exhibitions')).deep.equals({
      kind: 'swipe',
      start: '90%,50%',
      end: '35%,50%'
    })
  })

  it('swipes a control under the header down, and one under the tab bar up', () => {
    const under = screen({
      text: 'Manage',
      bounds: { x: 10, y: 50, width: 80, height: 40 }
    })
    expect(tapStep(under, 'Manage')).deep.equals({
      kind: 'swipe',
      start: '50%,30%',
      end: '50%,70%'
    })
    const below = screen({
      text: 'Manage',
      bounds: { x: 10, y: 750, width: 80, height: 40 }
    })
    expect(tapStep(below, 'Manage')).deep.equals({
      kind: 'swipe',
      start: '50%,70%',
      end: '50%,30%'
    })
    // Off the side but under the header: up or down first.
    const corner = screen({
      text: 'Manage',
      bounds: { x: 390, y: 50, width: 80, height: 40 }
    })
    expect(tapStep(corner, 'Manage').kind).equals('swipe')
  })

  it('scrolls for a control that is not on screen, and needs the screen’s size', () => {
    expect(tapStep(screen({ text: 'Other' }), 'Manage')).deep.equals({
      kind: 'scroll'
    })
    expect(() => tapStep({ children: [] }, 'Manage')).throws(
      'Missing native viewport'
    )
    // A cloud iPhone: an unbounded AppiumAUT above the Application.
    const appium: Node = {
      type: 'AppiumAUT',
      children: [
        screen({
          text: 'Manage',
          bounds: { x: 100, y: 300, width: 80, height: 40 }
        })
      ]
    }
    expect(viewportOf(appium)).deep.equals(SCREEN)
    // A hub's Android tree: an unbounded Root whose first bounded child is
    // the system navigation bar, then the screen.
    const navBar = { x: 0, y: 2196, width: 1080, height: 144 }
    const full = { x: 0, y: 0, width: 1080, height: 2340 }
    expect(
      viewportOf({
        type: 'Root',
        children: [{ bounds: navBar }, { bounds: full }]
      })
    ).deep.equals(full)
    expect(tapStep(appium, 'Manage').kind).not.equals('scroll')
  })

  it('takes an iOS screen from its Application, not a taller scroll content', () => {
    // A long form scrolled part way: its content runs far past the screen.
    const content = { x: 0, y: -485, width: 393, height: 1867 }
    const app = { x: 0, y: 0, width: 393, height: 852 }
    const cancel = { x: 146, y: 1085, width: 101, height: 49 }
    const tree: Node = {
      type: 'Application',
      bounds: app,
      children: [
        {
          type: 'Other',
          bounds: content,
          children: [{ type: 'Button', text: 'Cancel', bounds: cancel }]
        }
      ]
    }
    expect(viewportOf(tree)).deep.equals(app)
    // Cancel is below the screen: a swipe brings it up, not a tap.
    expect(tapStep(tree, 'Cancel')).deep.equals({
      kind: 'swipe',
      start: '50%,70%',
      end: '50%,30%'
    })
  })

  it('taps a field clear of the header and keyboard', () => {
    const tree = screen({
      type: 'TextField',
      text: 'Name',
      bounds: { x: 10, y: 200, width: 300, height: 40 }
    })
    expect(fieldOf(tree, 'Name')?.bounds?.y).equals(200)
    expect(fieldStep(tree, 'Name')).deep.equals({
      kind: 'tap',
      byLabel: true,
      point: '130,220'
    })
  })

  it('finds an Android field, which reads as its value, by its caption', () => {
    const tree = screen(
      { type: 'TextView', text: 'TEAM DETAILS' },
      { type: 'EditText', text: 'Other' },
      {
        type: 'TextView',
        text: 'NAME',
        bounds: { x: 10, y: 150, width: 100, height: 20 }
      },
      {
        type: 'EditText',
        text: 'Demo Hawks',
        bounds: { x: 10, y: 180, width: 300, height: 40 }
      },
      { type: 'Button', text: 'Clear Name' }
    )
    expect(fieldOf(tree, 'Name')?.text).equals('Demo Hawks')
    expect(fieldStep(tree, 'Name')).deep.equals({
      kind: 'tap',
      byLabel: false,
      point: '130,200'
    })
    expect(fieldOf(screen({ type: 'TextView', text: 'NAME' }), 'Name')).equals(
      undefined
    )
  })

  it('swipes a field the keyboard covers up, and one under the header down', () => {
    const covered = screen(
      {
        type: 'TextField',
        text: 'Name',
        bounds: { x: 10, y: 520, width: 300, height: 40 }
      },
      { type: 'Keyboard', bounds: { x: 0, y: 500, width: 400, height: 300 } }
    )
    expect(fieldStep(covered, 'Name')).deep.equals({
      kind: 'swipe',
      start: `50%,${percentOf(464, 800)}%`,
      end: `50%,${percentOf(150, 800)}%`
    })
    const under = screen({
      type: 'TextField',
      text: 'Name',
      bounds: { x: 10, y: 40, width: 300, height: 40 }
    })
    expect(fieldStep(under, 'Name')).deep.equals({
      kind: 'swipe',
      start: `50%,${percentOf(150, 800)}%`,
      end: `50%,${percentOf(616, 800)}%`
    })
  })

  it('refuses a field that is not there', () => {
    expect(() => fieldStep(screen(), 'Name')).throws(
      'Input field missing: Name'
    )
    expect(() =>
      fieldStep({ children: [{ type: 'TextField', text: 'Name' }] }, 'Name')
    ).throws('Input field missing: Name')
  })

  it('puts the keyboard away only when it is known to be up', () => {
    expect(keyboardAwayStep(true)).equals('hide')
    expect(keyboardAwayStep(false)).equals('leave')
    // Unknown (a Samsung keyboard the device cannot read): hiding it on
    // Android is a Back, a navigation, so it is left.
    expect(keyboardAwayStep(undefined)).equals('leave')
  })

  it('never sends Back over an Android modal, whose Back closes it', () => {
    // The team selector is a full-screen modal: a Back the keyboard does not
    // take closes it, even when the device says a keyboard is up.
    expect(keyboardAwayStep(true, { android: true, modal: true })).equals(
      'leave'
    )
    expect(keyboardAwayStep(true, { android: true, modal: false })).equals(
      'hide'
    )
    // iOS hides a keyboard without a Back.
    expect(keyboardAwayStep(true, { android: false, modal: true })).equals(
      'hide'
    )
  })

  it('looks for a field up the page first, then down, and names it when it is nowhere', () => {
    const field = screen(
      { text: 'NAME', bounds: { x: 20, y: 300, width: 100, height: 20 } },
      {
        type: 'EditText',
        text: 'Demo Hawks',
        bounds: { x: 20, y: 330, width: 360, height: 48 }
      }
    )
    expect(fieldSearchStep(field, 'Name', 0)).deep.equals({ kind: 'found' })
    expect(fieldSearchStep(field, 'Name', 9)).deep.equals({ kind: 'found' })
    const elsewhere = screen({
      text: 'TEAM MANAGEMENT',
      bounds: { x: 20, y: 300, width: 200, height: 20 }
    })
    // Up: a finger moving down the screen brings what is above into view.
    expect(fieldSearchStep(elsewhere, 'Name', 0)).deep.equals({
      kind: 'swipe',
      start: '50%,30%',
      end: '50%,70%'
    })
    expect(fieldSearchStep(elsewhere, 'Name', FIELD_SEARCH_EACH_WAY - 1))
      .property('start')
      .equals('50%,30%')
    expect(
      fieldSearchStep(elsewhere, 'Name', FIELD_SEARCH_EACH_WAY)
    ).deep.equals({ kind: 'swipe', start: '50%,70%', end: '50%,30%' })
    expect(fieldSearchStep(elsewhere, 'Name', 3 * FIELD_SEARCH_EACH_WAY - 1))
      .property('start')
      .equals('50%,70%')
    expect(() =>
      fieldSearchStep(elsewhere, 'Name', 3 * FIELD_SEARCH_EACH_WAY)
    ).throws(
      `Input field missing: Name, after ${FIELD_SEARCH_EACH_WAY} swipes up and ${2 * FIELD_SEARCH_EACH_WAY} down`
    )
  })

  it('reads the bounds of a named node', () => {
    const tree = screen({
      text: 'Open Demo Foxes',
      bounds: { x: 5, y: 6, width: 7, height: 8 }
    })
    expect(boundsOf(tree, 'Open Demo Foxes')).deep.equals({
      x: 5,
      y: 6,
      width: 7,
      height: 8
    })
    expect(boundsOf(tree, 'Other')).equals(undefined)
  })
})
