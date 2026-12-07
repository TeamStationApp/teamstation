import { expect } from 'chai'
import { describe, it } from 'mocha'

import { edgeMarginRem } from '../layout/margins'
import { tsBallpark as theme } from '../theme/tsBallpark'
import { FLOATING_BOTTOM_REM, FLOATING_HEIGHT_REM } from './AppNav'
import { navBarTop } from './navClearance'
import { dockBottomFor, floatingBarTop, screenBottomFor } from './Screen'

const inset = 34
const edge = theme.rem(edgeMarginRem(theme, 'phone'))
const bar = (platform: string, banner = 0, height?: number): number =>
  navBarTop(
    platform,
    height ?? theme.rem(FLOATING_HEIGHT_REM),
    theme.rem(FLOATING_BOTTOM_REM),
    inset,
    banner
  )

describe('the space under a page', function () {
  it('ends a phone page one card margin above the bar’s top', function () {
    expect(edge).equals(16)
    for (const platform of ['ios', 'android', 'web']) {
      const at = {
        theme,
        breakpoint: 'phone' as const,
        platform,
        insetBottom: inset
      }
      expect(screenBottomFor(at), platform).equals(bar(platform) + 16)
      expect(screenBottomFor({ ...at, banner: 40 }), platform).equals(
        bar(platform, 40) + 16
      )
      // The bar's measured height, where it has reported one.
      expect(screenBottomFor({ ...at, navigationHeight: 70 }), platform).equals(
        bar(platform, 0, 70) + 16
      )
    }
  })

  it('keeps a wide page’s own margin, the banner under it', function () {
    for (const breakpoint of ['tablet', 'desktop'] as const)
      expect(
        screenBottomFor({
          theme,
          breakpoint,
          platform: 'web',
          insetBottom: 0,
          banner: 40
        })
      ).equals(theme.rem(theme.spaceLgRem) + 40)
  })

  it('stands a floating control where it stood, two rem above the bar', function () {
    // Today's values, as numbers: the Search dock and the DJ toast stay put.
    const at = { theme, breakpoint: 'phone' as const, insetBottom: inset }
    expect(dockBottomFor({ ...at, platform: 'ios' })).equals(62 + 21 + 32)
    expect(dockBottomFor({ ...at, platform: 'android' })).equals(
      62 + 21 + inset + 32
    )
    expect(dockBottomFor({ ...at, platform: 'web', insetBottom: 0 })).equals(
      62 + 21 + 32
    )
    expect(dockBottomFor({ ...at, platform: 'ios', banner: 40 })).equals(
      bar('ios', 40) + 32
    )
    // A wide window has no bar: the page's own margin.
    expect(
      dockBottomFor({
        theme,
        breakpoint: 'desktop',
        platform: 'web',
        insetBottom: 0
      })
    ).equals(theme.rem(theme.spaceLgRem))
  })

  it('reads the bar’s top from one place, for the page and the toast', function () {
    for (const platform of ['ios', 'android', 'web']) {
      const at = { theme, platform, insetBottom: inset }
      expect(floatingBarTop(at), platform).equals(bar(platform))
      expect(floatingBarTop({ ...at, banner: 40 }), platform).equals(
        bar(platform, 40)
      )
      expect(floatingBarTop({ ...at, navigationHeight: 70 }), platform).equals(
        bar(platform, 0, 70)
      )
    }
  })
})
