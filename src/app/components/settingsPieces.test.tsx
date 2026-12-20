import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { TeamStationClient } from '../../common/api'
import type { GroupPicture } from '../../common/groupCreation'
import { motionAbove } from '../../test/fiberProps'
import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { DangerText } from './DangerText'
import { HeroCard } from './HeroCard'
import { PictureSheet } from './PictureSheet'
import { FADE_IN, FADE_OUT } from './presenceMotion'

let root: Root | undefined
async function render(element: React.ReactElement): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
  })
}
async function cleanup(): Promise<void> {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.replaceChildren()
}
function button(label: string): HTMLElement {
  const found = [
    ...document.querySelectorAll<HTMLElement>('[role="button"]')
  ].find(
    node => (node.getAttribute('aria-label') ?? node.textContent) === label
  )
  expect(found, label).not.equals(undefined)
  return found!
}
async function press(label: string): Promise<void> {
  await act(async () => {
    button(label).click()
    await new Promise(resolve => setTimeout(resolve, 15))
  })
}
const client = { pictures: async () => [] } as unknown as TeamStationClient

describe('settings identity and text actions', () => {
  afterEach(cleanup)
  for (const person of [true, false])
    for (const uri of [null, 'https://images.example.test/picture.png'])
      it(`offers ${person ? 'photo' : 'picture'} editing with ${uri == null ? 'initials' : 'a picture'}`, async () => {
        let edits = 0
        await render(
          <HeroCard
            name="Babe Ruth"
            secondary="Demo City"
            {...(person
              ? { person: { userId: 'usr_ruth' } }
              : { group: { kind: 'team' as const, id: 'tem_demo' } })}
            uri={uri}
            onEdit={() => {
              edits++
            }}
          />
        )
        const label = `${uri == null ? 'Add' : 'Change'} ${person ? 'photo' : 'picture'}`
        expect(document.body.textContent)
          .includes('Babe Ruth')
          .and.includes('Demo City')
        await press(label)
        expect(edits).equals(1)
      })
  it('has no editing control or secondary line when neither is supplied', async () => {
    await render(
      <HeroCard name="Bluebirds" group={{ kind: 'team', id: 'tem_blue' }} />
    )
    expect(document.querySelector('[role="button"]')).equals(null)
    expect(document.body.textContent).not.includes('edit')
  })
  it('treats a blank image as initials and makes a disabled hero inert', async () => {
    let edits = 0
    await render(
      <HeroCard
        name="Bluebirds"
        group={{ kind: 'team', id: 'tem_blue' }}
        uri=""
        disabled
        onEdit={() => {
          edits++
        }}
      />
    )
    await press('Add picture')
    expect(edits).equals(0)
  })
  for (const disabled of [false, true])
    it(`red text action ${disabled ? 'blocks' : 'performs'} its action with a full touch target`, async () => {
      let calls = 0
      await render(
        <DangerText
          label="Withdraw invitation"
          accessibilityLabel="Withdraw request"
          disabled={disabled}
          onPress={() => {
            calls++
          }}
        />
      )
      const action = button('Withdraw request')
      expect(parseFloat(getComputedStyle(action).minHeight)).at.least(48)
      const colour = document.createElement('span')
      colour.style.color = tsBallpark.dangerColor
      document.body.appendChild(colour)
      expect(getComputedStyle(action.firstElementChild!).color).equals(
        getComputedStyle(colour).color
      )
      await press('Withdraw request')
      expect(calls).equals(disabled ? 0 : 1)
    })
})

describe('photo sheet saves and recovery', () => {
  afterEach(cleanup)
  for (const upload of [false, true])
    it(`saves ${upload ? 'an upload' : 'initials'} and closes only after completion`, async () => {
      const choices: GroupPicture[] = []
      let closes = 0
      await render(
        <PictureSheet
          client={client}
          name="Babe Ruth"
          person={{ userId: 'usr_ruth' }}
          pickPhoto={async () => ({
            contentType: 'image/png',
            base64: 'placeholder'
          })}
          onSave={async choice => {
            choices.push(choice)
          }}
          onClose={() => {
            closes++
          }}
        />
      )
      expect(button('Save photo').getAttribute('aria-disabled')).equals('true')
      await press(upload ? 'Add Photo' : 'Use initials')
      await press('Save photo')
      expect(choices).deep.equals([
        upload
          ? { image: { contentType: 'image/png', base64: 'placeholder' } }
          : { initials: true }
      ])
      expect(closes).equals(1)
    })
  for (const failure of [new Error('Upload unavailable'), 'unavailable'])
    it(`retains the chosen picture and supports retry after ${typeof failure === 'string' ? 'an unknown failure' : 'an error'}`, async () => {
      let fails = true
      let closes = 0
      await render(
        <PictureSheet
          client={client}
          name="Babe Ruth"
          person={{ userId: 'usr_ruth' }}
          onSave={async () => {
            // eslint-disable-next-line @typescript-eslint/only-throw-error -- Exercise recovery from an unknown rejection.
            if (fails) throw failure
          }}
          onClose={() => {
            closes++
          }}
        />
      )
      await press('Use initials')
      await press('Save photo')
      expect(document.querySelector('[role="alert"]')?.textContent).equals(
        failure instanceof Error
          ? failure.message
          : 'Photo could not be saved. Try again.'
      )
      expect(closes).equals(0)
      fails = false
      await press('Save photo')
      expect(closes).equals(1)
    })
  it('cancels without saving', async () => {
    let saves = 0
    let closes = 0
    await render(
      <PictureSheet
        client={client}
        name="Babe Ruth"
        person={{ userId: 'usr_ruth' }}
        onSave={async () => {
          saves++
        }}
        onClose={() => {
          closes++
        }}
      />
    )
    await press('Cancel')
    expect(saves).equals(0)
    expect(closes).equals(1)
  })
  it('blocks a second save and cancellation while saving', async () => {
    let release: (() => void) | undefined
    let saves = 0
    let closes = 0
    await render(
      <PictureSheet
        client={client}
        name="Babe Ruth"
        person={{ userId: 'usr_ruth' }}
        onSave={async () => {
          saves++
          await new Promise<void>(resolve => {
            release = resolve
          })
        }}
        onClose={() => {
          closes++
        }}
      />
    )
    await press('Use initials')
    await press('Save photo')
    await press('Cancel')
    expect(closes).equals(0)
    expect(saves).equals(1)
    await act(async () => {
      release!()
      await new Promise(resolve => setTimeout(resolve, 15))
    })
    expect(closes).equals(1)
  })
})

describe('a hero’s name, line and tile when they change', () => {
  afterEach(cleanup)
  async function rerender(element: React.ReactElement): Promise<void> {
    await act(async () => {
      root!.render(<ThemeProvider>{element}</ThemeProvider>)
    })
  }
  /** Every element whose own text is `text`, drawn now. */
  const texts = (text: string): HTMLElement[] =>
    [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].filter(
      node => node.textContent === text
    )
  /** The props of the Animated.View a copy fades in and out in. */
  const copyOf = (
    node: HTMLElement
  ): { entering?: unknown; exiting?: unknown; style?: unknown } =>
    motionAbove(node).props
  /** Whether a view between `node` and its card is drawn out of the flow. */
  const outOfFlow = (node: HTMLElement): boolean => {
    for (
      let at: HTMLElement | null = node;
      at != null && at !== document.body;
      at = at.parentElement
    )
      if (getComputedStyle(at).position === 'absolute') return true
    return false
  }
  const over = (props: { style?: unknown }): boolean =>
    [props.style]
      .flat(3)
      .some(
        style =>
          (style as { position?: string } | undefined)?.position === 'absolute'
      )
  const hero = (
    name: string,
    secondary: string,
    uri?: string
  ): React.ReactElement => (
    <HeroCard
      name={name}
      secondary={secondary}
      uri={uri}
      group={{ kind: 'division', id: 'div_majors' }}
      onEdit={() => undefined}
    />
  )
  /** The innermost view of the tile drawn in the picture button. */
  function tile(label: string): HTMLElement {
    let node: Element = button(label)
    while (node.firstElementChild != null) node = node.firstElementChild
    return node as HTMLElement
  }

  it('draws its first name, line and tile at once', async () => {
    await render(hero('Majors', 'Mar 1 – Jun 30, 2027'))
    expect(copyOf(texts('Majors')[0]).entering).equals(undefined)
    expect(copyOf(texts('Mar 1 – Jun 30, 2027')[0]).entering).equals(undefined)
    expect(copyOf(tile('Add picture')).entering).equals(undefined)
    // A copy fades out only as the old one: with no exit of its own, it
    // goes with the card rather than fading in again where it stood.
    expect(copyOf(tile('Add picture')).exiting).equals(undefined)
  })

  it('fades a new name, line and tile in where the old ones stand, the old drawn over them out of the flow', async () => {
    await render(hero('Majors', 'Mar 1 – Jun 30, 2027'))
    await rerender(
      hero(
        'Majors 2',
        'Mar 8 – Jun 30, 2027',
        'https://images.example.test/m.png'
      )
    )
    // The new copies come in the flow through FADE_IN.
    expect(copyOf(texts('Majors 2')[0]).entering).equals(FADE_IN)
    expect(over(copyOf(texts('Majors 2')[0]))).equals(false)
    expect(copyOf(texts('Mar 8 – Jun 30, 2027')[0]).entering).equals(FADE_IN)
    // A new picture is a new tile, fading in where the old stood.
    expect(copyOf(tile('Change picture')).entering).equals(FADE_IN)
  })

  it('keeps the card at one copy’s height while they cross: the old copy is out of the flow', async () => {
    const seen: boolean[] = []
    function Probe(): null {
      React.useLayoutEffect(() => {
        const old = texts('Majors')[0]
        const next = texts('Majors 2')[0]
        if (old != null && next != null)
          seen.push(
            outOfFlow(old) &&
              !outOfFlow(next) &&
              copyOf(old).exiting === FADE_OUT &&
              copyOf(next).exiting === undefined
          )
      })
      return null
    }
    await render(
      <>
        {hero('Majors', 'Mar 1 – Jun 30, 2027')}
        <Probe />
      </>
    )
    await rerender(
      <>
        {hero('Majors 2', 'Mar 1 – Jun 30, 2027')}
        <Probe />
      </>
    )
    // In the commit where both copies are drawn, the old one is absolute
    // and fades out; the new one has no exit of its own.
    expect(seen[0]).equals(true)
    // The line that did not change stands.
    expect(copyOf(texts('Mar 1 – Jun 30, 2027')[0]).entering).equals(undefined)
  })
})
