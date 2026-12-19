import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text, View } from 'react-native'

import { ThemeProvider } from '../theme/ThemeContext'
import { HeaderSlotProvider } from './headerSlot'
import { StickySectionLayout } from './StickySectionLayout.native'

let root: Root | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  document.body.replaceChildren()
})
describe('the native division layout', () => {
  it('places its hero before its raised section strip and clears the overlay header', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <HeaderSlotProvider headerHeight={72} onHandoff={() => undefined}>
            <StickySectionLayout
              hero={
                <View>
                  <Text>Division identity</Text>
                </View>
              }
              sections={<Text>Division sections</Text>}
              onScroll={() => undefined}
            >
              <Text>Division games</Text>
            </StickySectionLayout>
          </HeaderSlotProvider>
        </ThemeProvider>
      )
    })
    const content = host.textContent!
    expect(content.indexOf('Division identity')).lessThan(
      content.indexOf('Division sections')
    )
    expect(content.indexOf('Division sections')).lessThan(
      content.indexOf('Division games')
    )
    const sticky = host.querySelector<HTMLElement>(
      '[data-testid="sticky-division-sections"]'
    )!
    expect(getComputedStyle(sticky).zIndex).equals('3')
    expect(sticky.style.transform).contains('translateY(0px)')
    expect(
      [...host.querySelectorAll<HTMLElement>('div')].some(
        node => node.style.paddingTop === '72px'
      )
    ).equals(true)
  })
})
