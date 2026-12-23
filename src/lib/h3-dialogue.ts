/** Explicit speaker lines share one format across Studio, canvas and the runner.
 * Keep free-form prompts and the order of action beats intact. */
const SPEAKER_LINE =
  /^@?([^:：()（）\n]{1,160})[(（](画内|画外音?|画面内|画面外|on[- ]?screen|off[- ]?screen)[)）]\s*[:：]\s*(\S.*)$/iu

export function parseH3Line(line: string) {
  const match = SPEAKER_LINE.exec(line.trim())
  if (!match || !match[1].trim()) return null
  return {
    speaker: match[1].trim(),
    offscreen: /^(画外|画面外|off)/i.test(match[2]),
    text: match[3].trim(),
  }
}

export function h3OffscreenOnly(prompt: string): Set<string> {
  const off = new Set<string>()
  const visible = new Set<string>()
  for (const line of prompt.split('\n')) {
    const cue = parseH3Line(line)
    if (cue) (cue.offscreen ? off : visible).add(cue.speaker)
  }
  for (const speaker of visible) off.delete(speaker)
  return off
}

/** Reference audio conveys timbre. Mouth movement is a prompt constraint only. */
export function directH3Dialogue(
  prompt: string,
  bindings: readonly { characterName?: string }[],
): string {
  const voices = new Map<string, string>()
  bindings.forEach(({ characterName }, i) => {
    if (characterName) voices.set(characterName, `<Audio ${i + 1}>`)
  })
  let turn = 0
  const lines = prompt.split('\n').map((line) => {
    const cue = parseH3Line(line)
    if (!cue) return line
    const voice = voices.get(cue.speaker)
    const speaker = voice ? `${cue.speaker}（音色 ${voice}）` : cue.speaker
    const direction = cue.offscreen
      ? `${speaker}仅在画外说话，不入镜。画面中所有人保持闭口，安静倾听。`
      : `只有画内的${speaker}开口，口型同步，其他人闭口倾听。`
    return `第${++turn}句，${direction}台词：${cue.text}`
  })
  const instructions = [...voices].map(
    ([speaker, token]) =>
      `${token} 仅用作${speaker}的音色参考，不复述样本内容。`,
  )
  if (turn) {
    instructions.push(
      '按顺序逐句说，前一句结束后再换人，不重叠。每人保持独立音色。',
    )
  }
  return [...instructions, ...lines].join('\n')
}
