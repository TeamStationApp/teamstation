/**
 * Android hierarchies for `browserInFront`. Chrome's nodes follow the
 * hierarchy an android link-previews run saved
 * (`android-browser-hierarchy-preview.json`): Chrome's toolbar holds the URL
 * bar, whose text is the opened URL without its scheme, beside the page's
 * compositor view, which exposes only "Web View" and none of the page's text.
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
  const chrome = 'com.android.chrome:id/'
  return {
    id: chrome + 'action_bar_root',
    children: [
      {
        id: 'android:id/content',
        children: [
          {
            id: chrome + 'coordinator',
            children: [
              {
                id: chrome + 'compositor_view_holder',
                children: [{ text: 'Web View', children: page }]
              },
              {
                id: chrome + 'control_container',
                children: [
                  {
                    id: chrome + 'toolbar',
                    children: [
                      {
                        id: chrome + 'home_button',
                        text: 'Open the home page'
                      },
                      { id: chrome + 'location_bar' },
                      ...(bar === undefined
                        ? []
                        : [{ id: chrome + 'url_bar', text: bar }]),
                      { id: chrome + 'menu_button' }
                    ]
                  }
                ]
              }
            ]
          }
        ]
      }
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

/**
 * The Samsung launcher's Edge panels handle, a window of its own over every
 * screen on the S23 (as in `android-browser-hierarchy-preview.json`).
 */
export function edgePanelHandle(): FixtureNode {
  const launcher = 'com.sec.android.app.launcher:id/'
  return {
    id: 'android:id/content',
    children: [
      {
        id: launcher + 'root_container',
        children: [
          { id: launcher + 'out_touch_region_view' },
          { id: launcher + 'trigger_anim_container' },
          {
            id: launcher + 'trigger_container',
            text: 'Edge panels',
            children: [
              {
                id: launcher + 'trigger_view',
                text: 'Edge panels',
                children: [
                  { id: launcher + 'default_trigger' },
                  { id: launcher + 'default_trigger_stroke' }
                ]
              }
            ]
          }
        ]
      }
    ]
  }
}

/** `tree` with the S23's Edge panels handle window beside it. */
export function withEdgePanel(tree: FixtureNode): FixtureNode {
  return { children: [tree, edgePanelHandle()] }
}

/** A hierarchy that names nothing: no ids and no text. */
export const blank: FixtureNode = { children: [{}, { children: [{}] }] }

export const appId = APP
