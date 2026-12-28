import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, beforeEach } from 'mocha'

import { markCloudPhone } from './cloudPhone'
import { inRun } from './runScope'
import {
  CLOSE_BOX,
  FILL_BOX,
  flatTree,
  PHONE,
  SAVED_ACCOUNT,
  savedPasswordSheetNode,
  tapIn
} from './savedPasswordSheetFakes'
import { type Shortfall, takeShortfalls } from './shortfalls'
import {
  CLOUD_READ_BACK_MS,
  coveredFrom,
  fieldHolds,
  fieldTap,
  type FocusNode,
  keyboardTop,
  keysOf,
  pickField,
  readTextField,
  readTextFields,
  SLOW_KEY_MS,
  SLOW_TYPING_MS,
  textFieldState,
  textFieldValue,
  toolbarFocus,
  typeInto,
  typeIntoField,
  typeKeys,
  valueFromHierarchy
} from './typeInto'

describe('valueFromHierarchy', function () {
  it('reads a JSON field value by its identifier', function () {
    const raw = JSON.stringify({
      nodes: [
        { identifier: 'E-mail address', value: 'alex@example.com' },
        { identifier: 'Password', value: '••••' }
      ]
    })
    expect(valueFromHierarchy(raw, 'E-mail address')).equals('alex@example.com')
    expect(valueFromHierarchy(raw, 'Password')).equals('••••')
    expect(valueFromHierarchy(raw, 'Missing')).equals(undefined)
  })

  it('reads an XML field value and decodes it', function () {
    const raw =
      '<XCUIElementTypeTextField name="E-mail address" value="a&amp;b@example.com"/>'
    expect(valueFromHierarchy(raw, 'E-mail address')).equals('a&b@example.com')
  })

  it('reports nothing for a field the hierarchy does not value', function () {
    expect(
      valueFromHierarchy(
        '<XCUIElementTypeTextField name="Password"/>',
        'Password'
      )
    ).equals(undefined)
    expect(valueFromHierarchy('{', 'Password')).equals(undefined)
  })
})

describe('textFieldValue', function () {
  const raw =
    '<XCUIElementTypeStaticText name="Last Name" value="Last Name"/>' +
    '<XCUIElementTypeTextField name="Last Name" value="Lopez &amp; Co"/>' +
    '<XCUIElementTypeStaticText name="Jersey Number" value="Jersey Number"/>' +
    '<XCUIElementTypeTextField name="Jersey Number"/>' +
    '<XCUIElementTypeTextField name=""/>'

  it("reads a text field's value past the static label that shares its name", async function () {
    expect(textFieldValue(raw, 'Last Name')).equals('Lopez & Co')
    expect(textFieldValue(raw, 'Jersey Number')).equals('')
    expect(textFieldValue(raw, 'Absent')).equals(undefined)
    expect(
      textFieldValue(
        JSON.stringify({ nodes: [{ identifier: 'Last Name', value: 'x' }] }),
        'Last Name'
      )
    ).equals('x')
    expect(
      await readTextField({ hierarchyRaw: async () => raw }, 'Last Name')
    ).equals('Lopez & Co')
    expect(await readTextField({}, 'Last Name')).equals(undefined)
    expect(
      await readTextField({ hierarchyRaw: async () => ' ' }, 'Last Name')
    ).equals(undefined)
  })

  it('reads every named text field, or nothing where none is valued', async function () {
    const held = await readTextFields({ hierarchyRaw: async () => raw })
    expect([...(held ?? [])]).deep.equals([
      ['Last Name', 'Lopez & Co'],
      ['Jersey Number', '']
    ])
    expect(
      await readTextFields({ hierarchyRaw: async () => '<hierarchy/>' })
    ).equals(undefined)
    expect(
      await readTextFields({ hierarchyRaw: async () => '{"nodes":[]}' })
    ).equals(undefined)
    expect(await readTextFields({})).equals(undefined)
  })
})

describe('typeInto', function () {
  it('leaves a whole string in place when the field holds it', async function () {
    const calls: string[] = []
    await typeInto(
      {
        tapOn: async () => {
          calls.push('tap')
        },
        eraseText: async () => {
          calls.push('erase')
        },
        inputText: async () => {
          calls.push('type')
        },
        hierarchyRaw: async () =>
          Buffer.from(
            JSON.stringify({
              nodes: [
                { identifier: 'E-mail address', value: 'alex@example.com' }
              ]
            })
          )
      },
      'E-mail address',
      'alex@example.com'
    )
    expect(calls).deep.equals(['tap', 'erase', 'type'])
  })

  it('accepts a secure field that reports one bullet per character', async function () {
    const typed: string[] = []
    await typeInto(
      {
        tapOn: async () => undefined,
        eraseText: async () => undefined,
        inputText: async (value: { text: string }) => {
          typed.push(value.text)
        },
        hierarchyRaw: async () =>
          '<XCUIElementTypeSecureTextField name="Password" value="••"/>'
      },
      'Password',
      'pw'
    )
    expect(typed).deep.equals(['pw'])
  })

  it('types one character at a time when the first try dropped keys', async function () {
    const typed: string[] = []
    let reads = 0
    await typeInto(
      {
        tapOn: async () => undefined,
        eraseText: async () => undefined,
        inputText: async (value: { text: string }) => {
          typed.push(value.text)
        },
        hierarchyRaw: async () => {
          reads++
          const value = reads === 1 ? 'ax' : 'ab'
          return JSON.stringify({
            nodes: [{ identifier: 'E-mail address', value }]
          })
        }
      },
      'E-mail address',
      'ab'
    )
    expect(typed).deep.equals(['ab', 'a', 'b'])
  })

  it('trusts the first try when the field value cannot be read', async function () {
    const typed: string[] = []
    await typeInto(
      {
        tapOn: async () => undefined,
        inputText: async (value: { text: string }) => {
          typed.push(value.text)
        }
      },
      'E-mail address',
      'alex@example.com'
    )
    expect(typed).deep.equals(['alex@example.com'])
  })
})

describe('typeIntoField', function () {
  const FIELD = { id: 'login-email', name: 'E-mail address' }

  it('taps by id when the tree has it, and types once the field holds focus', async function () {
    const calls: unknown[] = []
    let looks = 0
    await typeIntoField(
      {
        // Focus comes a look after the tap, as on a slow Android phone.
        hierarchy: async () => ({
          children: [{ id: 'login-email', focused: looks++ > 1 }]
        }),
        tapOn: async (selector: unknown) => {
          calls.push(['tap', selector])
        },
        eraseText: async () => {
          calls.push(['erase'])
        },
        inputText: async (value: unknown) => {
          calls.push(['type', value])
        }
      },
      FIELD,
      'alex@example.com',
      { focusMs: 1000, anyFocusMs: 1000 }
    )
    expect(calls).deep.equals([
      ['tap', { id: 'login-email' }],
      ['erase'],
      ['type', { text: 'alex@example.com' }]
    ])
  })

  it('taps the text field whose id is its label where it lies, never the static label that shares it, where no node has the id', async function () {
    // Safari names the web field by its label, and the label drawn above it
    // too, first in the tree. Mason's iOS drivers put the editable match
    // first before an index, so the field is pressed by its bounds.
    const tree = {
      children: [
        {
          id: 'E-mail address',
          type: 'StaticText',
          text: 'E-mail address',
          bounds: { x: 20, y: 100, width: 120, height: 20 }
        },
        {
          id: 'E-mail address',
          type: 'TextField',
          bounds: { x: 20, y: 130, width: 300, height: 44 }
        }
      ]
    }
    const taps: unknown[] = []
    await typeIntoField(
      {
        hierarchy: async () => tree,
        tapOn: async (selector: unknown) => {
          taps.push(selector)
        },
        eraseText: async () => undefined,
        inputText: async () => undefined
      },
      FIELD,
      'alex@example.com',
      { focusMs: 20, anyFocusMs: 10 }
    )
    expect(taps).deep.equals([{ point: '170,152' }])
    const { selector, isField, atNode } = fieldTap(tree.children, FIELD)
    expect(selector).deep.equals({ id: 'E-mail address' })
    expect(atNode).equals(true)
    expect(isField(tree.children[0])).equals(false)
    expect(isField(tree.children[1])).equals(true)
    expect(isField({ id: 'E-mail address' })).equals(false)
  })

  it('taps a label-named field under the keyboard neither at its point nor by the id its label shares, and at its point once scrolled clear', async function () {
    // No swipe, so the form is not dragged clear first; a point tap there
    // would press the keyboard, and the bare id the static label above it,
    // neither of which maestro-d refuses.
    let y = 600
    const taps: unknown[] = []
    const scrolls: unknown[] = []
    await typeIntoField(
      {
        hierarchy: async () => ({
          bounds: { x: 0, y: 0, width: 393, height: 852 },
          children: [
            {
              id: 'E-mail address',
              type: 'StaticText',
              bounds: { x: 20, y: y - 30, width: 120, height: 20 }
            },
            {
              id: 'E-mail address',
              type: 'TextField',
              bounds: { x: 20, y, width: 300, height: 44 }
            },
            {
              type: 'Keyboard',
              bounds: { x: 0, y: 516, width: 393, height: 336 }
            }
          ]
        }),
        tapOn: async (selector: { point?: string }) => {
          taps.push(selector)
          if (selector.point == null)
            throw new Error('Element is not tappable: keyboard is covering it')
        },
        scrollUntilVisible: async (args: unknown) => {
          scrolls.push(args)
          y = 200
        },
        eraseText: async () => undefined,
        inputText: async () => undefined
      },
      FIELD,
      'alex@example.com',
      { focusMs: 20, anyFocusMs: 10 }
    )
    expect(taps).deep.equals([{ point: '170,222' }])
    expect(scrolls).to.have.length(1)
  })

  it('fails a label-named field the keyboard still covers after the scroll, never tapping the id its label shares', async function () {
    // Safari's label-first tree: the label clear of the keyboard, the field
    // under it, and a scroll that leaves it there (a cloud phone cannot
    // drag). A tap by the shared id would press the label, and the keys
    // would go into the field that kept focus.
    const taps: unknown[] = []
    const typed: unknown[] = []
    let failed: unknown
    await typeIntoField(
      {
        hierarchy: async () => ({
          bounds: { x: 0, y: 0, width: 393, height: 852 },
          children: [
            {
              id: 'Jersey Number',
              type: 'StaticText',
              bounds: { x: 20, y: 480, width: 120, height: 20 }
            },
            {
              id: 'Jersey Number',
              type: 'TextField',
              bounds: { x: 20, y: 600, width: 300, height: 44 }
            },
            {
              type: 'Keyboard',
              bounds: { x: 0, y: 516, width: 393, height: 336 }
            }
          ]
        }),
        tapOn: async (selector: unknown) => {
          taps.push(selector)
        },
        scrollUntilVisible: async () => undefined,
        eraseText: async () => undefined,
        inputText: async (value: unknown) => {
          typed.push(value)
        }
      },
      { id: 'playerEntryJerseyNumber', name: 'Jersey Number' },
      '42',
      { focusMs: 20, anyFocusMs: 10 }
    ).catch((error: unknown) => {
      failed = error
    })
    expect(String(failed)).matches(/keyboard is covering it/)
    expect(taps).deep.equals([])
    expect(typed).deep.equals([])
  })

  it('scrolls a label-named field whose centre is off the screen into view before tapping it at its point', async function () {
    let y = 900
    const taps: unknown[] = []
    await typeIntoField(
      {
        hierarchy: async () => ({
          bounds: { x: 0, y: 0, width: 393, height: 852 },
          children: [
            {
              id: 'E-mail address',
              type: 'TextField',
              bounds: { x: 20, y, width: 300, height: 44 }
            }
          ]
        }),
        tapOn: async (selector: unknown) => {
          taps.push(selector)
        },
        scrollUntilVisible: async () => {
          y = 300
        },
        eraseText: async () => undefined,
        inputText: async () => undefined
      },
      FIELD,
      'alex@example.com',
      { focusMs: 20, anyFocusMs: 10 }
    )
    expect(taps).deep.equals([{ point: '170,322' }])
  })

  it('waits for focus on the text field its label names, not on the static label', async function () {
    let looks = 0
    const calls: unknown[] = []
    await typeIntoField(
      {
        // The static label reports focus first; the field takes it a look later.
        hierarchy: async () => {
          looks++
          return {
            children: [
              { id: 'E-mail address', type: 'StaticText', focused: looks < 3 },
              {
                id: 'E-mail address',
                type: 'XCUIElementTypeTextField',
                focused: looks >= 3
              }
            ]
          }
        },
        tapOn: async (selector: unknown) => {
          calls.push(['tap', selector])
        },
        eraseText: async () => {
          calls.push(['erase'])
        },
        inputText: async () => {
          calls.push(['type'])
        }
      },
      FIELD,
      'alex@example.com',
      { focusMs: 1000, anyFocusMs: 1000, stillMs: 0 }
    )
    expect(calls).deep.equals([
      // No node has bounds to press: the id, with no index, which the
      // drivers resolve to the editable match.
      ['tap', { id: 'E-mail address' }],
      ['erase'],
      ['type']
    ])
  })

  it('picks the id over the label, and the label text where no node has either', function () {
    const both = [
      { id: 'E-mail address', type: 'TextField' },
      { id: 'login-email', type: 'TextField' }
    ]
    expect(fieldTap(both, FIELD).selector).deep.equals({ id: 'login-email' })
    expect(fieldTap(both, FIELD).isField(both[1])).equals(true)
    expect(fieldTap(both, FIELD).isField(both[0])).equals(false)
    // A label whose id is the field's name but no text field has it.
    const staticOnly = [
      { id: 'E-mail address', type: 'StaticText', text: 'E-mail address' }
    ]
    const { selector, isField } = fieldTap(staticOnly, FIELD)
    expect(selector).deep.equals({ text: 'E-mail address' })
    expect(isField({ accessibilityText: 'E-mail address' })).equals(true)
    expect(isField({ text: 'E-mail address' })).equals(true)
    expect(isField({ id: 'other' })).equals(false)
    expect(fieldTap([], FIELD).selector).deep.equals({
      text: 'E-mail address'
    })
    // An Android EditText and a web textbox are text fields too.
    for (const type of ['android.widget.EditText', 'textbox'])
      expect(
        fieldTap([{ id: 'E-mail address', type }], FIELD).selector,
        type
      ).deep.equals({ id: 'E-mail address' })
  })

  it('knows a nameless Android field, listed by its placeholder, only where it is the one text field', function () {
    const label = { type: 'TextView', text: 'E-mail address' }
    const field = { type: 'EditText', text: 'you@example.com', focused: true }
    const keyboard = { type: 'FrameLayout', id: 'latin:id/0', focused: true }
    const { selector, isField } = fieldTap([label, field], FIELD)
    expect(selector).deep.equals({ text: 'E-mail address' })
    expect(isField(field)).equals(true)
    expect(isField(keyboard)).equals(false)
    // Two such fields: neither is known to be the one tapped.
    expect(fieldTap([label, field, field], FIELD).isField(field)).equals(false)
    // One that says what it is, and is not this field.
    const other = { ...field, id: 'search' }
    expect(fieldTap([label, other], FIELD).isField(other)).equals(false)
  })

  it('reads the text field back by its label, never the static label drawn above it with the same name', async function () {
    // Safari's raw tree: the label's static text comes first, its value its
    // own text. Read as the field, every try would miss.
    const typed: unknown[] = []
    let held = ''
    await typeIntoField(
      {
        hierarchy: async () => ({
          children: [
            { id: 'First Name', type: 'StaticText', text: 'First Name' },
            { id: 'First Name', type: 'TextField' }
          ]
        }),
        hierarchyRaw: async () =>
          '<XCUIElementTypeStaticText name="First Name" value="First Name"/>' +
          `<XCUIElementTypeTextField name="First Name" value="${held}"/>`,
        tapOn: async () => undefined,
        eraseText: async () => {
          held = ''
        },
        inputText: async ({ text }: { text: string }) => {
          typed.push(text)
          held += text
        }
      },
      { id: 'playerEntryFirstName', name: 'First Name' },
      'Jose',
      { focusMs: 20, anyFocusMs: 10, stillMs: 0 }
    )
    expect(typed).deep.equals(['Jose'])
  })

  it('taps and reads back the showing field where an earlier screen keeps one with the same label, never the other', async function () {
    // Safari keeps the earlier sheet's First Name in the tree, first and
    // above the screen, with a value of its own; the showing field is
    // empty until typed into.
    const typed: unknown[] = []
    const taps: unknown[] = []
    let held = ''
    await typeIntoField(
      {
        hierarchy: async () => ({
          bounds: { x: 0, y: 0, width: 393, height: 852 },
          children: [
            {
              id: 'First Name',
              type: 'TextField',
              bounds: { x: 20, y: -400, width: 300, height: 40 }
            },
            {
              id: 'First Name',
              type: 'TextField',
              bounds: { x: 20, y: 200, width: 300, height: 40 }
            }
          ]
        }),
        hierarchyRaw: async () =>
          '<XCUIElementTypeApplication x="0" y="0" width="393" height="852">' +
          '<XCUIElementTypeTextField name="First Name" value="Old" x="20" y="-400" width="300" height="40"/>' +
          `<XCUIElementTypeTextField name="First Name"${held === '' ? '' : ` value="${held}"`} x="20" y="200" width="300" height="40"/>` +
          '</XCUIElementTypeApplication>',
        tapOn: async (selector: unknown) => {
          taps.push(selector)
        },
        eraseText: async () => {
          held = ''
        },
        inputText: async ({ text }: { text: string }) => {
          typed.push(text)
          held += text
        }
      },
      { id: 'playerEntryFirstName', name: 'First Name' },
      'Jose',
      { focusMs: 20, anyFocusMs: 10, stillMs: 0 }
    )
    expect(taps[0]).deep.equals({ point: '170,220' })
    expect(typed).deep.equals(['Jose'])
  })

  it('types again into a label-named field Safari lists without a value, which is empty, not unreadable', async function () {
    // The first keys go nowhere; the field still lists no value, as Safari
    // lists an empty field, so the typing is tried again.
    const typed: unknown[] = []
    let held = ''
    await typeIntoField(
      {
        hierarchy: async () => ({
          children: [
            { id: 'Last Name', type: 'StaticText', text: 'Last Name' },
            { id: 'Last Name', type: 'TextField' }
          ]
        }),
        hierarchyRaw: async () =>
          '<XCUIElementTypeStaticText name="Last Name" value="Last Name"/>' +
          `<XCUIElementTypeTextField name="Last Name"${held === '' ? '' : ` value="${held}"`}/>`,
        tapOn: async () => undefined,
        eraseText: async () => {
          held = ''
        },
        inputText: async ({ text }: { text: string }) => {
          typed.push(text)
          if (typed.length > 1) held += text
        }
      },
      { id: 'playerEntryLastName', name: 'Last Name' },
      'Diaz',
      { focusMs: 20, anyFocusMs: 10, stillMs: 0 }
    )
    // The second try types a key at a time.
    expect(typed[0]).equals('Diaz')
    expect(typed.slice(1).join('')).equals('Diaz')
  })

  it('drags the text field itself clear of the keyboard, not the static label above it that is already clear', async function () {
    // A portrait phone in Safari: the label sits above the keyboard, the
    // field it names under it.
    const calls: unknown[] = []
    let shift = 0
    const at = (
      y: number,
      height: number
    ): { x: number; y: number; width: number; height: number } => ({
      x: 20,
      y: y - shift,
      width: 300,
      height
    })
    await typeIntoField(
      {
        platformInfo: async () => ({ platform: 'ios' }),
        hierarchy: async () => ({
          bounds: { x: 0, y: 0, width: 393, height: 852 },
          children: [
            {
              id: 'First Name',
              type: 'StaticText',
              text: 'First Name',
              bounds: at(470, 20)
            },
            { id: 'First Name', type: 'TextField', bounds: at(500, 44) },
            {
              type: 'Keyboard',
              bounds: { x: 0, y: 516, width: 393, height: 336 }
            }
          ]
        }),
        swipe: async (args: { startY: number; endY: number }) => {
          calls.push(['swipe'])
          shift += args.startY - args.endY
        },
        tapOn: async (selector: unknown) => {
          calls.push(['tap', selector])
        },
        eraseText: async () => undefined,
        inputText: async () => undefined
      },
      { id: 'playerEntryFirstName', name: 'First Name' },
      'Jose',
      { focusMs: 20, anyFocusMs: 10, stillMs: 0 }
    )
    expect(calls[0]).deep.equals(['swipe'])
    const tap = calls.find(call => (call as unknown[])[0] === 'tap') as [
      string,
      { point: string }
    ]
    // Pressed where the field rests after the drag, above the keyboard.
    expect(tap[1].point).equals(`170,${Math.round(500 - shift + 22)}`)
    expect(500 - shift + 44).lessThan(516 - 8)
  })

  it('taps by label where the build has no id, and reads the value back by label', async function () {
    const typed: unknown[] = []
    const taps: unknown[] = []
    // The whole string drops a key; one at a time, every key lands.
    let held = ''
    await typeIntoField(
      {
        hierarchy: async () => ({ children: [{ text: 'E-mail address' }] }),
        hierarchyRaw: async () =>
          `<XCUIElementTypeTextField name="E-mail address" value="${held}"/>`,
        tapOn: async (selector: unknown) => {
          taps.push(selector)
        },
        eraseText: async () => {
          held = ''
        },
        inputText: async (value: { text: string }) => {
          typed.push(value.text)
          held += value.text.length > 1 ? value.text.slice(0, -1) : value.text
        }
      },
      FIELD,
      'abc',
      { focusMs: 20, anyFocusMs: 10 }
    )
    expect(taps[0]).deep.equals({ text: 'E-mail address' })
    // Short on the read-back: the first key alone and the rest whole, still
    // short, so typed again a character at a time.
    expect(typed).deep.equals(['abc', 'a', 'bc', 'a', 'b', 'c'])
  })

  it('types the first key alone and the rest whole when the empty field dropped the keys after its first', async function () {
    const typed: string[] = []
    let held = ''
    await typeIntoField(
      {
        hierarchy: async () => ({ children: [{ text: 'E-mail address' }] }),
        hierarchyRaw: async () =>
          `<XCUIElementTypeTextField name="E-mail address" value="${held}"/>`,
        tapOn: async () => undefined,
        eraseText: async () => {
          held = ''
        },
        // The field redraws on its first key and loses the next three.
        inputText: async (value: { text: string }) => {
          typed.push(value.text)
          held +=
            held === '' && value.text.length > 1
              ? value.text.slice(0, 1) + value.text.slice(4)
              : value.text
        }
      },
      FIELD,
      'probe.typing@example.com',
      { focusMs: 20, anyFocusMs: 10 }
    )
    expect(held).equals('probe.typing@example.com')
    expect(typed).deep.equals([
      'probe.typing@example.com',
      'p',
      'robe.typing@example.com'
    ])
  })

  it('types once the field and the keyboard hold still, so no key is lost to the keyboard lifting the view', async function () {
    const typed: string[] = []
    let held = ''
    let looks: number | undefined
    // iOS 27: for three looks after the tap the keyboard is still rising and
    // the field moving up with it; keys typed then keep the first and lose
    // the next three ("e2e+team" read back "eteam").
    const rising = (): boolean => looks != null && looks < 3
    await typeIntoField(
      {
        hierarchy: async () => {
          const up = Math.min(3, looks ?? 0) * 30
          if (looks != null) looks++
          return {
            children: [
              {
                text: 'E-mail address',
                bounds: { x: 10, y: 400 - up, width: 300, height: 40 }
              },
              ...(looks == null
                ? []
                : [
                    {
                      type: 'Keyboard',
                      bounds: { x: 0, y: 800 - up * 3, width: 390, height: 300 }
                    }
                  ])
            ]
          }
        },
        hierarchyRaw: async () =>
          `<XCUIElementTypeTextField name="E-mail address" value="${held}"/>`,
        tapOn: async () => {
          looks ??= 0
        },
        eraseText: async () => {
          held = ''
        },
        inputText: async (value: { text: string }) => {
          typed.push(value.text)
          held += rising()
            ? value.text.slice(0, 1) + value.text.slice(4)
            : value.text
        }
      },
      FIELD,
      'e2e+team@example.com',
      { focusMs: 20, anyFocusMs: 10 }
    )
    expect(held).equals('e2e+team@example.com')
    expect(typed).deep.equals(['e2e+team@example.com'])
  })

  it('taps once more when another field keeps focus, then fails without typing', async function () {
    const calls: unknown[] = []
    let taps = 0
    const device = {
      hierarchy: async () => ({
        children: [
          { id: 'login-email', focused: taps < 2 },
          { id: 'login-password', focused: taps >= 2 }
        ]
      }),
      tapOn: async () => {
        taps++
      },
      eraseText: async () => undefined,
      inputText: async (value: unknown) => {
        calls.push(value)
      }
    }
    // The second tap takes.
    await typeIntoField(
      device,
      { id: 'login-password', name: 'Password' },
      'pw',
      { focusMs: 20, anyFocusMs: 10 }
    )
    expect(taps).equals(2)
    expect(calls).deep.equals([{ text: 'pw' }])
    // Neither tap takes.
    const stuck = { ...device, tapOn: async () => undefined }
    taps = 0
    let failure: Error | undefined
    try {
      await typeIntoField(
        stuck,
        { id: 'login-password', name: 'Password' },
        'pw',
        { focusMs: 20, anyFocusMs: 10 }
      )
    } catch (error) {
      failure = error as Error
    }
    expect(failure?.message).matches(/^Password never took focus/)
    expect(calls).has.length(1)
  })
})

describe('typeIntoField on a field that never takes text', function () {
  const PASSWORD = { id: 'login-password', name: 'Password' }
  const SECRET = 'pw-123456789'

  /**
   * An iOS secure field, each key a slow round trip, that takes `takes` of
   * what is typed: `none`, nothing at all; `first`, a key typed alone into
   * it while it is empty, and nothing more; `keys`, every key typed alone,
   * never a whole string.
   */
  function deaf(
    keyMs: number,
    takes: 'none' | 'first' | 'keys' = 'none'
  ): {
    device: Record<string, any>
    keys: string[]
  } {
    const keys: string[] = []
    let held = 0
    return {
      keys,
      device: {
        hierarchy: async () => ({ children: [{ id: 'login-password' }] }),
        hierarchyRaw: async () =>
          `<XCUIElementTypeSecureTextField name="login-password" value="${'•'.repeat(held)}"/>`,
        tapOn: async () => undefined,
        eraseText: async () => {
          held = 0
        },
        inputText: async (value: { text: string }) => {
          keys.push(value.text)
          await new Promise(resolve => setTimeout(resolve, keyMs))
          if (value.text.length !== 1) return
          if (takes === 'keys' || (takes === 'first' && held === 0)) held++
        }
      }
    }
  }

  async function failureOf(work: Promise<void>): Promise<Error | undefined> {
    try {
      await work
    } catch (error) {
      return error as Error
    }
    return undefined
  }

  it('fails fast, naming the first key, when the first key typed alone never lands', async function () {
    const { device, keys } = deaf(40)
    const started = Date.now()
    const failure = await failureOf(
      typeIntoField(device, PASSWORD, SECRET, {
        focusMs: 20,
        anyFocusMs: 10,
        readBackMs: 50,
        slowTypingMs: 30000
      })
    )
    expect(failure?.message).equals(
      'Password never took the text typed into it: typing it one key at a time, the first key never landed (it reads back 0 characters)'
    )
    expect(failure?.message).not.contains(SECRET)
    // The whole string, the first key alone, then the first key of the
    // one-key typing, and no more.
    expect(keys).deep.equals([SECRET, 'p', 'p'])
    expect(Date.now() - started).lessThan(2000)
  })

  it('gives up on typing one key at a time once its budget is spent, SLOW_TYPING_MS its floor', async function () {
    const { device, keys } = deaf(100, 'keys')
    const started = Date.now()
    const failure = await failureOf(
      typeIntoField(device, PASSWORD, SECRET, {
        focusMs: 20,
        anyFocusMs: 10,
        readBackMs: 50,
        keyMs: 10,
        slowTypingMs: 300
      })
    )
    expect(failure?.message).matches(
      /^Password never took the text typed into it: typing it one key at a time ran past 0[.]3 s, [0-9]+ of 12 keys in$/
    )
    expect(failure?.message).not.contains(SECRET)
    // The whole string and the first key alone, then fewer than all its
    // keys one at a time.
    expect(keys[0]).equals(SECRET)
    expect(keys.length - 2).lessThan(SECRET.length)
    expect(Date.now() - started).lessThan(2000)
  })

  it('gives up on a key the driver never answers, within the budget', async function () {
    const { device } = deaf(0)
    let keys = 0
    device.inputText = async () => {
      // The whole string returns; the first single key never does.
      if (keys++ > 0) await new Promise(() => undefined)
    }
    const started = Date.now()
    const failure = await failureOf(
      typeIntoField(device, PASSWORD, SECRET, {
        focusMs: 20,
        anyFocusMs: 10,
        readBackMs: 50,
        keyMs: 10,
        slowTypingMs: 200
      })
    )
    expect(failure?.message).matches(/ran past 0[.]2 s, 0 of 12 keys in$/)
    expect(Date.now() - started).lessThan(2000)
  })

  it("reads Safari's empty password field, listed without a value and with no keyboard on a real phone, as empty, so a password that went nowhere is typed again", async function () {
    // Safari's form, as an iPhone 15 on iOS 27.2.1 lists it: no ids,
    // the label above as static text, and an empty secure field valueless.
    // The whole string went nowhere and took the keyboard down with it.
    let held = 0
    let keyboard = false
    const keys: string[] = []
    const device: Record<string, any> = {
      platformInfo: async () => ({ platform: 'ios', isSimulator: false }),
      keyboardVisible: async () => ({ visible: keyboard }),
      hierarchy: async () => ({ children: [{ id: 'Password' }] }),
      hierarchyRaw: async () =>
        '<XCUIElementTypeStaticText name="PASSWORD" value="PASSWORD"/>' +
        (held === 0
          ? '<XCUIElementTypeSecureTextField name="Password"/>'
          : `<XCUIElementTypeSecureTextField name="Password" value="${'•'.repeat(held)}"/>`),
      tapOn: async () => {
        keyboard = true
      },
      eraseText: async () => {
        held = 0
      },
      inputText: async (value: { text: string }) => {
        keys.push(value.text)
        // The whole string goes nowhere; a key alone lands.
        if (value.text.length === 1) held++
        else keyboard = false
      }
    }
    const failure = await failureOf(
      typeIntoField(device, PASSWORD, SECRET, {
        focusMs: 20,
        anyFocusMs: 10,
        readBackMs: 50,
        keyMs: 300,
        slowTypingMs: 200
      })
    )
    expect(failure?.message).equals(undefined)
    expect(held).equals(SECRET.length)
    expect(keys[0]).equals(SECRET)
  })

  it('goes on past a first key that lands beside text the erase left, and fails on the count', async function () {
    // Safari's secure field keeps two characters through every erase.
    let held = 2
    const keys: string[] = []
    const device: Record<string, any> = {
      hierarchy: async () => ({ children: [{ id: 'login-password' }] }),
      hierarchyRaw: async () =>
        `<XCUIElementTypeSecureTextField name="login-password" value="${'•'.repeat(held)}"/>`,
      tapOn: async () => undefined,
      eraseText: async () => undefined,
      inputText: async (value: { text: string }) => {
        keys.push(value.text)
        if (value.text.length === 1) held++
      }
    }
    const failure = await failureOf(
      typeIntoField(device, PASSWORD, SECRET, {
        focusMs: 20,
        anyFocusMs: 10,
        readBackMs: 50,
        keyMs: 300,
        slowTypingMs: 200
      })
    )
    // Every key went in one at a time; the leftovers make it read long.
    expect(keys.slice(2)).deep.equals(SECRET.split(''))
    expect(failure?.message).equals(
      `Password never took the text typed into it: after typing it one key at a time it reads back ${SECRET.length + 3} characters, not the ${SECRET.length} typed`
    )
  })

  it('lets a first-key retry given up on for time do nothing more on the device once it answers', async function () {
    const { device, keys } = deaf(0, 'keys')
    const type = device.inputText
    let release: () => void = () => undefined
    const released = new Promise<void>(resolve => {
      release = resolve
    })
    device.inputText = async (value: { text: string }) => {
      await type(value)
      // Three keys into the one-key typing, the retry's tap answers.
      if (keys.length === 4) release()
    }
    let taps = 0
    device.tapOn = async () => {
      // The whole string's tap, then the retry's, which answers late.
      if (++taps === 2) await released
    }
    const failure = await failureOf(
      typeIntoField(device, PASSWORD, SECRET, {
        focusMs: 20,
        anyFocusMs: 10,
        readBackMs: 50,
        keyMs: 300,
        slowTypingMs: 200
      })
    )
    expect(failure?.message).equals(undefined)
    // The whole string, then each key; the retry erased and typed nothing.
    expect(keys).deep.equals([SECRET, ...SECRET.split('')])
  })

  it('fails, naming the field and not the text, when it still reads short after the slow typing', async function () {
    const { device, keys } = deaf(0, 'first')
    const failure = await failureOf(
      typeIntoField(device, PASSWORD, SECRET, {
        focusMs: 20,
        anyFocusMs: 10,
        readBackMs: 50,
        slowTypingMs: 10000
      })
    )
    // The whole string, the first key alone (shown, but the rest whole is
    // not), then every key.
    expect(keys).length(2 + 1 + SECRET.length)
    expect(failure?.message).equals(
      'Password never took the text typed into it: after typing it one key at a time it reads back 1 characters, not the 12 typed'
    )
  })
})

describe('typeIntoField typing one key at a time', function () {
  const PASSWORD = { id: 'login-password', name: 'Password' }
  /** A 24-key password, as the fixtures' are. */
  const SECRET = 'pw-0123456789-abcdefghij'

  /**
   * An iOS secure field that keeps the first key of a whole string typed
   * into it and drops the rest, so a miss goes on to one key at a time,
   * and takes every key typed alone. Each typing takes `keyMs`; a key
   * typed while the field does not hold focus goes nowhere.
   */
  function dropsWholeStrings(keyMs: number): {
    device: Record<string, any>
    keys: string[]
    held: () => number
    focus: (focused: boolean) => void
  } {
    const keys: string[] = []
    let held = 0
    let focused = true
    return {
      keys,
      held: () => held,
      focus: next => {
        focused = next
      },
      device: {
        // iOS: the tree reports no focus to wait for.
        hierarchy: async () => ({ children: [{ id: 'login-password' }] }),
        hierarchyRaw: async () =>
          `<XCUIElementTypeSecureTextField name="login-password" value="${'•'.repeat(held)}"/>`,
        tapOn: async () => {
          focused = true
        },
        eraseText: async () => {
          if (focused) held = 0
        },
        inputText: async (value: { text: string }) => {
          keys.push(value.text)
          await new Promise(resolve => setTimeout(resolve, keyMs))
          if (focused) held++
        }
      }
    }
  }

  describe('on a mocked clock', function () {
    beforeEach(() => {
      mock.timers.enable({ apis: ['Date', 'setTimeout'] })
    })
    afterEach(() => {
      mock.timers.reset()
    })

    /** Runs `work` on the mocked clock to its end; how it failed, and how long it took there. */
    async function onMockedClock(
      work: Promise<void>
    ): Promise<{ failure?: Error; ms: number }> {
      const started = Date.now()
      let done = false
      let failure: Error | undefined
      work.then(
        () => {
          done = true
        },
        (error: unknown) => {
          failure = error as Error
          done = true
        }
      )
      for (;;) {
        await new Promise(resolve => setImmediate(resolve))
        if (done) break
        if (Date.now() - started > 600_000) throw new Error('never settled')
        mock.timers.tick(50)
      }
      return { failure, ms: Date.now() - started }
    }

    it('taps the field again before typing one key at a time, so keys go in after a scrolled form lost its focus', async function () {
      const { device, keys, held, focus } = dropsWholeStrings(0)
      // An iPhone 15 on iOS 26.5.2: the tap before the one-key typing
      // comes as Safari scrolls the sign-in form up under the keyboard
      // ("Sign in" at y -30), lands where the field was, and focus leaves it.
      let taps = 0
      device.tapOn = async () => {
        taps++
        focus(taps !== 3)
      }
      const { failure } = await onMockedClock(
        typeIntoField(device, PASSWORD, SECRET)
      )
      expect(failure?.message).equals(undefined)
      expect(held()).equals(SECRET.length)
      expect(taps).equals(4)
      // The whole string, the first key alone and the rest whole, then each key.
      expect(keys.slice(3)).deep.equals(SECRET.split(''))
    })

    it("finishes a slow phone's 24-key password, a key every 1.5 s, past SLOW_TYPING_MS", async function () {
      // An iPhone 15 on iOS 26.5: WebDriverAgent takes about 1.5 s a key.
      const { device, keys, held } = dropsWholeStrings(1500)
      const { failure, ms } = await onMockedClock(
        typeIntoField(device, PASSWORD, SECRET)
      )
      expect(failure?.message).equals(undefined)
      expect(held()).equals(SECRET.length)
      expect(keys.slice(3)).deep.equals(SECRET.split(''))
      expect(ms).greaterThan(SLOW_TYPING_MS)
    })

    it('still gives up within a budget scaled to the keys when the driver never answers a key', async function () {
      const { device } = dropsWholeStrings(0)
      device.inputText = async (value: { text: string }) => {
        // The whole string returns, showing nothing; a key alone never does.
        if (value.text.length === 1) await new Promise(() => undefined)
      }
      const { failure, ms } = await onMockedClock(
        typeIntoField(device, PASSWORD, SECRET)
      )
      // Each key's allowance and one more, and the first key's read-back.
      const budget = (SECRET.length + 1) * SLOW_KEY_MS + CLOUD_READ_BACK_MS
      expect(failure?.message).equals(
        `Password never took the text typed into it: typing it one key at a time ran past ${budget / 1000} s, 0 of 24 keys in`
      )
      // The first key, then the rest, has SLOW_TYPING_MS of its own.
      expect(ms).lessThan(SLOW_TYPING_MS + budget + 5000)
    })
  })
})

describe('typeIntoField when no keyboard comes up', function () {
  const PASSWORD = { id: 'login-password', name: 'Password' }
  const NO_KEYBOARD =
    'inputText: "g": inputText: no keyboard appeared and no element took keyboard focus within 1s'

  /** A phone whose first `refusals` typings find no keyboard up after the tap. */
  function keyboardless(refusals: number): {
    device: Record<string, any>
    calls: unknown[]
  } {
    const calls: unknown[] = []
    let left = refusals
    const device: Record<string, any> = {
      tapOn: async (selector: unknown) => {
        calls.push(['tap', selector])
      },
      eraseText: async () => {
        calls.push(['erase'])
      },
      inputText: async (value: { text: string }) => {
        calls.push(['type', value.text])
        if (left > 0) {
          left--
          throw new Error(NO_KEYBOARD)
        }
      }
    }
    return { device, calls }
  }
  const TIMING = { focusMs: 20, anyFocusMs: 10 }

  it('taps the field again, erases it and types it all once more', async function () {
    const { device, calls } = keyboardless(1)
    await typeIntoField(device, PASSWORD, 'pw', TIMING)
    expect(calls).deep.equals([
      ['tap', { text: 'Password' }],
      ['erase'],
      ['type', 'pw'],
      ['tap', { text: 'Password' }],
      ['erase'],
      ['type', 'pw']
    ])
  })

  it('fails as before when the keyboard stays away a second time', async function () {
    const { device, calls } = keyboardless(2)
    let failure = ''
    try {
      await typeIntoField(device, PASSWORD, 'pw', TIMING)
    } catch (error) {
      failure = (error as Error).message
    }
    expect(failure).equals(NO_KEYBOARD)
    expect(calls.filter(call => (call as unknown[])[0] === 'tap')).has.length(2)
  })

  it('passes any other typing failure straight through, untried again', async function () {
    const calls: unknown[] = []
    let failure = ''
    try {
      await typeIntoField(
        {
          tapOn: async () => {
            calls.push('tap')
          },
          inputText: async () => {
            throw new Error('LEASE_EXPIRED')
          }
        },
        PASSWORD,
        'pw',
        TIMING
      )
    } catch (error) {
      failure = (error as Error).message
    }
    expect(failure).equals('LEASE_EXPIRED')
    expect(calls).deep.equals(['tap'])
  })
})

describe('typeIntoField under the keyboard', function () {
  const PASSWORD = { id: 'login-password', name: 'Password' }
  const COVERED =
    'tapOn id=login-password: Element found but keyboard is covering it'
  const TIMING = { focusMs: 20, anyFocusMs: 10 }

  /**
   * A phone whose keyboard covers the password field: a tap on it is
   * refused while `covered` says so, and `clears` names the step that
   * takes the keyboard off it.
   */
  function coveredPhone(
    platform: string,
    clears: 'hide' | 'scroll' | 'never'
  ): { device: Record<string, any>; calls: unknown[] } {
    const calls: unknown[] = []
    let covered = true
    const device: Record<string, any> = {
      platformInfo: async () => ({ platform }),
      tapOn: async (selector: unknown) => {
        calls.push(['tap', selector])
        if (covered) throw new Error(COVERED)
      },
      hideKeyboard: async () => {
        calls.push(['hide'])
        if (clears === 'hide') covered = false
      },
      scrollUntilVisible: async (args: unknown) => {
        calls.push(['scroll', args])
        if (clears === 'scroll') covered = false
      },
      eraseText: async () => undefined,
      inputText: async (value: unknown) => {
        calls.push(['type', value])
      }
    }
    return { device, calls }
  }

  it('hides the keyboard on Android and taps the field again', async function () {
    const { device, calls } = coveredPhone('android', 'hide')
    await typeIntoField(device, PASSWORD, 'pw', TIMING)
    expect(calls).deep.equals([
      ['tap', { text: 'Password' }],
      ['hide'],
      ['tap', { text: 'Password' }],
      ['type', { text: 'pw' }]
    ])
  })

  it('taps by id after hiding, where the tree has the id', async function () {
    const { device, calls } = coveredPhone('android', 'hide')
    device.hierarchy = async () => ({
      children: [{ id: 'login-password', focused: true }]
    })
    await typeIntoField(device, PASSWORD, 'pw', TIMING)
    expect(calls.slice(0, 3)).deep.equals([
      ['tap', { id: 'login-password' }],
      ['hide'],
      ['tap', { id: 'login-password' }]
    ])
  })

  it('scrolls the field into view when hiding the keyboard leaves it covered', async function () {
    const { device, calls } = coveredPhone('android', 'scroll')
    device.hierarchy = async () => ({
      children: [{ id: 'login-password', focused: true }]
    })
    await typeIntoField(device, PASSWORD, 'pw', TIMING)
    expect(calls).deep.equals([
      ['tap', { id: 'login-password' }],
      ['hide'],
      ['tap', { id: 'login-password' }],
      [
        'scroll',
        {
          element: { id: 'login-password' },
          direction: 'DOWN',
          timeout: 10000
        }
      ],
      ['tap', { id: 'login-password' }],
      ['type', { text: 'pw' }]
    ])
  })

  it('fails with the first refusal when nothing uncovers the field, typing nothing', async function () {
    const { device, calls } = coveredPhone('android', 'never')
    let failure: Error | undefined
    try {
      await typeIntoField(device, PASSWORD, 'pw', TIMING)
    } catch (error) {
      failure = error as Error
    }
    expect(failure?.message).equals(COVERED)
    expect(calls.filter(call => (call as unknown[])[0] === 'tap')).has.length(3)
    expect(calls.filter(call => (call as unknown[])[0] === 'type')).deep.equals(
      []
    )
  })

  it('never hides the keyboard on iOS, where Return would send the form, and scrolls instead', async function () {
    const { device, calls } = coveredPhone('ios', 'scroll')
    await typeIntoField(device, PASSWORD, 'pw', TIMING)
    expect(calls).not.deep.includes(['hide'])
    expect(calls[calls.length - 1]).deep.equals(['type', { text: 'pw' }])
  })

  it('passes any other tap failure straight through', async function () {
    const { device, calls } = coveredPhone('android', 'hide')
    device.tapOn = async () => {
      throw new Error('Element not found: id login-password')
    }
    let failure: Error | undefined
    try {
      await typeIntoField(device, PASSWORD, 'pw', TIMING)
    } catch (error) {
      failure = error as Error
    }
    expect(failure?.message).equals('Element not found: id login-password')
    expect(calls).deep.equals([])
  })
})

describe('typeIntoField with the keyboard over the field, a tap not refused', function () {
  const PASSWORD = { id: 'login-password', name: 'Password' }
  const TIMING = { focusMs: 20, anyFocusMs: 10 }
  const APP = { x: 0, y: 0, width: 1210, height: 834 }

  /**
   * An iPad in landscape as XCUITest lists it (the keyboard in the portrait
   * axes, 370 wide and 1210 tall): the password field sits at `fieldY` until
   * a swipe moves it up by the swipe's length.
   */
  function iPad(
    fieldY: number,
    keyboard = true,
    extra: Array<Record<string, unknown>> = []
  ): {
    device: Record<string, any>
    calls: unknown[]
  } {
    const calls: unknown[] = []
    let y = fieldY
    const device: Record<string, any> = {
      platformInfo: async () => ({ platform: 'ios' }),
      hierarchy: async () => ({
        bounds: APP,
        children: [
          {
            id: 'login-email',
            type: 'TextField',
            bounds: { x: 424, y: 374, width: 362, height: 45 }
          },
          {
            id: 'login-password',
            type: 'SecureTextField',
            bounds: { x: 423, y, width: 364, height: 47 }
          },
          ...(keyboard
            ? [
                {
                  type: 'Keyboard',
                  bounds: { x: 3, y: 0, width: 370, height: 1210 }
                }
              ]
            : []),
          ...extra
        ]
      }),
      swipe: async (args: { startY: number; endY: number }) => {
        calls.push(['swipe', args])
        y -= args.startY - args.endY
      },
      tapOn: async (selector: unknown) => {
        calls.push(['tap', selector])
      },
      eraseText: async () => undefined,
      inputText: async (value: unknown) => {
        calls.push(['type', value])
      }
    }
    return { device, calls }
  }

  it('reads a keyboard listed in the portrait axes as standing on the bottom of a landscape app', function () {
    expect(
      keyboardTop(APP, [
        { type: 'Keyboard', bounds: { x: 3, y: 0, width: 370, height: 1210 } }
      ])
    ).equals(464)
    expect(
      keyboardTop({ x: 0, y: 0, width: 393, height: 852 }, [
        { type: 'Keyboard', bounds: { x: 0, y: 516, width: 393, height: 336 } }
      ])
    ).equals(516)
    expect(keyboardTop(APP, [{ type: 'Other', bounds: APP }])).equals(undefined)
  })

  it('reads no keyboard where its node is parked past the screen, as listed or in the portrait axes', function () {
    for (const parked of [
      { x: 834, y: 0, width: 370, height: 1210 },
      { x: 3, y: 1210, width: 370, height: 1210 }
    ])
      expect(keyboardTop(APP, [{ type: 'Keyboard', bounds: parked }])).equals(
        undefined
      )
    expect(
      keyboardTop({ x: 0, y: 0, width: 393, height: 852 }, [
        { type: 'Keyboard', bounds: { x: 0, y: 869, width: 393, height: 336 } },
        { type: 'Keyboard', bounds: { x: 0, y: 516, width: 393, height: 336 } }
      ])
    ).equals(516)
  })

  it("counts a bar standing on the keyboard as covered: the iPad's shortcut bar, turned or not, and Safari's form toolbar", function () {
    const keyboard = {
      type: 'Keyboard',
      bounds: { x: 3, y: 0, width: 370, height: 1210 }
    }
    expect(
      coveredFrom(APP, [
        { bounds: APP },
        keyboard,
        { type: 'Other', bounds: { x: 373, y: 0, width: 58, height: 1210 } }
      ])
    ).equals(406)
    expect(
      coveredFrom(APP, [
        { bounds: APP },
        keyboard,
        { type: 'Other', bounds: { x: 0, y: 406, width: 1210, height: 58 } }
      ])
    ).equals(406)
    const phone = { x: 0, y: 0, width: 393, height: 852 }
    expect(
      coveredFrom(phone, [
        { bounds: phone },
        { type: 'Keyboard', bounds: { x: 0, y: 516, width: 393, height: 336 } },
        { id: 'Previous', bounds: { x: 8, y: 478, width: 30, height: 30 } },
        { id: 'Next', bounds: { x: 48, y: 478, width: 30, height: 30 } },
        { id: 'Done', bounds: { x: 340, y: 478, width: 45, height: 30 } }
      ])
    ).equals(478)
    // A narrow node or one well above the keyboard is no bar.
    expect(
      coveredFrom(APP, [
        { bounds: APP },
        keyboard,
        { type: 'Button', bounds: { x: 0, y: 420, width: 200, height: 44 } },
        { type: 'Other', bounds: { x: 0, y: 100, width: 1210, height: 58 } }
      ])
    ).equals(464)
    expect(coveredFrom(APP, [{ bounds: APP }])).equals(undefined)
  })

  it('drags a field clear of the keyboard but under its shortcut bar, then taps it', async function () {
    const { device, calls } = iPad(400, true, [
      { type: 'Other', bounds: { x: 373, y: 0, width: 58, height: 1210 } }
    ])
    await typeIntoField(device, PASSWORD, 'pw', TIMING)
    expect((calls[0] as unknown[])[0]).equals('swipe')
    expect(calls.slice(-2)).deep.equals([
      ['tap', { id: 'login-password' }],
      ['type', { text: 'pw' }]
    ])
  })

  it('taps at once where the only keyboard node is parked, or on a cloud phone', async function () {
    const parked = iPad(466, false, [
      { type: 'Keyboard', bounds: { x: 834, y: 0, width: 370, height: 1210 } }
    ])
    await typeIntoField(parked.device, PASSWORD, 'pw', TIMING)
    expect(parked.calls).deep.equals([
      ['tap', { id: 'login-password' }],
      ['type', { text: 'pw' }]
    ])
    const cloud = iPad(466)
    markCloudPhone(cloud.device)
    await typeIntoField(cloud.device, PASSWORD, 'pw', {
      ...TIMING,
      readBackMs: 0
    })
    expect(cloud.calls.some(call => (call as unknown[])[0] === 'swipe')).equals(
      false
    )
  })

  it('drags the form up until the password field is above the keyboard, then taps it (L110, iPad landscape)', async function () {
    const { device, calls } = iPad(466)
    await typeIntoField(device, PASSWORD, 'pw', TIMING)
    expect(calls[0]).deep.equals([
      'swipe',
      { startX: 605, startY: 186, endX: 605, endY: 43, duration: 1000 }
    ])
    expect(calls.slice(1)).deep.equals([
      ['tap', { id: 'login-password' }],
      ['type', { text: 'pw' }]
    ])
  })

  it('taps at once a field already clear of the keyboard, or with no keyboard up', async function () {
    for (const [y, keyboard] of [
      [300, true],
      [466, false]
    ] as const) {
      const { device, calls } = iPad(y, keyboard)
      await typeIntoField(device, PASSWORD, 'pw', TIMING)
      expect(calls).deep.equals([
        ['tap', { id: 'login-password' }],
        ['type', { text: 'pw' }]
      ])
    }
  })

  it('stops after three drags that leave the field covered, and taps it', async function () {
    const { device, calls } = iPad(466)
    device.swipe = async (args: unknown) => {
      calls.push(['swipe', args])
    }
    await typeIntoField(device, PASSWORD, 'pw', TIMING)
    expect(calls.filter(call => (call as unknown[])[0] === 'swipe')).has.length(
      3
    )
    expect(calls.slice(3)).deep.equals([
      ['tap', { id: 'login-password' }],
      ['type', { text: 'pw' }]
    ])
  })
})

/**
 * Safari's form toolbar as an iPhone lists it, its top edge at `top`: the
 * container around it, the toolbar, and its buttons 5 points further down,
 * but those `without` names, those `disabled` names listed so.
 */
function formToolbar(
  top: number,
  without: string[] = [],
  disabled: string[] = []
): FocusNode {
  return {
    bounds: { x: 0, y: top - 10, width: 390, height: 68 },
    children: [
      {
        type: 'Toolbar',
        bounds: { x: 0, y: top, width: 390, height: 48 },
        children: [
          { id: 'Previous', x: 16 },
          { id: 'Next', x: 60 },
          { id: 'Done', x: 320 }
        ]
          .filter(({ id }) => !without.includes(id))
          .map(({ id, x }) => ({
            id,
            type: 'Button',
            ...(disabled.includes(id) ? { enabled: false } : {}),
            bounds: { x, y: top + 5, width: 38, height: 38 }
          }))
      }
    ]
  }
}

/** The keyboard under that toolbar. */
const PHONE_KEYBOARD: FocusNode = {
  type: 'Keyboard',
  bounds: { x: 0, y: 568, width: 390, height: 226 }
}

/** Safari's address bar at the foot of the screen, lifted over the form toolbar while the keyboard is up. */
function addressCapsule(top: number): FocusNode {
  return {
    id: 'CapsuleNavigationBar?isSelected=true',
    type: 'Other',
    bounds: { x: 115, y: top, width: 164, height: 32 }
  }
}

describe("typeIntoField with Safari's form toolbar over the field", function () {
  const PASSWORD = { id: 'login-password', name: 'Password' }

  /** What is covered on an iPhone whose keyboard has `bars` above it. */
  const covered = (...bars: FocusNode[]): number | undefined =>
    coveredFrom(PHONE, flatTree([...bars, PHONE_KEYBOARD]))

  it("counts the toolbar as covered from its own top edge, above its buttons'", function () {
    expect(covered(formToolbar(493))).equals(493)
    expect(covered(formToolbar(466))).equals(466)
  })

  it('counts the buttons where the tree lists no toolbar around them', function () {
    const buttons = formToolbar(493).children?.[0].children ?? []
    expect(buttons).has.length(3)
    expect(covered(...buttons)).equals(498)
  })

  it('passes over a toolbar without the three buttons, one below the top of the keyboard, and one too far above it', function () {
    expect(covered(formToolbar(493, ['Previous', 'Next', 'Done']))).equals(568)
    expect(covered(formToolbar(493, ['Done']))).equals(498)
    expect(covered(formToolbar(600))).equals(568)
    expect(covered(formToolbar(440))).equals(568)
  })

  it("counts Safari's address capsule where it stands on the toolbar, listed before or after it", function () {
    expect(covered(formToolbar(493), addressCapsule(451))).equals(451)
    expect(covered(addressCapsule(451), formToolbar(493))).equals(451)
    // The toolbar's higher place puts the capsule over 120 points above the keyboard.
    expect(covered(formToolbar(466), addressCapsule(424))).equals(424)
    expect(covered(addressCapsule(526))).equals(526)
  })

  it('passes over an address bar that stands on neither the toolbar nor the keyboard', function () {
    expect(covered(formToolbar(493), addressCapsule(60))).equals(493)
    expect(covered(formToolbar(493), addressCapsule(440))).equals(493)
    expect(covered(formToolbar(493), addressCapsule(770))).equals(493)
    expect(coveredFrom(PHONE, flatTree([addressCapsule(770)]))).equals(
      undefined
    )
  })

  it('reads a toolbar an iPad in landscape lists turned, and its shortcut bar as before', function () {
    const app = { x: 0, y: 0, width: 1210, height: 834 }
    const keyboard = {
      type: 'Keyboard',
      bounds: { x: 3, y: 0, width: 370, height: 1210 }
    }
    const shortcuts = {
      type: 'Other',
      bounds: { x: 373, y: 0, width: 58, height: 1210 }
    }
    const buttons = ['Previous', 'Next', 'Done'].map((id, at) => ({
      id,
      type: 'Button',
      bounds: { x: 405, y: 20 + at * 44, width: 38, height: 38 }
    }))
    const toolbar = {
      type: 'Toolbar',
      bounds: { x: 400, y: 0, width: 48, height: 1210 },
      children: buttons
    }
    expect(coveredFrom(app, [{ bounds: app }, keyboard, shortcuts])).equals(406)
    expect(
      coveredFrom(app, [
        { bounds: app },
        keyboard,
        shortcuts,
        toolbar,
        ...buttons
      ])
    ).equals(389)
  })

  /**
   * Safari's password form with the keyboard and the toolbar up, Password at
   * `fieldY` until the form is dragged up or scrolled, and `bars` as well.
   */
  function safari(
    fieldY: number,
    ...bars: FocusNode[]
  ): {
    device: Record<string, any>
    calls: unknown[]
  } {
    const calls: unknown[] = []
    let y = fieldY
    const device: Record<string, any> = {
      platformInfo: async () => ({ platform: 'ios' }),
      hierarchy: async () => ({
        type: 'Application',
        bounds: PHONE,
        children: [
          {
            type: 'WebView',
            children: [
              {
                id: 'Password',
                type: 'SecureTextField',
                bounds: { x: 32, y, width: 326, height: 48 }
              }
            ]
          },
          ...bars,
          formToolbar(493),
          PHONE_KEYBOARD
        ]
      }),
      swipe: async (args: { startY: number; endY: number }) => {
        calls.push('swipe')
        y -= args.startY - args.endY
      },
      // As Mason does, it leaves a field that is on the screen where it is.
      scrollUntilVisible: async () => {
        calls.push('scroll')
        if (y + 24 >= PHONE.height) y = 300
      },
      tapOn: async (selector: unknown) => {
        calls.push(selector)
      },
      eraseText: async () => undefined,
      inputText: async ({ text }: { text: string }) => {
        calls.push(text)
      }
    }
    return { device, calls }
  }
  const TIMING = { focusMs: 0, anyFocusMs: 0, stillMs: 0 }
  const COVERED = 'Password lies off the screen or the keyboard is covering it'

  it('never taps a field where the toolbar lies over its middle, above the buttons', async function () {
    const { device, calls } = safari(472)
    delete device.swipe
    const failure = await failureFrom(
      typeIntoField(device, PASSWORD, 'pw', TIMING)
    )
    expect(failure?.message).equals(COVERED)
    expect(calls).deep.equals(['scroll'])
  })

  it('scrolls a field off the screen into view, and taps it there', async function () {
    const { device, calls } = safari(900)
    delete device.swipe
    await typeIntoField(device, PASSWORD, 'pw', TIMING)
    expect(calls).deep.equals(['scroll', { point: '195,324' }, 'pw'])
  })

  it('drags a field that ends just above the toolbar clear of it before the tap', async function () {
    const { device, calls } = safari(440)
    await typeIntoField(device, PASSWORD, 'pw', TIMING)
    expect(calls).deep.equals(['swipe', { point: '195,373' }, 'pw'])
  })

  it("drags a field that runs under Safari's address capsule clear of it before the tap", async function () {
    const { device, calls } = safari(412, addressCapsule(451))
    await typeIntoField(device, PASSWORD, 'pw', TIMING)
    expect(calls).deep.equals(['swipe', { point: '195,331' }, 'pw'])
  })

  it('never taps a field that runs under the capsule, its middle clear of it, where it cannot be dragged', async function () {
    const { device, calls } = safari(412, addressCapsule(451))
    delete device.swipe
    const failure = await failureFrom(
      typeIntoField(device, PASSWORD, 'pw', TIMING)
    )
    expect(failure?.message).equals(COVERED)
    expect(calls).deep.equals(['scroll'])
  })
})

/** A page's text field, as Safari lists it. */
interface PageField {
  name: string
  y: number
  secure?: boolean
  enabled?: boolean
  value?: string
}

const pageFieldNode = ({ name, y, secure, enabled }: PageField): FocusNode => ({
  id: name,
  type: secure === true ? 'SecureTextField' : 'TextField',
  ...(enabled === false ? { enabled } : {}),
  bounds: { x: 32, y, width: 326, height: 48 }
})

/** The password form of the sign-in page, clear of the toolbar. */
const SIGN_IN: PageField[] = [
  { name: 'E-mail address', y: 300, value: 'alex@example.com' },
  { name: 'Password', y: 370, secure: true }
]

/** The player form with an earlier screen's First Name kept above the screen. */
const PLAYER: PageField[] = [
  { name: 'First Name', y: -500, value: 'Babe' },
  { name: 'First Name', y: 200 },
  { name: 'Last Name', y: 270 }
]

const named =
  (name: string) =>
  (node: FocusNode): boolean =>
    node.id === name

describe('toolbarFocus', function () {
  /**
   * What the toolbar, with the buttons `disabled`, says of the field `name`
   * on a page of `fields`, below Safari's own address field.
   */
  function says(
    name: string,
    disabled: string[],
    fields: PageField[] = SIGN_IN,
    toolbar: FocusNode[] = flatTree([formToolbar(493, [], disabled)]).slice(1)
  ): string | undefined {
    return toolbarFocus(
      [
        { type: 'Application', bounds: PHONE },
        {
          id: 'Address',
          type: 'TextField',
          bounds: { x: 60, y: 50, width: 270, height: 40 }
        },
        ...fields.map(field => ({ ...pageFieldNode(field), inPage: true })),
        ...toolbar,
        PHONE_KEYBOARD
      ],
      named(name)
    )
  }

  it("knows the page's first field by Previous being disabled", function () {
    expect(says('E-mail address', ['Previous'])).equals('here')
    expect(says('Password', ['Previous'])).equals('elsewhere')
  })

  it("knows the page's last field by Next being disabled", function () {
    expect(says('Password', ['Next'])).equals('here')
    expect(says('E-mail address', ['Next'])).equals('elsewhere')
  })

  it('knows the only field by both being disabled, and cannot tell which of two it is', function () {
    const both = ['Previous', 'Next']
    expect(says('E-mail address', both, [SIGN_IN[0]])).equals('here')
    expect(says('E-mail address', both)).equals(undefined)
    expect(says('Password', both)).equals(undefined)
  })

  it('cannot tell which field between the first and the last has the focus', function () {
    expect(says('E-mail address', [])).equals(undefined)
    expect(says('Password', [])).equals(undefined)
  })

  it('knows a lost tap on Password with E-mail scrolled off the screen', function () {
    const [email, password] = SIGN_IN
    const up = [{ ...email, y: -60 }, password]
    expect(says('Password', ['Previous'], up)).equals('elsewhere')
    expect(says('Password', ['Next'], up)).equals('here')
    // One field below it too: either may be the first.
    const between = [...up, { name: 'Code', y: 900 }]
    expect(says('Password', ['Previous'], between)).equals(undefined)
  })

  it("says nothing of a plain field with an earlier screen's kept, which a menu may follow", function () {
    const kept = [
      { name: 'E-mail address', y: -400 },
      { name: 'Name', y: 200 }
    ]
    expect(says('Name', ['Previous'], kept)).equals(undefined)
  })

  it('says nothing by a toolbar left listed below the screen', function () {
    const parked = flatTree([formToolbar(900, [], ['Previous'])]).slice(1)
    expect(says('Password', [], SIGN_IN, parked)).equals(undefined)
  })

  it("says nothing without all three of the browser's own buttons", function () {
    const listed = flatTree([formToolbar(493, [], ['Previous'])]).slice(1)
    for (const id of ['Previous', 'Next', 'Done'])
      expect(
        says(
          'Password',
          [],
          SIGN_IN,
          listed.filter(node => node.id !== id)
        )
      ).equals(undefined)
    expect(
      says(
        'Password',
        [],
        SIGN_IN,
        listed.map(node => ({ ...node, inPage: true }))
      )
    ).equals(undefined)
  })

  it('says nothing of a field the page does not list', function () {
    expect(says('Address', ['Previous'])).equals(undefined)
  })

  it('passes over a disabled field, and takes the one on screen of two that share a label', function () {
    const disabled = { name: 'Team', y: 230, enabled: false }
    const last = { name: 'League', y: 440, enabled: false }
    const fields = [disabled, ...SIGN_IN, last]
    expect(says('E-mail address', ['Previous'], fields)).equals('here')
    expect(says('Password', ['Next'], fields)).equals('here')
    const kept = [{ name: 'Password', y: -400, secure: true }, ...SIGN_IN]
    expect(says('Password', ['Next'], kept)).equals('here')
    expect(says('Password', ['Previous'], kept)).equals('elsewhere')
  })

  it("answers past an earlier screen's field only where counting it changes nothing", function () {
    expect(says('First Name', ['Previous'], PLAYER)).equals(undefined)
    expect(says('Last Name', ['Previous'], PLAYER)).equals('elsewhere')
    expect(says('Last Name', ['Next'], PLAYER)).equals('here')
    expect(says('First Name', ['Next'], PLAYER)).equals('elsewhere')
  })
})

describe("typeIntoField told the focus by Safari's form toolbar", function () {
  const EMAIL = 0
  const SECRET = 'pw-123456789'
  // Each wait ends at its event; a lost tap is told at the second look.
  const TIMING = {
    focusMs: 20,
    anyFocusMs: 0,
    stillMs: 0,
    keyboardMs: 15_000,
    readBackMs: 0
  }

  /**
   * A page's form in Safari. `focus` is the field that holds the keyboard at
   * the start. `taps` is what each tap on a field does, the last kept: the
   * focus goes to the field `tapped`, to the field of that index, or
   * `nowhere` new. The toolbar shows a moved focus `lag` looks at the tree
   * late; with `late`, neither it nor the keyboard is up before the keyboard
   * was asked for once. No node reports focus, as in Safari, but for the
   * field of index `marked()`. A look at the tree fails where `unread` says
   * so, told the taps so far and the looks since the last. With `app` the
   * fields are an app's own, under no web page.
   */
  function form(options: {
    fields?: PageField[]
    focus?: number
    taps?: Array<'tapped' | 'nowhere' | number>
    lag?: number
    late?: boolean
    marked?: (taps: number) => number
    unread?: (taps: number, look: number) => boolean
    app?: boolean
  }): {
    device: Record<string, any>
    calls: string[]
    held: string[]
  } {
    const fields = options.fields ?? SIGN_IN
    const taps = options.taps ?? ['tapped']
    const held = fields.map(field => field.value ?? '')
    const calls: string[] = []
    const showing = fields.flatMap(({ y }, at) => (y >= 0 ? [at] : []))
    let focus = options.focus
    let shown = focus
    let looks = 0
    let awaited = false
    let tapped = 0
    let look = 0
    const device: Record<string, any> = {
      platformInfo: async () => ({ platform: 'ios' }),
      hierarchy: async () => {
        if (options.unread?.(tapped, ++look) === true)
          throw new Error('no tree')
        if (looks-- <= 0) shown = focus
        const disabled = [
          ...(shown === showing[0] ? ['Previous'] : []),
          ...(shown === showing.at(-1) ? ['Next'] : [])
        ]
        const marked = options.marked?.(tapped)
        return {
          type: 'Application',
          bounds: PHONE,
          children: [
            {
              type: options.app === true ? 'Other' : 'WebView',
              children: fields.map((field, at) => ({
                ...pageFieldNode(field),
                ...(at === marked ? { focused: true } : {})
              }))
            },
            ...(focus != null && !awaited
              ? [formToolbar(493, [], disabled), PHONE_KEYBOARD]
              : [])
          ]
        }
      },
      hierarchyRaw: async () =>
        fields
          .map(({ name, secure, y }, at) => {
            const box = `x="32" y="${y}" width="326" height="48"`
            return secure === true
              ? `<XCUIElementTypeSecureTextField name="${name}" ${box}/>`
              : `<XCUIElementTypeTextField name="${name}" value="${held[at]}" ${box}/>`
          })
          .join(''),
      keyboardVisible: async () => {
        const visible = focus != null && !awaited
        if (focus != null) awaited = false
        return { visible }
      },
      tapOn: async ({ point }: { point: string }) => {
        calls.push('tap')
        look = 0
        const to = taps[Math.min(tapped++, taps.length - 1)]
        if (to === 'nowhere') return
        if (focus == null) awaited = options.late === true
        focus =
          to === 'tapped'
            ? fields.findIndex(field =>
                tapIn({ point }, pageFieldNode(field).bounds ?? PHONE)
              )
            : to
        looks = options.lag ?? 0
      },
      eraseText: async () => {
        calls.push('erase')
        if (focus != null) held[focus] = ''
      },
      inputText: async ({ text }: { text: string }) => {
        calls.push('type')
        if (focus != null) held[focus] += text
      }
    }
    return { device, calls, held }
  }

  /** Types `text` into `name`, and answers the failure and the run's shortfalls, neither naming the text. */
  async function typed(
    page: ReturnType<typeof form>,
    timing: Partial<typeof TIMING> = {},
    name = 'Password',
    text = SECRET
  ): Promise<{ failure: Error | undefined; rows: Shortfall[] }> {
    return await inRun({}, async () => {
      const failure = await failureFrom(
        typeIntoField(page.device, { id: 'none', name }, text, {
          ...TIMING,
          ...timing
        })
      )
      const rows = takeShortfalls()
      const said = `${failure?.message ?? ''} ${JSON.stringify(rows)}`
      for (const secret of [text, 'alex@example.com'])
        expect(said).not.contains(secret)
      return { failure, rows }
    })
  }

  const LOST: Shortfall = {
    step: 'typing Password',
    tool: 'safari-field-tap',
    why: 'Password: a tap in Safari left the focus on another field; tapped again',
    issue: 'A tap on a field in iPhone Safari leaves the focus where it was'
  }

  it('fails when both taps on Password are lost, with nothing erased or typed and the address left in E-mail', async function () {
    const page = form({ focus: EMAIL, taps: ['nowhere'] })
    const { failure, rows } = await typed(page)
    expect(failure?.message).equals(
      'Password never took focus: another field kept it after two taps'
    )
    expect(page.calls).deep.equals(['tap', 'tap'])
    expect(page.held).deep.equals(['alex@example.com', ''])
    expect(rows).deep.equals([LOST])
  })

  it('taps Password again after a lost tap, types into it alone, and lists the lost tap', async function () {
    const page = form({ focus: EMAIL, taps: ['nowhere', 'tapped'] })
    const { failure, rows } = await typed(page)
    expect(failure).equals(undefined)
    expect(page.calls).deep.equals(['tap', 'tap', 'erase', 'type'])
    expect(page.held).deep.equals(['alex@example.com', SECRET])
    expect(rows).deep.equals([LOST])
  })

  it('waits for a toolbar that shows the new focus a few looks late, with one tap', async function () {
    const page = form({ focus: EMAIL, lag: 4 })
    const { failure, rows } = await typed(page, { focusMs: 15_000 })
    expect(failure).equals(undefined)
    expect(page.calls).deep.equals(['tap', 'erase', 'type'])
    expect(page.held).deep.equals(['alex@example.com', SECRET])
    expect(rows).deep.equals([])
  })

  it('fails before the first key when the keyboard comes up on another field, once the tap could tell nothing', async function () {
    const page = form({ taps: [EMAIL], late: true })
    const { failure, rows } = await typed(page)
    expect(failure?.message).equals(
      'Password never took focus: another field holds the keyboard'
    )
    expect(page.calls).deep.equals(['tap'])
    expect(page.held).deep.equals(['alex@example.com', ''])
    expect(rows).deep.equals([])
  })

  it('looks again where the tree could not be read after the tap, and types once it can', async function () {
    const page = form({
      focus: EMAIL,
      unread: (taps, at) => taps > 0 && at < 3
    })
    const { failure, rows } = await typed(page, { focusMs: 15_000 })
    expect(failure).equals(undefined)
    expect(page.calls).deep.equals(['tap', 'erase', 'type'])
    expect(page.held).deep.equals(['alex@example.com', SECRET])
    expect(rows).deep.equals([])
  })

  it("takes an empty tree, and the home screen's while a page is in front, for one that could not be read", async function () {
    const home = {
      type: 'Application',
      bounds: PHONE,
      children: [{ type: 'Icon', id: 'Safari' }]
    }
    for (const answer of [{}, home]) {
      const page = form({ focus: EMAIL, taps: ['nowhere'] })
      const read = page.device.hierarchy
      page.device.hierarchy = async () =>
        page.calls.length > 0 ? answer : await read()
      const { failure } = await typed(page)
      expect(failure?.message).equals(
        'Password was not typed: the screen could not be read to see which field holds the keyboard'
      )
      expect(page.calls).deep.equals(['tap'])
      expect(page.held).deep.equals(['alex@example.com', ''])
    }
  })

  it('takes a tree that lists only a text for one that was read', async function () {
    const calls: string[] = []
    const device = {
      hierarchy: async () => ({ text: 'Hosts' }),
      tapOn: async () => calls.push('tap'),
      eraseText: async () => calls.push('erase'),
      inputText: async () => calls.push('type')
    }
    await typeIntoField(device, { id: 'none', name: 'Password' }, SECRET, {
      ...TIMING,
      readBackMs: 0
    })
    expect(calls).deep.equals(['tap', 'erase', 'type'])
  })

  it('goes by the last look that was read when the ones after it fail, and taps the lost field again', async function () {
    const page = form({
      focus: EMAIL,
      taps: ['nowhere', 'tapped'],
      unread: (taps, at) => taps === 1 && (at === 2 || at === 3)
    })
    expect(await typed(page)).deep.equals({ failure: undefined, rows: [LOST] })
    expect(page.calls).deep.equals(['tap', 'tap', 'erase', 'type'])
    expect(page.held).deep.equals(['alex@example.com', SECRET])
  })

  it('looks once more after a look that took all the time to fail', async function () {
    const page = form({ focus: EMAIL })
    const read = page.device.hierarchy
    let failed = 0
    page.device.hierarchy = async () => {
      // The first look before the tap, and the first after it.
      if (failed === page.calls.length && failed < 2) {
        failed++
        await new Promise(resolve => setTimeout(resolve, 40))
        throw new Error('source read timed out')
      }
      return await read()
    }
    expect(await typed(page)).deep.equals({ failure: undefined, rows: [] })
    expect(failed).equals(2)
    expect(page.calls).deep.equals(['tap', 'erase', 'type'])
    expect(page.held).deep.equals(['alex@example.com', SECRET])
  })

  it('looks again where the tree fails just before the tap, and never taps by the name its label shares', async function () {
    const page = form({
      focus: EMAIL,
      unread: (taps, at) => taps === 0 && at === 2
    })
    const { tapOn } = page.device
    const selectors: unknown[] = []
    page.device.tapOn = async (selector: { point: string }) => {
      selectors.push(selector)
      await tapOn(selector)
    }
    expect((await typed(page)).failure).equals(undefined)
    expect(selectors).deep.equals([{ point: '195,394' }])
    expect(page.held).deep.equals(['alex@example.com', SECRET])

    const lost = form({
      focus: EMAIL,
      unread: (taps, at) => taps === 0 && at > 1
    })
    expect((await typed(lost)).failure?.message).equals(
      'Password was not typed: the screen could not be read to see which field holds the keyboard'
    )
    expect(lost.calls).deep.equals([])
  })

  it("types on in an Android app whose tree cannot be read, as neither Safari's toolbar nor iOS's sheet is there", async function () {
    const app = form({ focus: EMAIL, app: true, unread: () => true })
    app.device.platformInfo = async () => ({ platform: 'android' })
    // Its field is tapped by its label, and gives no value to read back.
    app.device.hierarchyRaw = async () => '<hierarchy/>'
    app.device.tapOn = async (selector: unknown) => {
      expect(selector).deep.equals({ text: 'Password' })
      app.calls.push('tap')
    }
    expect((await typed(app)).failure).equals(undefined)
    expect(app.calls).deep.equals(['tap', 'erase', 'type'])
  })

  it('does not take one slow look at a toolbar still changing for a lost tap', async function () {
    const page = form({ focus: EMAIL, lag: 1 })
    const read = page.device.hierarchy
    page.device.hierarchy = async () => {
      const tree = await read()
      if (page.calls.length === 1)
        await new Promise(resolve => setTimeout(resolve, 40))
      return tree
    }
    expect(await typed(page)).deep.equals({ failure: undefined, rows: [] })
    expect(page.calls).deep.equals(['tap', 'erase', 'type'])
    expect(page.held).deep.equals(['alex@example.com', SECRET])
  })

  it('goes by the tree read for the second tap where the first listed no field', async function () {
    const page = form({ focus: EMAIL, taps: ['nowhere', 'tapped'] })
    const { hierarchy, tapOn } = page.device
    const selectors: unknown[] = []
    page.device.hierarchy = async () =>
      page.calls.length > 0
        ? await hierarchy()
        : { type: 'Application', bounds: PHONE, children: [] }
    page.device.tapOn = async (selector: { point: string }) => {
      selectors.push(selector)
      await tapOn(selector)
    }
    expect((await typed(page)).failure).equals(undefined)
    expect(selectors).deep.equals([{ text: 'Password' }, { point: '195,394' }])
    expect(page.held).deep.equals(['alex@example.com', SECRET])
  })

  it('does not tap a page a second time once its tree cannot be read', async function () {
    // The two looks after the tap say E-mail; none can be read from there.
    const page = form({
      focus: EMAIL,
      taps: ['nowhere'],
      unread: (taps, at) => taps > 0 && at > 2
    })
    const { failure } = await typed(page)
    expect(failure?.message).equals(
      'Password was not typed: the screen could not be read to see which field holds the keyboard'
    )
    expect(page.calls).deep.equals(['tap'])
    expect(page.held).deep.equals(['alex@example.com', ''])
  })

  it("erases and types nothing in a page whose tree cannot be read after a lost tap, or at all, and types on in an app's own form", async function () {
    for (const [unread, calls] of [
      [(taps: number) => taps > 0, ['tap']],
      [() => true, []]
    ] as const) {
      const page = form({ focus: EMAIL, taps: ['nowhere'], unread })
      const { failure } = await typed(page)
      expect(failure?.message).equals(
        'Password was not typed: the screen could not be read to see which field holds the keyboard'
      )
      expect(page.calls).deep.equals(calls)
      expect(page.held).deep.equals(['alex@example.com', ''])
    }
    const app = form({ focus: EMAIL, app: true, unread: taps => taps > 0 })
    expect((await typed(app)).failure).equals(undefined)
    expect(app.calls).deep.equals(['tap', 'erase', 'type'])
    expect(app.held).deep.equals(['alex@example.com', SECRET])
  })

  it('types once when the keyboard comes up on the tapped field', async function () {
    const page = form({ late: true })
    const { failure, rows } = await typed(page)
    expect(failure).equals(undefined)
    expect(page.calls).deep.equals(['tap', 'erase', 'type'])
    expect(page.held).deep.equals(['alex@example.com', SECRET])
    expect(rows).deep.equals([])
  })

  it('believes a node that reports focus over the toolbar, and lists no lost tap for it', async function () {
    // The toolbar goes on saying E-mail; the tree says Password at once.
    const here = form({ focus: EMAIL, lag: 1000, marked: () => 1 })
    expect(await typed(here)).deep.equals({ failure: undefined, rows: [] })
    expect(here.calls).deep.equals(['tap', 'erase', 'type'])

    // The toolbar says Password from the first tap; the tree only from the second.
    const elsewhere = form({
      focus: EMAIL,
      marked: taps => (taps < 2 ? EMAIL : 1)
    })
    expect(await typed(elsewhere)).deep.equals({ failure: undefined, rows: [] })
    expect(elsewhere.calls).deep.equals(['tap', 'tap', 'erase', 'type'])
  })

  it("types into the showing field once where an earlier screen's keeps the toolbar from telling", async function () {
    const page = form({ fields: PLAYER, focus: 2 })
    const { failure, rows } = await typed(page, {}, 'First Name', 'Ty')
    expect(failure).equals(undefined)
    expect(page.calls).deep.equals(['tap', 'erase', 'type'])
    expect(page.held).deep.equals(['Babe', 'Ty', ''])
    expect(rows).deep.equals([])
  })
})

describe('typeIntoField where no form toolbar is up', function () {
  const FIELD = { id: 'login-email', name: 'E-mail address' }

  /**
   * One field on a device of this `platform`, which takes a whole text or,
   * with `drops`, only one key at a time.
   */
  function plain(
    platform: Record<string, unknown>,
    drops: boolean
  ): {
    device: Record<string, any>
    reads: () => number
    calls: string[]
    held: () => string
  } {
    let reads = 0
    let held = ''
    const calls: string[] = []
    const device: Record<string, any> = {
      platformInfo: async () => platform,
      hierarchy: async () => {
        reads++
        return {
          type: 'Application',
          bounds: PHONE,
          children: [
            {
              id: FIELD.id,
              type: 'TextField',
              bounds: { x: 32, y: 300, width: 326, height: 48 }
            },
            ...(platform.isSimulator === true ? [] : [PHONE_KEYBOARD])
          ]
        }
      },
      hierarchyRaw: async () =>
        `<XCUIElementTypeTextField name="login-email" value="${held}"/>`,
      evalBrowserScript: async () => ({ data: JSON.stringify(held) }),
      tapOn: async () => {
        calls.push('tap')
      },
      eraseText: async () => {
        calls.push('erase')
        held = ''
      },
      inputText: async ({ text }: { text: string }) => {
        calls.push(text)
        if (!drops || text.length === 1) held += text
      }
    }
    return { device, reads: () => reads, calls, held: () => held }
  }

  it('taps, erases and types as before, with one more look at the tree for each time the field is written and none for a key', async function () {
    const devices = [
      { platform: { platform: 'ios' }, web: false },
      { platform: { platform: 'ios', isSimulator: true }, web: false },
      { platform: { platform: 'web' }, web: true }
    ]
    for (const { platform, web } of devices) {
      // A simulator's keyboard is taken as up, so its tree is not read for one.
      const asked = platform.isSimulator === true ? 0 : 1
      // For the tap, the focus, the hold; the keyboard; the focus once more.
      const whole = 3 + asked + 1
      // The same, tapped twice.
      const slow = 6 + asked + 1
      for (const text of ['abc', 'abcdef']) {
        for (const drops of [false, true]) {
          const { device, reads, calls, held } = plain(platform, drops)
          await inRun({}, async () => {
            await typeIntoField(device, FIELD, text, {
              focusMs: 0,
              anyFocusMs: 0,
              stillMs: 0,
              readBackMs: 0
            })
            expect(takeShortfalls()).deep.equals([])
          })
          const keys = ['tap', 'tap', 'erase', ...text.split('')]
          expect(held()).equals(text)
          expect(calls).deep.equals([
            'tap',
            'erase',
            text,
            ...(!drops
              ? []
              : web
                ? keys
                : ['tap', 'erase', 'a', text.slice(1), ...keys])
          ])
          expect(reads()).equals(
            !drops ? whole : web ? whole + slow : 2 * whole + slow
          )
        }
      }
    }
  })
})

describe('keysOf', function () {
  it('types a decomposed accent as one key, and ASCII a key a character', function () {
    expect(keysOf('Accent parity 9 e\u0301')).has.length(17)
    expect(keysOf('Accent parity 9 e\u0301').at(-1)).equals('e\u0301')
    expect(keysOf('Example8')).deep.equals([
      'E',
      'x',
      'a',
      'm',
      'p',
      'l',
      'e',
      '8'
    ])
  })
})

describe('textFieldState', function () {
  it("reads a field's value and the placeholder an empty one shows", function () {
    expect(
      textFieldState(
        '<XCUIElementTypeTextField value="parent@example.com" name="login-email" label="E-mail address" placeholderValue="parent@example.com"/>',
        'login-email'
      )
    ).deep.equals({
      value: 'parent@example.com',
      placeholder: 'parent@example.com'
    })
    expect(
      textFieldState(
        '<XCUIElementTypeSecureTextField name="login-password" placeholderValue=""/>',
        'login-password'
      )
    ).deep.equals({ value: '', placeholder: '' })
    expect(textFieldState('<XCUIElementTypeButton name="x"/>', 'x')).equals(
      undefined
    )
    expect(
      textFieldState(
        JSON.stringify({
          nodes: [{ identifier: 'E-mail address', value: 'a' }]
        }),
        'E-mail address'
      )
    ).deep.equals({ value: 'a' })
  })
})

describe('typeIntoField on a cloud phone', function () {
  const EMAIL = { id: 'login-email', name: 'E-mail address' }
  const ADDRESS = 'e2e+team-example.test-coach@example.tst'
  const PLACEHOLDER = 'parent@example.com'
  const TIMING = {
    focusMs: 20,
    anyFocusMs: 10,
    slowTypingMs: 5000,
    readBackMs: 300
  }

  /**
   * A Device Farm iPhone's e-mail field under maestro-d 3.4.7: eraseText
   * erases nothing, typing appends, `\b` deletes, and `drops` says how
   * many characters each whole string loses, by try.
   */
  function cloudField(
    options: {
      held?: string
      drops?: number[]
      clearsOnFirstKey?: boolean
    } = {}
  ): {
    device: Record<string, any>
    typed: string[]
  } {
    let value = options.held ?? ''
    let tries = 0
    const typed: string[] = []
    const device: Record<string, any> = {
      hierarchy: async () => ({ children: [{ id: EMAIL.id }] }),
      hierarchyRaw: async () =>
        `<XCUIElementTypeTextField value="${value === '' ? PLACEHOLDER : value}" name="login-email" placeholderValue="${PLACEHOLDER}"/>`,
      tapOn: async () => undefined,
      eraseText: async () => undefined,
      inputText: async ({ text }: { text: string }) => {
        typed.push(text)
        if (text !== '' && text.replaceAll('\b', '') === '') {
          value = value.slice(0, Math.max(0, value.length - text.length))
          return
        }
        // A password field redrawn by its first key empties itself, and
        // loses the keys typed with it.
        if (
          options.clearsOnFirstKey === true &&
          value === '' &&
          text.length > 1
        )
          return
        const drop = options.drops?.[tries++] ?? 0
        value += text.slice(0, text.length - drop)
      }
    }
    markCloudPhone(device)
    return { device, typed }
  }

  it('types the whole string once when the field takes it', async function () {
    const { device, typed } = cloudField()
    await typeIntoField(device, EMAIL, ADDRESS, TIMING)
    expect(typed).deep.equals([ADDRESS])
  })

  it('empties a field the driver did not erase before typing', async function () {
    const { device, typed } = cloudField({ held: ADDRESS })
    await typeIntoField(device, EMAIL, ADDRESS, TIMING)
    expect(typed).deep.equals(['\b'.repeat(ADDRESS.length + 8), ADDRESS])
  })

  it('empties a field that read back short, then types its first key alone and the rest whole', async function () {
    const { device, typed } = cloudField({ drops: [2, 0] })
    await typeIntoField(device, EMAIL, ADDRESS, TIMING)
    expect(typed).deep.equals([
      ADDRESS,
      '\b'.repeat(ADDRESS.length - 2 + 8),
      ADDRESS.slice(0, 1),
      ADDRESS.slice(1)
    ])
  })

  it('fills a field that empties itself as its first key redraws it, as a password field does', async function () {
    const { device, typed } = cloudField({ clearsOnFirstKey: true })
    await typeIntoField(device, EMAIL, ADDRESS, TIMING)
    expect(typed).deep.equals([ADDRESS, ADDRESS.slice(0, 1), ADDRESS.slice(1)])
  })

  it('waits for a read-back that lags, without typing again', async function () {
    const { device, typed } = cloudField()
    let reads = 0
    const raw = device.hierarchyRaw as () => Promise<string>
    device.hierarchyRaw = async () => {
      reads++
      // The first reads after typing still show the placeholder.
      return reads <= 3
        ? `<XCUIElementTypeTextField value="${PLACEHOLDER}" name="login-email" placeholderValue="${PLACEHOLDER}"/>`
        : await raw()
    }
    await typeIntoField(device, EMAIL, ADDRESS, TIMING)
    expect(typed).deep.equals([ADDRESS])
    expect(reads).greaterThan(3)
  })

  it('fails within its budget, naming the field and not the text, when every try is short', async function () {
    const { device, typed } = cloudField({ drops: Array(50).fill(3) })
    const started = Date.now()
    let failure: Error | undefined
    try {
      await typeIntoField(device, EMAIL, ADDRESS, {
        ...TIMING,
        slowTypingMs: 300,
        readBackMs: 50
      })
    } catch (error) {
      failure = error as Error
    }
    expect(failure?.message).matches(
      /^E-mail address never took the text typed into it: (typed whole [0-9]+ times, it reads back 36 characters, not the 39 typed|typing it whole again ran past 0[.]3 s, [0-9]+ tries in)$/
    )
    expect(failure?.message).not.contains(ADDRESS)
    // One key alone at most: the first, once.
    expect(typed.filter(text => text.length === 1)).deep.equals([
      ADDRESS.slice(0, 1)
    ])
    expect(Date.now() - started).lessThan(5000)
  })

  it('leaves a phone that is not in the cloud typing one key at a time', async function () {
    const keys: string[] = []
    let reads = 0
    await typeIntoField(
      {
        hierarchy: async () => ({ children: [{ id: EMAIL.id }] }),
        // Empty before the typing. The whole string reads back short, and the first key alone shows
        // the whole string still; the keys one at a time land as typed.
        hierarchyRaw: async () =>
          `<XCUIElementTypeTextField value="${keys.length === 0 ? '' : keys.length > 2 ? keys.slice(2).join('') : reads++ === 0 ? 'ab' : 'abc'}" name="login-email"/>`,
        tapOn: async () => undefined,
        eraseText: async () => undefined,
        inputText: async ({ text }: { text: string }) => {
          keys.push(text)
        }
      },
      EMAIL,
      'abc',
      TIMING
    )
    // The first key alone does not read back as itself, so the rest is
    // never sent whole: one key at a time.
    expect(keys).deep.equals(['abc', 'a', 'a', 'b', 'c'])
  })
})

/** What a typing that may fail did: its failure, or nothing. */
async function failureFrom(work: Promise<void>): Promise<Error | undefined> {
  try {
    await work
  } catch (error) {
    return error as Error
  }
  return undefined
}

describe('typeIntoField confirming the keyboard before the first key', function () {
  const EMAIL = { id: 'login-email', name: 'E-mail address' }
  const TIMING = { focusMs: 20, anyFocusMs: 10, keyboardMs: 0 }

  /**
   * A phone's e-mail field that takes keys only while the keyboard is up;
   * `answers` is what `keyboardVisible` says, call by call, its last
   * answer kept, or nothing for a device without it.
   */
  function phone(options: { simulator?: boolean; answers?: boolean[] }): {
    device: Record<string, any>
    taps: () => number
    keys: string[]
    asked: () => number
  } {
    let held = ''
    let taps = 0
    let asked = 0
    const keys: string[] = []
    const answers = options.answers
    const device: Record<string, any> = {
      platformInfo: async () => ({
        platform: 'ios',
        isSimulator: options.simulator === true
      }),
      hierarchy: async () => ({ children: [{ id: EMAIL.id }] }),
      hierarchyRaw: async () =>
        `<XCUIElementTypeTextField name="login-email" value="${held}"/>`,
      tapOn: async () => {
        taps++
      },
      eraseText: async () => {
        held = ''
      },
      inputText: async ({ text }: { text: string }) => {
        keys.push(text)
        held += text
      }
    }
    if (answers != null)
      device.keyboardVisible = async () => ({
        visible: answers[Math.min(asked++, answers.length - 1)]
      })
    return { device, taps: () => taps, keys, asked: () => asked }
  }

  it('taps the field again while no keyboard came up, and types once one is up', async function () {
    const { device, taps, keys } = phone({ answers: [false, true] })
    await typeIntoField(device, EMAIL, 'alex@example.com', TIMING)
    expect(taps()).equals(2)
    expect(keys).deep.equals(['alex@example.com'])
  })

  it('waits for a keyboard still rising after the tap, and types without tapping again', async function () {
    const { device, taps, keys } = phone({ answers: [false, false, true] })
    await typeIntoField(device, EMAIL, 'alex@example.com', {
      ...TIMING,
      keyboardMs: 1000
    })
    expect(taps()).equals(1)
    expect(keys).deep.equals(['alex@example.com'])
  })

  it('types after three taps with no keyboard where the tree shows the field focused (a hardware keyboard)', async function () {
    const { device, taps, keys } = phone({ answers: [false] })
    device.hierarchy = async () => ({
      children: [{ id: EMAIL.id, focused: true }]
    })
    await typeIntoField(device, EMAIL, 'alex@example.com', TIMING)
    expect(taps()).equals(3)
    expect(keys).deep.equals(['alex@example.com'])
  })

  it('fails after three taps with no keyboard, naming the field and not the text, typing nothing', async function () {
    const { device, taps, keys } = phone({ answers: [false] })
    const failure = await failureFrom(
      typeIntoField(device, EMAIL, 'alex@example.com', TIMING)
    )
    expect(failure?.message).equals(
      'E-mail address never took focus: no keyboard came up after three taps'
    )
    expect(failure?.message).not.contains('alex@example.com')
    expect(taps()).equals(3)
    expect(keys).deep.equals([])
  })

  it('types at once on a device that cannot tell whether a keyboard is up', async function () {
    const { device, taps, keys } = phone({})
    await typeIntoField(device, EMAIL, 'alex@example.com', TIMING)
    expect(taps()).equals(1)
    expect(keys).deep.equals(['alex@example.com'])
  })

  it('taps again on a device without a tree, which cannot tell what is on the screen', async function () {
    const { device, taps, keys } = phone({ answers: [false, true] })
    delete device.hierarchy
    await typeIntoField(device, EMAIL, 'alex@example.com', TIMING)
    expect(taps()).equals(2)
    expect(keys).deep.equals(['alex@example.com'])
  })

  it("types after one tap on a simulator whose hardware keyboard hides the software one's", async function () {
    const { device, taps, keys } = phone({ simulator: true, answers: [false] })
    await typeIntoField(device, EMAIL, 'alex@example.com', TIMING)
    expect(taps()).equals(1)
    expect(keys).deep.equals(['alex@example.com'])
  })

  it('never asks a cloud phone for its keyboard, and types its empty secure field again as before', async function () {
    let held = 0
    let asked = 0
    const keys: string[] = []
    const device: Record<string, any> = {
      keyboardVisible: async () => {
        asked++
        return { visible: false }
      },
      hierarchy: async () => ({ children: [{ id: 'login-password' }] }),
      hierarchyRaw: async () =>
        held === 0
          ? '<XCUIElementTypeSecureTextField name="login-password"/>'
          : `<XCUIElementTypeSecureTextField name="login-password" value="${'•'.repeat(held)}"/>`,
      tapOn: async () => undefined,
      eraseText: async () => undefined,
      inputText: async ({ text }: { text: string }) => {
        keys.push(text)
        // The first whole string goes nowhere; the rest land.
        if (keys.length > 1) held += text.length
      }
    }
    markCloudPhone(device)
    await typeIntoField(
      device,
      { id: 'login-password', name: 'Password' },
      'pw-1',
      {
        ...TIMING,
        readBackMs: 50,
        slowTypingMs: 2000
      }
    )
    expect(asked).equals(0)
    expect(keys).deep.equals(['pw-1', 'p', 'w-1'])
  })
})

describe("typeIntoField under iOS's saved-password sheet", function () {
  const PASSWORD = { id: 'login-password', name: 'Password' }
  const SECRET = 'pw-123456789'
  const FIELD_BOX = { x: 32, y: 404, width: 326, height: 48 }
  // Each wait ends at its event, but the keyboard's, which runs out at once.
  const TIMING = {
    focusMs: 20,
    anyFocusMs: 0,
    keyboardMs: 0,
    readBackMs: 0,
    stillMs: 15_000
  }

  /** What Safari shows below the page: the keyboard, the sheet in its place, or neither. */
  type Below = 'keyboard' | 'sheet' | 'none'

  /**
   * Safari's password form on a phone that holds a password for the site.
   * `onTap` is what each tap on Password brings, the last kept, while no
   * sheet is up: a tap at the page then changes nothing. `onClose` is what
   * follows Close. The keyboard comes up at once, or over `rising` looks at
   * the tree, during which only the first of the keys typed lands; with
   * `late`, not before it has been asked for once. Password is listed
   * without a value whatever it holds, as Safari does. With `toolbar` the
   * page has E-mail too and Safari's form toolbar stays up with the sheet,
   * saying E-mail has the focus until the keyboard is Password's. While the
   * sheet is up the first `unread` looks at the tree fail.
   */
  function safari(options: {
    start?: Below
    onTap: Below[]
    onClose?: Below
    rising?: number
    late?: boolean
    toolbar?: boolean
    unread?: number
  }): {
    device: Record<string, any>
    calls: string[]
    selectors: Array<{ point?: string; id?: string; text?: string }>
    held: () => string
    early: () => number
  } {
    const calls: string[] = []
    const selectors: Array<{ point?: string; id?: string; text?: string }> = []
    let held = ''
    let early = 0
    let fieldTaps = 0
    let below: Below = options.start ?? 'none'
    let rising = 0
    let awaited = false
    let unread = options.unread ?? 0
    const show = (next: Below): void => {
      awaited = next === 'keyboard' && options.late === true
      below = awaited ? 'none' : next
      rising = next === 'keyboard' ? (options.rising ?? 0) : 0
    }
    const device: Record<string, any> = {
      platformInfo: async () => ({ platform: 'ios' }),
      hierarchy: async () => {
        if (below === 'sheet' && unread-- > 0) throw new Error('no tree')
        const lower = rising * 60
        if (below === 'keyboard' && rising > 0) rising--
        return {
          type: 'Application',
          bounds: PHONE,
          children: [
            {
              type: 'WebView',
              children: [
                ...(options.toolbar === true
                  ? [
                      {
                        id: 'E-mail address',
                        type: 'TextField',
                        bounds: { ...FIELD_BOX, y: 320 }
                      }
                    ]
                  : []),
                { id: 'Password', type: 'SecureTextField', bounds: FIELD_BOX }
              ]
            },
            ...(options.toolbar === true && below !== 'none'
              ? [
                  formToolbar(
                    493,
                    [],
                    [below === 'sheet' ? 'Previous' : 'Next']
                  )
                ]
              : []),
            ...(below === 'sheet' ? [savedPasswordSheetNode()] : []),
            ...(below === 'keyboard'
              ? [
                  {
                    type: 'Keyboard',
                    bounds: { x: 0, y: 568 + lower, width: 390, height: 226 }
                  }
                ]
              : [])
          ]
        }
      },
      hierarchyRaw: async () =>
        '<XCUIElementTypeTextField name="E-mail address" value="alex@example.com"/>' +
        '<XCUIElementTypeSecureTextField name="Password"/>',
      keyboardVisible: async () => {
        const visible = below === 'keyboard'
        if (awaited) {
          awaited = false
          below = 'keyboard'
        }
        return { visible }
      },
      tapOn: async (selector: { point?: string }) => {
        selectors.push(selector)
        if (below === 'sheet' && tapIn(selector, CLOSE_BOX)) {
          calls.push('close')
          show(options.onClose ?? 'none')
          return
        }
        calls.push('tap')
        if (rising > 0) early++
        if (below === 'sheet' || !tapIn(selector, FIELD_BOX)) return
        show(options.onTap[Math.min(fieldTaps++, options.onTap.length - 1)])
      },
      eraseText: async () => {
        calls.push('erase')
        if (rising > 0) early++
        held = ''
      },
      inputText: async ({ text }: { text: string }) => {
        calls.push('type')
        if (rising > 0) early++
        held += rising > 0 ? text.slice(0, 1) : text
      }
    }
    return { device, calls, selectors, held: () => held, early: () => early }
  }

  /**
   * Types the password on `phone`, and checks what holds however it goes: no
   * tap reaches the button that fills the saved password, and neither the
   * failure nor the run's result names the saved account or its site.
   */
  async function typed(
    phone: ReturnType<typeof safari>,
    keyboardMs = TIMING.keyboardMs,
    stillMs = TIMING.stillMs
  ): Promise<{ failure: Error | undefined; rows: Shortfall[] }> {
    return await inRun({}, async () => {
      const failure = await failureFrom(
        typeIntoField(phone.device, PASSWORD, SECRET, {
          ...TIMING,
          keyboardMs,
          stillMs
        })
      )
      const rows = takeShortfalls()
      for (const selector of phone.selectors) {
        expect(tapIn(selector, FILL_BOX)).equals(false)
        expect(selector).has.all.keys('point')
      }
      const said = `${failure?.message ?? ''} ${JSON.stringify(rows)}`
      for (const secret of [SAVED_ACCOUNT, 'example.test', SECRET])
        expect(said).not.contains(secret)
      return { failure, rows }
    })
  }

  const row = (why: string): Shortfall => ({
    step: 'typing Password',
    tool: 'ios-saved-password-sheet',
    why: `iOS's saved-password sheet ${why}`,
    issue: "Mason clears the saved passwords of a test phone's browser"
  })

  it('closes a sheet that came up for the tap, and types once the keyboard follows, with no other tap', async function () {
    const phone = safari({ onTap: ['sheet'], onClose: 'keyboard' })
    const { failure, rows } = await typed(phone)
    expect(failure).equals(undefined)
    expect(phone.calls).deep.equals(['tap', 'close', 'erase', 'type'])
    expect(phone.held()).equals(SECRET)
    expect(rows).deep.equals([
      row('came up in place of the keyboard; closed, and the keyboard came up')
    ])
  })

  it('taps the field again where no keyboard follows the closed sheet', async function () {
    const phone = safari({ onTap: ['sheet', 'keyboard'] })
    const { failure, rows } = await typed(phone)
    expect(failure).equals(undefined)
    expect(phone.calls).deep.equals(['tap', 'close', 'tap', 'erase', 'type'])
    expect(phone.held()).equals(SECRET)
    expect(rows).deep.equals([
      row('came up in place of the keyboard; closed, and no keyboard came up')
    ])
  })

  it('fails naming the sheet when it comes back at each of three taps, erasing and typing nothing', async function () {
    const phone = safari({ onTap: ['sheet'] })
    const { failure, rows } = await typed(phone)
    expect(failure?.message).equals(
      "Password never took focus: iOS's saved-password sheet came up in place of the keyboard after three taps"
    )
    expect(phone.calls).deep.equals([
      'tap',
      'close',
      'tap',
      'close',
      'tap',
      'close'
    ])
    expect(rows).has.length(1)
  })

  it('closes a sheet already up before it taps the field', async function () {
    const phone = safari({ start: 'sheet', onTap: ['keyboard'] })
    const { failure, rows } = await typed(phone)
    expect(failure).equals(undefined)
    expect(phone.calls).deep.equals(['close', 'tap', 'erase', 'type'])
    expect(phone.held()).equals(SECRET)
    expect(rows).deep.equals([row('was up before the tap; closed')])
  })

  it('closes a sheet that came up while the focus stayed on another field, before the second tap', async function () {
    const phone = safari({ onTap: ['sheet', 'keyboard'], toolbar: true })
    const { failure, rows } = await typed(phone)
    expect(failure).equals(undefined)
    expect(phone.calls).deep.equals(['tap', 'close', 'tap', 'erase', 'type'])
    expect(phone.held()).equals(SECRET)
    expect(rows.map(({ tool }) => tool)).deep.equals([
      'safari-field-tap',
      'ios-saved-password-sheet'
    ])
    expect(rows[1]).deep.equals(row('was up before the second tap; closed'))
  })

  it('looks again for the sheet where the tree could not be read, and closes it before any tap', async function () {
    const inPlace = safari({ onTap: ['sheet'], onClose: 'keyboard', unread: 4 })
    expect((await typed(inPlace)).failure).equals(undefined)
    expect(inPlace.calls).deep.equals(['tap', 'close', 'erase', 'type'])

    const before = safari({ start: 'sheet', onTap: ['keyboard'], unread: 3 })
    expect((await typed(before)).failure).equals(undefined)
    expect(before.calls).deep.equals(['close', 'tap', 'erase', 'type'])
  })

  it('taps the field at its place, once the form holds still, after closing a sheet that was up', async function () {
    const rises = safari({
      start: 'sheet',
      onTap: ['keyboard'],
      onClose: 'keyboard',
      rising: 3
    })
    // The first two looks after Close fail.
    const read = rises.device.hierarchy
    let failed = 0
    rises.device.hierarchy = async () => {
      const nodes = await read()
      if (rises.calls.length === 1 && ++failed > 1 && failed < 4)
        throw new Error('no tree')
      return nodes
    }
    expect((await typed(rises)).failure).equals(undefined)
    expect(rises.calls).deep.equals(['close', 'tap', 'erase', 'type'])
    expect(rises.held()).equals(SECRET)
    expect(rises.early()).equals(0)
  })

  it('waits for the keyboard to be still before the first key though looks at it fail', async function () {
    const rises = safari({ onTap: ['sheet'], onClose: 'keyboard', rising: 4 })
    const read = rises.device.hierarchy
    let since = 0
    rises.device.hierarchy = async () => {
      // The first look after Close sees the sheet gone; the next two fail.
      if (rises.calls.includes('close') && [2, 3].includes(++since))
        throw new Error('no tree')
      return await read()
    }
    expect((await typed(rises)).failure).equals(undefined)
    expect(rises.calls).deep.equals(['tap', 'close', 'erase', 'type'])
    expect(rises.early()).equals(0)
    expect(rises.held()).equals(SECRET)
  })

  it("looks again where the first trees are the home screen's, and closes the sheet they hide", async function () {
    const phone = safari({ start: 'sheet', onTap: ['keyboard'] })
    const read = phone.device.hierarchy
    let looks = 0
    phone.device.hierarchy = async () =>
      ++looks > 2
        ? await read()
        : {
            type: 'Application',
            bounds: PHONE,
            children: [{ type: 'Icon', id: 'Safari' }]
          }
    expect((await typed(phone)).failure).equals(undefined)
    expect(phone.calls).deep.equals(['close', 'tap', 'erase', 'type'])
  })

  it('does not tap a page again while the tree cannot be read, as the sheet may be over it', async function () {
    const phone = safari({ onTap: ['sheet'], unread: Infinity })
    const { failure } = await typed(phone, 0, 200)
    expect(failure?.message).equals(
      'Password was not typed: the screen could not be read to see which field holds the keyboard'
    )
    expect(phone.calls).deep.equals(['tap'])

    // Nor at all where no look could be read: it may be a page's.
    let taps = 0
    const never = {
      platformInfo: async () => ({ platform: 'ios' }),
      hierarchy: async () => {
        throw new Error('no tree')
      },
      keyboardVisible: async () => ({ visible: false }),
      tapOn: async () => {
        taps++
      }
    }
    const blind = await failureFrom(
      typeIntoField(never, PASSWORD, SECRET, { ...TIMING, stillMs: 200 })
    )
    expect(blind?.message).equals(failure?.message)
    expect(taps).equals(0)
  })

  it('types nothing while the keyboard rises after a closed sheet, so no key is lost', async function () {
    const inPlace = safari({ onTap: ['sheet'], onClose: 'keyboard', rising: 3 })
    expect((await typed(inPlace)).failure).equals(undefined)
    expect(inPlace.calls).deep.equals(['tap', 'close', 'erase', 'type'])

    // Closed before the tap, whose own wait is over before the keyboard rises.
    const before = safari({
      start: 'sheet',
      onTap: ['keyboard'],
      rising: 3,
      late: true
    })
    expect((await typed(before, 15_000)).failure).equals(undefined)
    expect(before.calls).deep.equals(['close', 'tap', 'erase', 'type'])

    for (const phone of [inPlace, before]) {
      expect(phone.early()).equals(0)
      expect(phone.held()).equals(SECRET)
    }
  })
})

describe('typeIntoField without a saved-password sheet', function () {
  const EMAIL = { id: 'login-email', name: 'E-mail address' }

  /** The iPhone app's form, its keyboard up once it has been asked for `after` times. */
  function app(after: number): {
    device: Record<string, any>
    reads: () => number
    taps: () => number
    keys: string[]
  } {
    let reads = 0
    let taps = 0
    let asked = 0
    let held = ''
    const keys: string[] = []
    const device: Record<string, any> = {
      platformInfo: async () => ({ platform: 'ios' }),
      hierarchy: async () => {
        reads++
        return {
          type: 'Application',
          bounds: PHONE,
          children: [
            {
              id: EMAIL.id,
              type: 'TextField',
              bounds: { x: 32, y: 300, width: 326, height: 48 }
            },
            ...(taps > 0 && asked >= after
              ? [
                  {
                    type: 'Keyboard',
                    bounds: { x: 0, y: 568, width: 390, height: 276 }
                  }
                ]
              : [])
          ]
        }
      },
      hierarchyRaw: async () => {
        reads++
        return `<XCUIElementTypeTextField name="login-email" value="${held}"/>`
      },
      keyboardVisible: async () => {
        asked++
        return { visible: false }
      },
      swipe: async () => undefined,
      tapOn: async () => {
        taps++
      },
      eraseText: async () => {
        held = ''
      },
      inputText: async ({ text }: { text: string }) => {
        keys.push(text)
        held += text
      }
    }
    return { device, reads: () => reads, taps: () => taps, keys }
  }

  it('reads the tree no more often than the keyboard and the focus need, whether the keyboard is up at the first look or the second', async function () {
    for (const [after, reads] of [
      // The field's values; for the tap, the drag, the focus and the hold; the
      // keyboard; the focus before the first key; the read-back.
      [0, 8],
      // The keyboard, asked for once more.
      [1, 9]
    ]) {
      const phone = app(after)
      await inRun({}, async () => {
        await typeIntoField(phone.device, EMAIL, 'alex@example.com', {
          anyFocusMs: 0,
          stillMs: 0,
          keyboardMs: 15_000
        })
        expect(takeShortfalls()).deep.equals([])
      })
      expect(phone.reads()).equals(reads)
      expect(phone.taps()).equals(1)
      expect(phone.keys).deep.equals(['alex@example.com'])
    }
  })
})

describe('typeIntoField on a secure field it cannot read', function () {
  const PASSWORD = { id: 'login-password', name: 'Password' }
  const SECRET = 'pw-123456789'
  const TIMING = { focusMs: 20, anyFocusMs: 10, readBackMs: 50 }

  /**
   * A tablet's sign-in form (L110): the e-mail field holds the address, and
   * the password field is listed without a value whatever it holds. With
   * `misdirected`, the keys go into the e-mail field.
   */
  function tablet(options: {
    simulator?: boolean
    keyboard?: boolean
    misdirected?: boolean
    focused?: boolean
  }): { device: Record<string, any>; keys: string[] } {
    let address = 'alex@example.com'
    const keys: string[] = []
    const device: Record<string, any> = {
      platformInfo: async () => ({
        platform: 'ios',
        isSimulator: options.simulator === true
      }),
      hierarchy: async () => ({
        children: [{ id: PASSWORD.id, focused: options.focused === true }]
      }),
      hierarchyRaw: async () =>
        `<XCUIElementTypeTextField name="login-email" value="${address}"/>` +
        '<XCUIElementTypeSecureTextField name="login-password"/>',
      tapOn: async () => undefined,
      eraseText: async () => undefined,
      inputText: async ({ text }: { text: string }) => {
        keys.push(text)
        if (options.misdirected === true) address += text
      }
    }
    if (options.keyboard != null)
      device.keyboardVisible = async () => ({ visible: options.keyboard })
    return { device, keys }
  }

  it('types once, with no retype, while the keyboard is up and no other field took the keys', async function () {
    const { device, keys } = tablet({ keyboard: true })
    await typeIntoField(device, PASSWORD, SECRET, TIMING)
    expect(keys).deep.equals([SECRET])
  })

  it('fails naming the field that took the keys while the keyboard is up', async function () {
    const { device, keys } = tablet({ keyboard: true, misdirected: true })
    const failure = await failureFrom(
      typeIntoField(device, PASSWORD, SECRET, TIMING)
    )
    expect(failure?.message).equals(
      'Password never took the text typed into it: the keys went into login-email'
    )
    expect(failure?.message).not.contains(SECRET)
    expect(keys).deep.equals([SECRET])
  })

  it('types once on a simulator whose keyboardVisible says no for its hardware keyboard while the tree shows the field focused, and fails where another field took the keys', async function () {
    const quiet = tablet({ simulator: true, keyboard: false, focused: true })
    await typeIntoField(quiet.device, PASSWORD, SECRET, TIMING)
    expect(quiet.keys).deep.equals([SECRET])
    const misdirected = tablet({
      simulator: true,
      keyboard: false,
      misdirected: true,
      focused: true
    })
    const failure = await failureFrom(
      typeIntoField(misdirected.device, PASSWORD, SECRET, TIMING)
    )
    expect(failure?.message).equals(
      'Password never took the text typed into it: the keys went into login-email'
    )
  })

  it('types again on a simulator where neither the keyboard nor the field shows focus, and fails naming the field, not the text', async function () {
    const { device, keys } = tablet({ simulator: true, keyboard: false })
    const failure = await failureFrom(
      typeIntoField(device, PASSWORD, SECRET, {
        ...TIMING,
        keyMs: 10,
        slowTypingMs: 500
      })
    )
    expect(failure?.message).matches(
      /^Password never took the text typed into it/
    )
    expect(failure?.message).not.contains(SECRET)
    expect(keys.length).greaterThan(1)
  })

  it('types once on a simulator whose tree shows the software keyboard on screen', async function () {
    const { device, keys } = tablet({ simulator: true })
    device.hierarchy = async () => ({
      children: [{ id: PASSWORD.id }, { type: 'Keyboard' }]
    })
    await typeIntoField(device, PASSWORD, SECRET, TIMING)
    expect(keys).deep.equals([SECRET])
  })

  it('types once where nothing can tell whether the keyboard is up', async function () {
    const { device, keys } = tablet({})
    await typeIntoField(device, PASSWORD, SECRET, TIMING)
    expect(keys).deep.equals([SECRET])
  })

  it('goes on past a first key it cannot read in one-key typing, and finishes', async function () {
    // The whole string reads back two bullets; the field is then listed
    // without a value until it holds every key.
    let held = 0
    const keys: string[] = []
    const device: Record<string, any> = {
      hierarchy: async () => ({ children: [{ id: PASSWORD.id }] }),
      hierarchyRaw: async () =>
        held === 0 || (held < SECRET.length && keys.length > 1)
          ? '<XCUIElementTypeSecureTextField name="login-password"/>'
          : `<XCUIElementTypeSecureTextField name="login-password" value="${'•'.repeat(held)}"/>`,
      tapOn: async () => undefined,
      eraseText: async () => {
        held = 0
      },
      inputText: async ({ text }: { text: string }) => {
        keys.push(text)
        held = text.length === 1 ? held + 1 : 2
      }
    }
    await typeIntoField(device, PASSWORD, SECRET, {
      ...TIMING,
      keyMs: 300,
      slowTypingMs: 2000
    })
    expect(keys).deep.equals([SECRET, 'p', ...SECRET.split('')])
    expect(held).equals(SECRET.length)
  })
})

describe('typeIntoField on a secure field that reports bullets', function () {
  const PASSWORD = { id: 'login-password', name: 'Password' }
  const TIMING = { focusMs: 20, anyFocusMs: 10, readBackMs: 50 }
  /** password.e2e.ts's decomposed password: 18 code points, 17 composed. */
  const DECOMPOSED = 'Accent parity 9 é'

  /** A secure field that shows a bullet per composed character, `short` fewer for the first whole string. */
  function composing(short: number): {
    device: Record<string, any>
    keys: string[]
  } {
    let held = 0
    const keys: string[] = []
    const device: Record<string, any> = {
      hierarchy: async () => ({ children: [{ id: PASSWORD.id }] }),
      hierarchyRaw: async () =>
        `<XCUIElementTypeSecureTextField name="login-password" value="${'•'.repeat(held)}"/>`,
      tapOn: async () => undefined,
      eraseText: async () => {
        held = 0
      },
      inputText: async ({ text }: { text: string }) => {
        keys.push(text)
        held +=
          Array.from(text.normalize('NFC')).length -
          (keys.length === 1 ? short : 0)
      }
    }
    return { device, keys }
  }

  it('is done after the first write when the bullets number the characters typed', async function () {
    const { device, keys } = composing(0)
    await typeIntoField(device, PASSWORD, 'pw-123456789', TIMING)
    expect(keys).deep.equals(['pw-123456789'])
  })

  it('is done after the first write when a decomposed password shows a bullet per composed character', async function () {
    const { device, keys } = composing(0)
    await typeIntoField(device, PASSWORD, DECOMPOSED, TIMING)
    expect(keys).deep.equals([DECOMPOSED])
  })

  it('types a decomposed password again when it shows a bullet fewer than it composes to', async function () {
    const { device, keys } = composing(1)
    await typeIntoField(device, PASSWORD, DECOMPOSED, TIMING)
    expect(keys).deep.equals([DECOMPOSED, 'A', DECOMPOSED.slice(1)])
  })

  it('compares bullets with the code points typed or composed, and text exactly', function () {
    expect(fieldHolds('•'.repeat(18), DECOMPOSED)).equals(true)
    expect(fieldHolds('•'.repeat(17), DECOMPOSED)).equals(true)
    expect(fieldHolds('•'.repeat(16), DECOMPOSED)).equals(false)
    expect(fieldHolds(DECOMPOSED, DECOMPOSED)).equals(true)
    expect(fieldHolds('Accent parity 9 x', DECOMPOSED)).equals(false)
  })
})

describe('typeIntoField in a browser', function () {
  const EMAIL = { id: 'login-email', name: 'E-mail address' }
  const PASSWORD = { id: 'login-password', name: 'Password' }
  const TIMING = { focusMs: 20, anyFocusMs: 10, readBackMs: 50 }

  /** A page's input as the scripts see it, its value behind the prototype's setter. */
  class FakeInput {
    held = ''
    refusesSet = false
    events: string[] = []
    /** What the DOM gives a shown element; `null` for one on a hidden screen. */
    offsetParent: object | null = {}
    constructor(
      readonly testId: string | undefined,
      readonly label: string
    ) {}

    get value(): string {
      return this.held
    }

    set value(next: string) {
      if (!this.refusesSet) this.held = next
    }

    matches(): boolean {
      return true
    }

    getAttribute(name: string): string | null {
      return name === 'aria-label' ? this.label : null
    }

    querySelector(): null {
      return null
    }

    dispatchEvent(event: { type: string; bubbles: boolean }): void {
      this.events.push(`${event.type}${event.bubbles ? ' bubbles' : ''}`)
    }
  }

  /** A textarea, whose prototype owns its value setter as the DOM's does. */
  class FakeTextArea extends FakeInput {
    get value(): string {
      return this.held
    }

    set value(next: string) {
      if (!this.refusesSet) this.held = next
    }
  }

  class FakeEvent {
    readonly bubbles: boolean
    constructor(
      readonly type: string,
      init: { bubbles?: boolean } = {}
    ) {
      this.bubbles = init.bubbles === true
    }
  }

  /**
   * Mason's web device on a page of `inputs`: the tree gives fields no
   * value, and the page's scripts run on the inputs. Keys typed go into
   * `focused` (`focusOn` where given); `drops` says what a whole string loses (`last`), what every
   * key loses (`all`), or nothing.
   */
  function browser(
    inputs: FakeInput[],
    drops: 'none' | 'last' | 'all',
    focusOn?: FakeInput
  ): {
    device: Record<string, any>
    keys: Array<{ text: string; at: number }>
    scripts: string[]
  } {
    let focused: FakeInput | undefined
    const keys: Array<{ text: string; at: number }> = []
    const scripts: string[] = []
    const document = {
      get activeElement() {
        return focused ?? null
      },
      querySelectorAll: (selector: string) => {
        const id = /^\[data-testid="(.*)"\]$/.exec(selector)?.[1]
        return id == null ? inputs : inputs.filter(input => input.testId === id)
      }
    }
    const device: Record<string, any> = {
      platformInfo: async () => ({ platform: 'web' }),
      hierarchy: async () => ({
        children: inputs.map(input => ({
          id: input.testId,
          accessibilityText: input.label
        }))
      }),
      tapOn: async (selector: { id?: string; text?: string }) => {
        focused =
          focusOn ??
          inputs.find(input =>
            selector.id != null
              ? input.testId === selector.id
              : input.label === selector.text
          )
      },
      eraseText: async () => {
        if (focused != null) focused.held = ''
      },
      inputText: async ({ text }: { text: string }) => {
        keys.push({ text, at: Date.now() })
        if (focused == null || drops === 'all') return
        focused.held +=
          drops === 'last' && text.length > 1 ? text.slice(0, -1) : text
      },
      evalBrowserScript: async ({ script }: { script: string }) => {
        scripts.push(script)
        // The page's own script, run on the fake page as a browser runs it.
        // eslint-disable-next-line no-new-func, @typescript-eslint/no-implied-eval
        const run = new Function(
          'document',
          'HTMLInputElement',
          'HTMLTextAreaElement',
          'Event',
          script
        )
        return {
          data: run(document, FakeInput, FakeTextArea, FakeEvent) as unknown
        }
      }
    }
    return { device, keys, scripts }
  }

  it('reads the whole text back through the page and is done', async function () {
    const email = new FakeInput(EMAIL.id, EMAIL.name)
    const { device, keys, scripts } = browser([email], 'none')
    await typeIntoField(device, EMAIL, 'alex@example.com', TIMING)
    expect(keys.map(key => key.text)).deep.equals(['alex@example.com'])
    expect(email.value).equals('alex@example.com')
    expect(scripts).has.length(1)
  })

  it('types a short field again one key at a time, 25 ms apart, and is done', async function () {
    const email = new FakeInput(EMAIL.id, EMAIL.name)
    const { device, keys } = browser([email], 'last')
    await inRun({}, async () => {
      await typeIntoField(device, EMAIL, 'abcd', TIMING)
      expect(takeShortfalls()).deep.equals([])
    })
    expect(keys.map(key => key.text)).deep.equals(['abcd', 'a', 'b', 'c', 'd'])
    expect(email.value).equals('abcd')
    const gaps = keys.slice(2).map((key, index) => key.at - keys[index + 1].at)
    for (const gap of gaps) {
      expect(gap).within(20, 140)
    }
  })

  it('sets a field the keys never fill by value, with an input event that bubbles, and notes the shortfall naming the field', async function () {
    const email = new FakeInput(EMAIL.id, EMAIL.name)
    const { device } = browser([email], 'all')
    await inRun({}, async () => {
      await typeIntoField(device, EMAIL, 'alex@example.com', TIMING)
      expect(takeShortfalls()).deep.equals([
        {
          step: 'typing E-mail address',
          tool: 'mason-web-input',
          why: 'E-mail address: Mason web inputText dropped keys; set by value',
          issue: 'Mason web inputText drops keys in a controlled input'
        }
      ])
    })
    expect(email.value).equals('alex@example.com')
    expect(email.events).deep.equals(['input bubbles'])
  })

  it('notes a shortfall row for each field it set', async function () {
    const email = new FakeInput(EMAIL.id, EMAIL.name)
    const password = new FakeTextArea(PASSWORD.id, PASSWORD.name)
    const { device } = browser([email, password], 'all')
    await inRun({}, async () => {
      await typeIntoField(device, EMAIL, 'alex@example.com', TIMING)
      await typeIntoField(device, PASSWORD, 'pw-1', TIMING)
      const rows = takeShortfalls()
      expect(rows.map(row => row.step)).deep.equals([
        'typing E-mail address',
        'typing Password'
      ])
      expect(rows.map(row => row.why).join(' ')).not.contains('pw-1')
    })
    expect(password.value).equals('pw-1')
  })

  it('fails, naming the field and not the text, when it still reads short after the set', async function () {
    const email = new FakeInput(EMAIL.id, EMAIL.name)
    email.refusesSet = true
    const { device } = browser([email], 'all')
    const failure = await failureFrom(
      typeIntoField(device, EMAIL, 'alex@example.com', TIMING)
    )
    expect(failure?.message).equals(
      'E-mail address never took the text typed into it: set by value it reads back 0 characters, not the 16 typed'
    )
  })

  it('reads a field by its test id, before one that only shares its label', async function () {
    const decoy = new FakeInput(undefined, EMAIL.name)
    decoy.held = 'abcd'
    const email = new FakeInput(EMAIL.id, EMAIL.name)
    const { device, keys } = browser([decoy, email], 'last')
    await typeIntoField(device, EMAIL, 'abcd', TIMING)
    // Read by its test id, the field read short and was typed again.
    expect(keys.map(key => key.text)).deep.equals(['abcd', 'a', 'b', 'c', 'd'])
    expect(email.value).equals('abcd')
  })

  it('reads and sets the shown field, not one a hidden screen keeps mounted under the same test id or label', async function () {
    for (const testId of [EMAIL.id, undefined]) {
      const hidden = new FakeInput(testId, EMAIL.name)
      hidden.offsetParent = null
      const shown = new FakeInput(testId, EMAIL.name)
      const { device } = browser([hidden, shown], 'all')
      device.tapOn = async () => undefined
      await inRun({}, async () => {
        await typeIntoField(device, EMAIL, 'abcd', TIMING)
        takeShortfalls()
      })
      expect(shown.value).equals('abcd')
      expect(hidden.value).equals('')
    }
  })

  it('reads the focused field before a shown one that shares its label', async function () {
    const first = new FakeInput(undefined, EMAIL.name)
    const second = new FakeInput(undefined, EMAIL.name)
    const { device, keys } = browser([first, second], 'none', second)
    await typeIntoField(device, EMAIL, 'abcd', TIMING)
    expect(keys.map(key => key.text)).deep.equals(['abcd'])
    expect(second.value).equals('abcd')
    expect(first.value).equals('')
  })

  it('reads a field without a test id by its label', async function () {
    const email = new FakeInput(undefined, EMAIL.name)
    const { device, keys } = browser([email], 'last')
    await typeIntoField(device, EMAIL, 'abcd', TIMING)
    expect(keys.map(key => key.text)).deep.equals(['abcd', 'a', 'b', 'c', 'd'])
    expect(email.value).equals('abcd')
  })

  it('takes a page that cannot be read as done, as a tree without values is', async function () {
    const { device, keys } = browser([], 'all')
    device.hierarchy = async () => ({ children: [{ id: EMAIL.id }] })
    await typeIntoField(device, EMAIL, 'abcd', TIMING)
    expect(keys.map(key => key.text)).deep.equals(['abcd'])
    delete device.evalBrowserScript
    await typeIntoField(device, EMAIL, 'abcd', TIMING)
    device.evalBrowserScript = async () => {
      throw new Error('no page')
    }
    await typeIntoField(device, EMAIL, 'abcd', TIMING)
    expect(keys).has.length(3)
  })
})

describe('typing outside typeIntoField, as the streaming freeze keeps it', function () {
  it('typeKeys pauses 150 ms between keys', async function () {
    const at: number[] = []
    await typeKeys(
      {
        inputText: async () => {
          at.push(Date.now())
        }
      },
      'Password',
      'abc'
    )
    expect(at).has.length(3)
    for (let key = 1; key < at.length; key++) {
      expect(at[key] - at[key - 1]).within(140, 400)
    }
  })

  it('leaves the legacy typeInto as it was on an iOS password field it cannot read: no keyboard or platform asked, no read-back retype', async function () {
    const keys: string[] = []
    let asked = 0
    await typeInto(
      {
        platformInfo: async () => {
          asked++
          return { platform: 'ios', isSimulator: false }
        },
        keyboardVisible: async () => {
          asked++
          return { visible: false }
        },
        hierarchyRaw: async () =>
          '<XCUIElementTypeSecureTextField name="login-password"/>',
        tapOn: async () => undefined,
        eraseText: async () => undefined,
        inputText: async ({ text }: { text: string }) => {
          keys.push(text)
        }
      },
      'login-password',
      'pw-1'
    )
    expect(keys).deep.equals(['pw-1'])
    expect(asked).equals(0)
  })
})

describe('pickField', function () {
  const screen = { x: 0, y: 0, width: 393, height: 852 }
  const at = (
    y: number,
    type = 'TextField'
  ): {
    type: string
    bounds: { x: number; y: number; width: number; height: number }
  } => ({
    type,
    bounds: { x: 20, y, width: 300, height: 40 }
  })

  it('takes the last field on screen, else the last, never a sizeless one or the keyboard', function () {
    const above = at(-400)
    const shown = at(200)
    const below = at(1200)
    expect(pickField(screen, [above, shown, below], () => true)).equals(shown)
    expect(pickField(screen, [shown, at(300)], () => true)?.bounds?.y).equals(
      300
    )
    expect(pickField(screen, [above, below], () => true)).equals(below)
    expect(
      pickField(
        screen,
        [
          shown,
          { type: 'TextField', bounds: { x: 0, y: 0, width: 0, height: 0 } }
        ],
        () => true
      )
    ).equals(shown)
    expect(pickField(screen, [shown, at(300, 'Keyboard')], () => true)).equals(
      shown
    )
    expect(pickField(screen, [shown], () => false)).equals(undefined)
    // No screen to measure against: the last.
    expect(pickField(undefined, [shown, above], () => true)).equals(above)
  })
})
