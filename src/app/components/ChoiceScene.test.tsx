import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { propsOf } from '../../test/fiberProps'
import { mount, press, unmount } from '../../test/gameFormDom'
import { ChoicePage, type ChoicePageProps } from './ChoiceScene'
import { ListRow, type ListRowProps } from './ListRow'

const LONG = 'Example Park Sports Complex and Recreation Area/Field '

async function show(
  page: Partial<ChoicePageProps> & Pick<ChoicePageProps, 'choices'>
): Promise<ListRowProps[]> {
  await mount(<ChoicePage title="Field" onClose={() => undefined} {...page} />)
  return propsOf<ListRowProps>(ListRow)
}

const choice = (
  id: string,
  more: Partial<ChoicePageProps['choices'][number]> = {}
): ChoicePageProps['choices'][number] => ({
  id,
  label: LONG + id,
  selected: false,
  onPress: () => undefined,
  ...more
})

describe('a page of choices', () => {
  afterEach(async () => {
    await unmount()
  })

  it('keeps a label to one line and has no second one, as it is', async () => {
    const [row] = await show({ choices: [choice('1')] })
    expect(row.titleNumberOfLines ?? 1).equals(1)
    expect(row.subtitle).equals(undefined)
    const node = document.querySelector(`[aria-label="${LONG}1"]`)!
    expect(node.hasAttribute('aria-describedby')).equals(false)
  })

  it('shows labels that differ at their ends whole, when it wraps', async () => {
    const rows = await show({
      wraps: true,
      choices: [choice('1'), choice('2')]
    })
    expect(rows.map(row => row.titleNumberOfLines)).deep.equals([0, 0])
    expect(rows.map(row => row.title)).deep.equals([LONG + '1', LONG + '2'])
  })

  it('wraps a choice’s detail, which a screen reader says after its label', async () => {
    const [row] = await show({
      choices: [choice('1', { detail: 'Majors · Westside, Majors · Eastside' })]
    })
    expect(row.subtitleNumberOfLines).equals(0)
    expect(row.accessibilityHint).equals('Majors · Westside, Majors · Eastside')
    const node = document.querySelector(`[aria-label="${LONG}1"]`)!
    expect(
      document.getElementById(node.getAttribute('aria-describedby')!)!
        .textContent
    ).equals('Majors · Westside, Majors · Eastside')
  })

  it('closes, then makes the choice', async () => {
    const said: string[] = []
    await show({
      onClose: () => said.push('closed'),
      choices: [choice('1', { onPress: () => said.push('chosen') })]
    })
    await press(LONG + '1')
    expect(said).deep.equals(['closed', 'chosen'])
  })
})
