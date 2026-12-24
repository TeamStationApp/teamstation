import { Platform } from 'react-native'

/**
 * For the `dataSet` of a page that waits out of sight, covered by another or
 * beside the one on show. On the web a page's own `visibility: hidden` holds
 * only until something in it sets its own, and Reanimated leaves one on each
 * view that has faded in: that view would be drawn wherever the page in front
 * is not opaque, and take the Tab key. The rule below hides all that is in the
 * page whatever it sets, and leaves its layout and its scrollers' places.
 */
export const coveredPage = (covered: boolean): Record<string, string> =>
  covered ? { coveredPage: '' } : {}

if (Platform.OS === 'web' && typeof document !== 'undefined') {
  const rule = document.createElement('style')
  rule.textContent = '[data-covered-page] * { visibility: hidden !important; }'
  document.head.append(rule)
}
