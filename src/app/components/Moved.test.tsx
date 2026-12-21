import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import { mount, preferMotion, settle, unmount } from '../../test/gameFormDom'
import { onPhone } from '../../test/revealDom'
import { GoesWhole, MoveScope, nextFrame, useErrorLine } from './Moved'
import { FADE_OUT } from './presenceMotion'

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

  it('takes what it holds away as it stands, playing no exit in it', async () => {
    undo.push(preferMotion(true))
    let show: (held: boolean) => void = () => undefined
    function Page({ whole }: { whole: boolean }): React.ReactElement {
      const [held, setHeld] = React.useState(true)
      show = setHeld
      const lines = (
        <Animated.View testID="line" exiting={FADE_OUT}>
          <Text>One line</Text>
        </Animated.View>
      )
      return (
        <View testID="page">
          {held && (
            <View testID="holder">
              {whole ? <GoesWhole>{lines}</GoesWhole> : lines}
            </View>
          )}
        </View>
      )
    }
    for (const whole of [false, true]) {
      await mount(<Page whole={whole} />)
      const holder = find('holder')
      const line = find('line')
      await act(async () => {
        show(false)
      })
      expect(holder.isConnected).equals(false)
      // Its own exit empties the line, for a copy that fades on its own.
      expect(line.textContent === 'One line', `whole: ${whole}`).equals(false)
      expect(holder.contains(line)).equals(!whole)
      if (whole) expect(holder.textContent).equals('One line')
      await unmount()
    }
  })

  it('keeps an error line while what went with it fades, only with Reduce Motion on', async () => {
    let say: (error: string) => void = () => undefined
    function Line(): React.ReactElement {
      const [error, setError] = React.useState('')
      say = setError
      return <Text testID="line">{useErrorLine(error)}</Text>
    }
    const told = async (error: string): Promise<string | null> => {
      await act(async () => {
        say(error)
      })
      return find('line').textContent
    }
    for (const reduced of [true, false]) {
      undo.push(preferMotion(reduced))
      await mount(<Line />)
      expect(await told('Refused')).equals('Refused')
      expect(await told('')).equals(reduced ? 'Refused' : '')
      // Another one meanwhile takes its place at once, and stays.
      expect(await told('Refused again')).equals('Refused again')
      await settle(420)
      expect(find('line').textContent).equals('Refused again')
      await told('')
      await settle(420)
      expect(find('line').textContent).equals('')
      await unmount()
    }
  })

  it('leaves what it holds alone on the phones', async () => {
    undo.push(onPhone())
    await mount(
      <GoesWhole>
        <View testID="inside" />
      </GoesWhole>
    )
    const inside = find('inside')
    const box = inside.parentElement!
    await unmount()
    expect(box.firstElementChild).equals(inside)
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
})
