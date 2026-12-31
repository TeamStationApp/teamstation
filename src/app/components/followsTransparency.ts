/**
 * Whether the app follows the system's Reduce Transparency setting, and on
 * Android its high contrast text. Off: surfaces stay translucent for everyone,
 * and nothing here asks the system. To support the setting, turn this on, then
 * check each caller of `watchReducedTransparency` with it on.
 */
export const FOLLOWS_SYSTEM_TRANSPARENCY: boolean = false
