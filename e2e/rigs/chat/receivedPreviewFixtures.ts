/**
 * PROVISIONAL: Android hierarchies for `browserInFront`, built from the one
 * Chrome id already matched elsewhere (`com.android.chrome:id/url_bar`, as
 * `e2e/rigs/mobileWeb.ts` and `e2e/core/signIn.ts` match it) plus the
 * provisional `com.android.chrome:id/toolbar`. Replace the Chrome nodes with
 * those of the hierarchy the first android link-previews run saves
 * (`android-browser-hierarchy-preview.json`), and drop `toolbar` here and in
 * `receivedPreview.ts` if that hierarchy has no such node.
 */

/** One node of a Mason hierarchy, nested as the device returns it. */
export interface FixtureNode {
  id?: string
  text?: string
  children?: FixtureNode[]
}

const APP = 'app.teamstation.develop'

/** A full Chrome tab, Chrome's own activity: its toolbar and URL bar over the page. */
export function chromeTab(
  bar: string | undefined,
  page: FixtureNode[] = []
): FixtureNode {
  return {
    id: 'android:id/content',
    children: [
      {
        id: 'com.android.chrome:id/control_container',
        children: [
          {
            id: 'com.android.chrome:id/toolbar',
            children:
              bar === undefined
                ? []
                : [{ id: 'com.android.chrome:id/url_bar', text: bar }]
          }
        ]
      },
      { id: 'com.android.chrome:id/compositor_view_holder', children: page }
    ]
  }
}

/** Chrome's first-run screen: Chrome's ids, no toolbar or URL bar. */
export const chromeFirstRun: FixtureNode = {
  id: 'android:id/content',
  children: [
    { id: 'com.android.chrome:id/fre_pager' },
    { id: 'com.android.chrome:id/terms_accept', text: 'Accept & continue' }
  ]
}

/** The app under test still in front. */
export const appScreen: FixtureNode = {
  id: 'android:id/content',
  children: [
    { id: APP + ':id/chat-composer' },
    { id: APP + ':id/chat-message-1', text: 'A link' }
  ]
}

/** Another default browser, by its own package's ids. */
export function otherBrowser(page: FixtureNode[] = []): FixtureNode {
  return {
    id: 'android:id/content',
    children: [
      { id: 'org.mozilla.firefox:id/toolbar' },
      { id: 'org.mozilla.firefox:id/mozac_browser_toolbar_url_view' },
      { id: 'com.android.systemui:id/clock', text: '9:41' },
      ...page
    ]
  }
}

/** A hierarchy that names nothing: no ids and no text. */
export const blank: FixtureNode = { children: [{}, { children: [{}] }] }

export const appId = APP
