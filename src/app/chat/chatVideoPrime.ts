/**
 * Makes the element a video is to play in, while the browser still counts what
 * runs as the person's tap. WebKit lets an element that was loaded in a tap
 * play with its sound later, once its file has come; one made by then would
 * ask for a second tap. The phones' twin makes none.
 */
export function primeChatVideo(): HTMLVideoElement | undefined {
  if (typeof document === 'undefined') return undefined
  const video = document.createElement('video')
  video.playsInline = true
  video.load()
  return video
}
