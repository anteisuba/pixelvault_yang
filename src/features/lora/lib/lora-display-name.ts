/**
 * Clean raw Civitai / Danbooru backslash escapes (e.g. `lily \(wuthering waves\)`)
 * for human-facing LoRA titles. Display-only — never mutate stored names or
 * prompt trigger words.
 */
export function formatLoraDisplayName(name: string): string {
  return name.replace(/\\([()[\]{}])/g, '$1')
}
