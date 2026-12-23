const fence = /^ {0,3}(\x60{3,}|~{3,})/
const divider = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/

function finishInline(line: string) {
  const stack: string[] = []
  for (const match of line.matchAll(/(?<!\\)(?:\x60+|\*{1,2}|_{1,2})/g)) {
    const token = match[0]
    const top = stack.at(-1)
    if (top?.startsWith('\x60') && top !== token) continue
    if (
      token[0] === '_' &&
      /\w/.test(line[match.index - 1] ?? '') &&
      /\w/.test(line[match.index + token.length] ?? '')
    )
      continue
    if (token === top) stack.pop()
    else if (match.index + token.length === line.length) {
      line = line.slice(0, match.index)
    } else if (
      !/\s/.test(line[match.index + token.length]) ||
      token[0] === '\x60'
    )
      stack.push(token)
  }
  return line + stack.reverse().join('')
}

export function streamMarkdown(text: string) {
  const lines = text.split('\n')
  let open = ''
  let first = -1
  for (let i = 0; i < lines.length; i++) {
    const marker = fence.exec(lines[i])?.[1]
    if (!marker) continue
    if (!open) {
      open = marker
      first = i
    } else if (marker.startsWith(open) && !lines[i].trim().slice(marker.length))
      open = ''
  }
  const last = lines.length - 1
  if (open) {
    if (last - first < 2) return lines.slice(0, first).join('\n')
    if (/^\s*(?:\x60{1,2}|~{1,2})$/.test(lines[last])) lines.pop()
    return lines.join('\n')
  }
  const previous = lines[last - 1] ?? ''
  const tail = lines[last]
  const header = previous.trim().replace(/^\||\|$/g, '')
  if (
    header.includes('|') &&
    !divider.test(previous) &&
    !lines[last - 2]?.includes('|') &&
    /^[|:\s-]*$/.test(tail)
  ) {
    lines[last] =
      '|' +
      header
        .split('|')
        .map(() => ' --- ')
        .join('|') +
      '|'
  } else if (/^\s*\|/.test(tail) && !previous.includes('|')) lines.pop()
  else lines[last] = finishInline(tail)
  return lines.join('\n')
}
