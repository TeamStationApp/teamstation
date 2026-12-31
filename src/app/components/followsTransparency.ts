/**
 * Whether the app follows the system's Reduce Transparency setting, and on
 * Android its high contrast text. Off: surfaces stay translucent for everyone,
 * and nothing here asks the system. To support the setting, turn this on, then
 * check each caller of `watchReducedTransparency` with it on. The Apple TV
 * app's native views have a constant of their own, in TVPresentation.m.
 */
export const FOLLOWS_SYSTEM_TRANSPARENCY: boolean = false
