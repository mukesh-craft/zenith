import { describe, it, expect } from 'vitest'
import { escapeHtml, isSafeHttpUrl } from './safeHtml'

describe('escapeHtml', () => {
  it('escapes markup so injected tags render as text', () => {
    expect(escapeHtml('<img src=x onerror=alert(1)>')).toBe(
      '&lt;img src=x onerror=alert(1)&gt;'
    )
  })
  it('escapes quotes and ampersands', () => {
    expect(escapeHtml('a & "b" \'c\'')).toBe('a &amp; &quot;b&quot; &#39;c&#39;')
  })
})

describe('isSafeHttpUrl', () => {
  it('allows http and https', () => {
    expect(isSafeHttpUrl('https://example.com/x?y=1')).toBe(true)
    expect(isSafeHttpUrl('http://localhost:11434/v1')).toBe(true)
  })
  it('blocks script and local schemes', () => {
    expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeHttpUrl('data:text/html,<script>1</script>')).toBe(false)
    expect(isSafeHttpUrl('file:///etc/passwd')).toBe(false)
    expect(isSafeHttpUrl('/relative/path')).toBe(false)
    expect(isSafeHttpUrl('not a url')).toBe(false)
  })
})

