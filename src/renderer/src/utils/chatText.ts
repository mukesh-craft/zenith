// Strip leaked tool-call markup (Harmony <|open|> soup, spaced
// variants, <tool_call> blocks) and progress-narration paragraphs
// ("Let me fetch...", "One more round to firm up...") from chat text
// before rendering/copying. Mirrors the backend strip in services.rs
// so legacy persisted messages and live streams are cleaned too.
const STRONG = ['one more round', 'strong material', 'good detail', 'great detail', 'good material', 'strong evidence', 'excellent detail']
const ACTION = ['fetch', 'grab', 'verify', 'check', 'fill', 'firm up', 'pull', 'gather', 'look into', 'dig into', 'round up', 'collect', 'compile', 'search']

function isNarrationParagraph(p: string): boolean {
  const t = p.trim()
  if (t.length < 40 || t.length > 600) return false
  if (/^[#*\-|]/.test(t)) return false
  const lower = t.toLowerCase()
  if (STRONG.some((s) => lower.startsWith(s))) return true
  const intent = lower.includes('let me') || lower.startsWith("i'll") || lower.startsWith('i will') || lower.startsWith("now i'll") || lower.startsWith("next, i'll") || lower.startsWith("next i'll")
  if (!intent) return false
  return ACTION.some((a) => lower.includes(a))
}

export function cleanChatText(input: string): string {
  if (!input) return input
  let s = input.replace(/<tool_call>[\s\S]*?(<\/tool_call>|$)/g, '')
  const kept = s.split('\n\n').filter((p) => {
    const harm = /<\s*\|/.test(p) && /(tool=|<\s*\|\s*open\s*\|\s*>|open\s*\|\s*>)/.test(p)
    return !harm && !isNarrationParagraph(p)
  })
  s = kept.join('\n\n')
  s = s.replace(/<\s*\|[^|>]{0,60}\|\s*>/g, '')
  return s.trimEnd()
}
