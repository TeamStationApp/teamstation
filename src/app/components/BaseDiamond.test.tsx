import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { BaseDiamond } from './BaseDiamond'

let root: Root | undefined
afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
})

async function render(element: React.ReactElement): Promise<HTMLElement> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(element)
  })
  return host.querySelector<HTMLElement>('[data-testid="base-diamond"]')!
}

/** Each base's square, first, second, third: where it sits and how it is drawn. */
function squares(diamond: HTMLElement): Array<Record<string, string>> {
  return [...diamond.children].map(node => {
    const style = getComputedStyle(node)
    return {
      left: style.left,
      top: style.top,
      width: style.width,
      height: style.height,
      border: style.borderTopColor,
      fill: style.backgroundColor,
      testId: node.getAttribute('data-testid')!
    }
  })
}

describe('the bases diamond', () => {
  it('draws the lineup row’s runner on his base as before', async () => {
    const diamond = await render(
      <BaseDiamond
        filled={[1]}
        color="rgb(255, 255, 255)"
        accessibilityLabel="On second base"
      />
    )
    expect(diamond.getAttribute('aria-label')).equals('On second base')
    expect(getComputedStyle(diamond).width).equals('40px')
    expect(getComputedStyle(diamond).height).equals('30px')
    expect(squares(diamond)).deep.equals([
      {
        left: '27px',
        top: '17px',
        width: '10px',
        height: '10px',
        border: 'rgb(255, 255, 255)',
        fill: 'rgba(0, 0, 0, 0)',
        testId: 'base-empty'
      },
      {
        left: '15px',
        top: '3px',
        width: '10px',
        height: '10px',
        border: 'rgb(255, 255, 255)',
        fill: 'rgb(255, 255, 255)',
        testId: 'base-filled'
      },
      {
        left: '3px',
        top: '17px',
        width: '10px',
        height: '10px',
        border: 'rgb(255, 255, 255)',
        fill: 'rgba(0, 0, 0, 0)',
        testId: 'base-empty'
      }
    ])
  })
  it('draws a double play’s bases smaller, filled in its colour over an outline of another', async () => {
    const diamond = await render(
      <BaseDiamond
        filled={[0, 1]}
        color="rgb(252, 165, 165)"
        outline="rgb(100, 100, 100)"
        square={7}
      />
    )
    // Unlabelled, it is left out of the accessibility tree.
    expect(diamond.getAttribute('aria-label')).equals(null)
    expect(getComputedStyle(diamond).width).equals('28px')
    expect(getComputedStyle(diamond).height).equals('21px')
    expect(
      squares(diamond).map(({ fill, border, testId }) => ({
        fill,
        border,
        testId
      }))
    ).deep.equals([
      {
        fill: 'rgb(252, 165, 165)',
        border: 'rgb(252, 165, 165)',
        testId: 'base-filled'
      },
      {
        fill: 'rgb(252, 165, 165)',
        border: 'rgb(252, 165, 165)',
        testId: 'base-filled'
      },
      {
        fill: 'rgba(0, 0, 0, 0)',
        border: 'rgb(100, 100, 100)',
        testId: 'base-empty'
      }
    ])
  })
  it('draws home below the others only for a play with an out there', async () => {
    const diamond = await render(
      <BaseDiamond filled={[0, 3]} color="rgb(252, 165, 165)" />
    )
    expect(getComputedStyle(diamond).width).equals('40px')
    expect(getComputedStyle(diamond).height).equals('44px')
    const drawn = squares(diamond)
    expect(drawn.map(({ left, top }) => [left, top])).deep.equals([
      ['27px', '17px'],
      ['15px', '3px'],
      ['3px', '17px'],
      ['15px', '31px']
    ])
    expect(drawn.map(({ testId }) => testId)).deep.equals([
      'base-filled',
      'base-empty',
      'base-empty',
      'base-filled'
    ])
  })
})
