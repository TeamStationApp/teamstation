import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Text, View } from 'react-native'

import { copyOf, type FadingCopyState } from '../../test/fadingCopy'
import { propsOf } from '../../test/fiberProps'
import { mount, preferMotion, settle, unmount } from '../../test/gameFormDom'
import { onPhone } from '../../test/revealDom'
import { ActionRow } from './ActionRow'
import { DateRangePicker } from './DateRangePicker'
import { InPlaceFade } from './InPlaceFade'
import {
  CarriedFade,
  MoveScope,
  nextFrame,
  useCarriedWords,
  useErrorLine,
  useMoved
} from './Moved'

describe('what moves with a page', () => {
  let undo: Array<() => void> = []
  afterEach(async () => {
    await unmount()
    for (const one of undo.reverse()) one()
    undo = []
  })
  const find = (id: string): HTMLElement =>
    document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!

  it('forgets a fade that has ended, so a card that leaves never plays it again', async () => {
    await mount(
      <MoveScope arrangement="">
        <View testID="faded" />
        <View testID="fading" />
      </MoveScope>
    )
    for (const id of ['faded', 'fading'])
      find(id).style.animationName = 'FadeIn'
    find('faded').dispatchEvent(
      new window.Event('animationend', { bubbles: true })
    )
    expect(find('faded').style.animationName).equals('')
    expect(find('fading').style.animationName).equals('FadeIn')
  })

  it('changes a card’s words at once on a phone, whose views have no style to read', async () => {
    undo.push(onPhone())
    let say: (words: string) => void = () => undefined
    function Card(): React.ReactElement {
      const [words, setWords] = React.useState('one')
      say = setWords
      const box = React.useRef<React.ComponentRef<typeof View>>(
        Object.create(null)
      )
      return <Text testID="words">{useCarriedWords(words, box)}</Text>
    }
    undo.push(preferMotion(false))
    await mount(<Card />)
    expect(find('words').textContent).equals('one')
    await act(async () => {
      say('two')
    })
    expect(find('words').textContent).equals('two')
  })

  it('waits for the next frame on the web, and not at all on the phones', async () => {
    const ran: string[] = []
    nextFrame(() => ran.push('web'))
    expect(ran).deep.equals([])
    await settle(60)
    expect(ran).deep.equals(['web'])
    undo.push(onPhone())
    nextFrame(() => ran.push('phone'))
    expect(ran).deep.equals(['web', 'phone'])
  })

  it('lets an error line go at once', async () => {
    let say: (error: string) => void = () => undefined
    function Line(): React.ReactElement {
      const [error, setError] = React.useState('')
      say = setError
      return <Text testID="line">{useErrorLine(error, true)}</Text>
    }
    const told = async (error: string): Promise<string | null> => {
      await act(async () => {
        say(error)
      })
      return find('line').textContent
    }
    undo.push(preferMotion(false))
    await mount(<Line />)
    expect(await told('Refused')).equals('Refused')
    expect(await told('')).equals('')
  })

  /** Draws what `inside` holds in a scope, whose arrangement `change` sets. */
  async function openScope(
    inside: React.ReactElement
  ): Promise<(arrangement: string) => Promise<void>> {
    let draw: (arrangement: string) => void = () => undefined
    function Page(): React.ReactElement {
      const [arrangement, set] = React.useState('')
      draw = set
      return <MoveScope arrangement={arrangement}>{inside}</MoveScope>
    }
    await mount(<Page />)
    return async arrangement => {
      await act(async () => {
        draw(arrangement)
      })
    }
  }

  it('draws nothing again for a change of the page, and looks for no fades', async () => {
    undo.push(preferMotion(false))
    let draws = 0
    const Probe = (): React.ReactElement => {
      draws++
      return <View testID="probe" />
    }
    const Holder = (): React.ReactElement => {
      useMoved()
      return <Probe />
    }
    const change = await openScope(
      <>
        <Holder />
        <CarriedFade id="words">
          <Text>words</Text>
        </CarriedFade>
      </>
    )
    const page = find('probe').parentElement! as unknown as {
      querySelectorAll: (selector: string) => unknown
    }
    let looks = 0
    const look = page.querySelectorAll.bind(page)
    page.querySelectorAll = (selector: string) => {
      looks++
      return look(selector)
    }
    const drawn = draws
    const [words] = propsOf(InPlaceFade)
    await change('a')
    expect(draws).equals(drawn)
    expect(propsOf(InPlaceFade)[0]).equals(words)
    expect(looks).equals(0)
  })

  it('keeps old words in what holds them, however the same change moves it', async () => {
    undo.push(preferMotion(false))
    for (const [view, before, now] of [
      [
        (after: boolean) => (
          <ActionRow fades title={after ? 'Mar 29' : 'Mar 15'} />
        ),
        'Mar 15',
        'Mar 29'
      ],
      [
        (after: boolean) => (
          <DateRangePicker
            singleDay={after}
            onChoose={() => undefined}
            onCancel={() => undefined}
          />
        ),
        'Choose the first day',
        'Choose the day'
      ],
      [
        (after: boolean) => (
          <CarriedFade id={String(after)}>
            <Text>{String(after)}</Text>
          </CarriedFade>
        ),
        'false',
        'true'
      ]
    ] as const) {
      let change: () => void = () => undefined
      function Holder(): React.ReactElement {
        const [after, setAfter] = React.useState(false)
        change = () => {
          setAfter(true)
        }
        return view(after)
      }
      await mount(<Holder />)
      await act(async () => {
        change()
      })
      const copy = (words: string): FadingCopyState =>
        copyOf(
          [...document.querySelectorAll('*')].find(
            node => node.children.length === 0 && node.textContent === words
          )!
        )
      const old = copy(before)
      expect(old.leaving).equals(true)
      expect(old.view.style.top).equals('0px')
      expect(old.view.parentElement).equals(copy(now).view.parentElement)
      await unmount()
    }
  })
})
