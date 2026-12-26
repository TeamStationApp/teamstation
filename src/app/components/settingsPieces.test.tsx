import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { TeamStationClient } from '../../common/api'
import type { GroupPicture } from '../../common/groupCreation'
import { copyOf } from '../../test/fadingCopy'
import { propsOf } from '../../test/fiberProps'
import { motionSettled } from '../../test/motionTesting'
import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { DangerText } from './DangerText'
import { HeroCard } from './HeroCard'
import { PictureSheet } from './PictureSheet'
import { StateCrossFade } from './StateCrossFade'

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
  it('eases its errors, its preview and the sports pictures', async () => {
    let refuse = true
    const catalog = {
      pictures: async () => {
        if (refuse) throw new Error('offline')
        return [
          {
            id: 'ball',
            label: 'Baseball',
            kind: 'photo',
            url: 'data:image/png;base64,AAAA'
          }
        ]
      }
    } as unknown as TeamStationClient
    let unreadable = true
    await render(
      <PictureSheet
        client={catalog}
        name="Babe Ruth"
        person={{ userId: 'usr_ruth' }}
        allowCatalog
        pickPhoto={async () => {
          if (unreadable) throw new Error('That file is not a picture')
          return { contentType: 'image/png', base64: 'placeholder' }
        }}
        onSave={async () => {}}
        onClose={() => {}}
      />
    )
    await motionSettled()
    const words = (): string => document.body.textContent ?? ''
    expect(words()).includes('Sports pictures could not load')
    refuse = false
    await press('Retry pictures')
    // The grid with the pictures fades in over the one without.
    const grids = propsOf<{ id: string }>(StateCrossFade).map(({ id }) => id)
    expect(grids).includes('pictures').and.not.includes('none')
    await motionSettled()
    expect(words()).not.includes('could not load')
    expect(button('Baseball')).not.equals(undefined)
    await press('Add Photo')
    await motionSettled()
    expect(words()).includes('That file is not a picture')
    unreadable = false
    await press('Add Photo')
    await motionSettled()
    expect(words()).includes('Your photo is selected.')
    expect(words()).not.includes('That file is not a picture')
    await press('Use initials')
    expect(words()).includes('Initials selected.')
    await motionSettled()
    expect(words()).not.includes('Your photo is selected.')
    await press('Baseball')
    await motionSettled()
    expect(words()).not.includes('Initials selected.')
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
    expect(copyOf(texts('Majors')[0]).opacity).equals(1)
    expect(copyOf(texts('Mar 1 – Jun 30, 2027')[0]).opacity).equals(1)
    expect(copyOf(tile('Add picture')).opacity).equals(1)
  })

  it('fades a new name, line and tile in where the old ones stand, the old name over it out of the flow, so the card keeps one copy’s height', async () => {
    await render(hero('Majors', 'Mar 1 – Jun 30, 2027'))
    await rerender(
      hero(
        'Majors 2',
        'Mar 8 – Jun 30, 2027',
        'https://images.example.test/m.png'
      )
    )
    for (const next of [
      texts('Majors 2')[0],
      texts('Mar 8 – Jun 30, 2027')[0]
    ]) {
      expect(copyOf(next).leaving).equals(false)
      expect(copyOf(next).opacity).lessThan(0.5)
    }
    expect(copyOf(texts('Majors')[0]).leaving).equals(true)
    // A new picture is a new tile, fading in where the old stood.
    expect(
      copyOf(button('Change picture').querySelector('img')!).opacity
    ).lessThan(0.5)
  })

  it('stands the line that did not change', async () => {
    await render(hero('Majors', 'Mar 1 – Jun 30, 2027'))
    await rerender(hero('Majors 2', 'Mar 1 – Jun 30, 2027'))
    expect(copyOf(texts('Mar 1 – Jun 30, 2027')[0]).opacity).equals(1)
  })
})
