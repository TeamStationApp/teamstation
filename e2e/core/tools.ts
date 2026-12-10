import { runVars } from './runScope'

/**
 * The media tools the end-to-end runner hands over by path: `TS_E2E_FFMPEG`,
 * `TS_E2E_FFPROBE` and `TS_E2E_TESSERACT`. Outside the runner, the bare
 * name, as before. Nothing else reads these names, and `TS_FFMPEG` (the
 * pinned FFmpeg the stack server uses) keeps its own meaning.
 */
export type Tool = 'ffmpeg' | 'ffprobe' | 'tesseract'

const HANDED: Record<Tool, string> = {
  ffmpeg: 'TS_E2E_FFMPEG',
  ffprobe: 'TS_E2E_FFPROBE',
  tesseract: 'TS_E2E_TESSERACT'
}

/** This run's handed path of `tool`, else its bare name. */
export function toolPath(tool: Tool, env = runVars()): string {
  const path = env[HANDED[tool]]
  return path == null || path === '' ? tool : path
}
