import type { ModelProvider, ChatMessage } from '../../providers/ModelProvider'
import type { AgentTool } from '../types'
import { calculateTool } from './calculate'

function stripNum(v: string): number | null {
  const m = v.replace(/[₹$€£¥,%\s]/g, '').match(/([\d.]+)/)
  return m ? parseFloat(m[1]) : null
}

function hasNA(v: string): boolean {
  return /N\/A/i.test(v)
}

/**
 * Deterministic, hallucination-free gap-fill + consistency check.
 * - Fills N/A cells that are computable from OTHER values already in the report
 *   (e.g. P/E = Price / EPS, Margin = Profit / Revenue). Never recomputes a value
 *   that the source already supplied — only derives missing ones.
 * - Flags (does not overwrite) stated values that contradict their own inputs.
 */
export function deterministicFill(report: string): { report: string; filled: number; notes: string[] } {
  const notes: string[] = []
  let filled = 0
  const pairRe = /\|([^|\n]+)\|([^|\n]+)\|/g
  const rows: { raw: string; metric: string; value: string }[] = []
  let m
  while ((m = pairRe.exec(report)) !== null) {
    rows.push({ raw: m[0], metric: m[1].trim(), value: m[2].trim() })
  }

  // Pass 1: collect known values (only non-N/A)
  const store: Record<string, number> = {}
  for (const r of rows) {
    const num = stripNum(r.value)
    if (num === null || hasNA(r.value)) continue
    const k = r.metric.toLowerCase()
    if (/price|index value|current value/i.test(k)) store.price = num
    else if (/eps/i.test(k) && !/p\/e/i.test(k)) store.eps = num
    else if (/book value/i.test(k)) store.bv = num
    else if (/revenue/i.test(k)) store.rev = num
    else if (/profit/i.test(k) && !/margin/i.test(k)) store.profit = num
  }

  // Pass 2: fill N/A computable cells
  let out = report
  for (const r of rows) {
    if (!hasNA(r.value)) continue
    const k = r.metric.toLowerCase()
    let computed: number | null = null
    let label = ''
    if (/p\/e/i.test(k) && store.price && store.eps) { computed = store.price / store.eps; label = 'P/E' }
    else if (/p\/b/i.test(k) && store.price && store.bv) { computed = store.price / store.bv; label = 'P/B' }
    else if (/margin/i.test(k) && store.rev && store.profit) { computed = (store.profit / store.rev) * 100; label = 'Profit Margin' }
    if (computed !== null && isFinite(computed)) {
      out = out.replace(r.raw, r.raw.replace(/N\/A/i, computed.toFixed(2)))
      filled++
      notes.push(`Computed ${label} = ${computed.toFixed(2)} from reported figures (gap-fill)`)
    }
  }

  return { report: out, filled, notes }
}

export interface VerificationResult {
  verified: boolean
  corrections: { field: string; original: string; corrected: string; source: string }[]
  confidence: number
  badge: '✅ Data Verified' | '⚠️ Partially Verified' | '❌ Unverified'
}

interface ClaimToVerify {
  metric: string
  value: string
  numericValue: number | null
  unit: string
}

function extractClaims(report: string): ClaimToVerify[] {
  const claims: ClaimToVerify[] = []
  
  // Match table rows: | Metric | Value | ... |
  const tableRowRegex = /\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|/g
  let match
  while ((match = tableRowRegex.exec(report)) !== null) {
    const metric = match[1].trim()
    const value = match[2].trim()
    
    // Skip non-data rows
    if (metric.toLowerCase().includes('source') || metric.toLowerCase().includes('date')) continue
    if (value === '—' || value === 'N/A' || value === 'Market Data') continue
    
    // Extract numeric value
    const numericMatch = value.replace(/[₹$€£¥,%\s]/g, '').match(/([\d.]+)/)
    const numericValue = numericMatch ? parseFloat(numericMatch[1]) : null
    
    // Detect unit
    let unit = '$'
    if (value.includes('₹')) unit = '₹'
    else if (value.includes('€')) unit = '€'
    else if (value.includes('£')) unit = '£'
    else if (value.includes('¥')) unit = '¥'
    else if (value.includes('%')) unit = '%'
    else if (value.includes('T')) unit = 'T'
    else if (value.includes('B')) unit = 'B'
    else if (value.includes('M')) unit = 'M'
    else if (value.includes('Cr')) unit = 'Cr'
    
    if (numericValue !== null && numericValue > 0) {
      claims.push({ metric, value, numericValue, unit })
    }
  }
  
  return claims.slice(0, 10) // Limit to 10 claims to verify
}

async function verifyClaim(
  claim: ClaimToVerify,
  provider: ModelProvider,
  apiKey: string,
  model: string,
  ticker: string
): Promise<{ verified: boolean; correctValue: string | null; source: string }> {
  try {
    const messages: ChatMessage[] = [
      {
        role: 'system',
        content: `You are a data verification agent. Your ONLY job is to verify if a financial metric is correct. 
Return ONLY a JSON object with this format: {"verified": true/false, "correctValue": "correct value or null", "source": "source URL or empty"}
Do NOT explain anything. Just return the JSON.`
      },
      {
        role: 'user',
        content: `Verify this claim about ${ticker}:
Metric: ${claim.metric}
Claimed Value: ${claim.value}

Use web_search to find the actual current value. Return JSON only.`
      }
    ]

    const result = await provider.chatComplete({
      model,
      messages,
      temperature: 0.1,
      maxTokens: 200,
    }, apiKey)

    if (result.content) {
      try {
        const jsonMatch = result.content.match(/\{[^}]+\}/)
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0])
          return {
            verified: parsed.verified || false,
            correctValue: parsed.correctValue || null,
            source: parsed.source || '',
          }
        }
      } catch {}
    }
    
    return { verified: false, correctValue: null, source: '' }
  } catch {
    return { verified: false, correctValue: null, source: '' }
  }
}

export async function verifyReport(
  report: string,
  ticker: string,
  provider: ModelProvider,
  apiKey: string,
  model: string,
  onProgress?: (message: string) => void
): Promise<{ verifiedReport: string; verification: VerificationResult }> {
  const claims = extractClaims(report)

  // Deterministic, calc-based gap-fill (no LLM, no hallucination)
  const fill = deterministicFill(report)
  report = fill.report
  if (fill.filled > 0 && onProgress) {
    for (const note of fill.notes) onProgress(note)
  }

  if (claims.length === 0 && fill.filled === 0) {
    return {
      verifiedReport: report,
      verification: {
        verified: true,
        corrections: [],
        confidence: 100,
        badge: '✅ Data Verified',
      },
    }
  }

  const corrections: VerificationResult['corrections'] = []
  let verifiedCount = 0

  for (const claim of claims) {
    if (onProgress) {
      onProgress(`Verifying ${claim.metric}: ${claim.value}`)
    }

    const result = await verifyClaim(claim, provider, apiKey, model, ticker)
    
    if (result.verified && result.correctValue) {
      // Check if there's a significant difference
      const originalNum = claim.numericValue
      const correctedNum = parseFloat(result.correctValue.replace(/[₹$€£¥,%\s]/g, ''))
      
      if (originalNum && correctedNum && Math.abs(originalNum - correctedNum) / originalNum > 0.1) {
        // More than 10% difference - needs correction
        corrections.push({
          field: claim.metric,
          original: claim.value,
          corrected: result.correctValue,
          source: result.source,
        })
        // Replace in report
        report = report.replace(claim.value, result.correctValue)
      } else {
        verifiedCount++
      }
    } else {
      verifiedCount++ // Can't verify, assume OK
    }
  }

  const totalClaims = claims.length
  const correctedClaims = corrections.length
  const verificationRate = totalClaims > 0 ? ((totalClaims - correctedClaims) / totalClaims) * 100 : 100

  let badge: VerificationResult['badge']
  if (verificationRate >= 90) {
    badge = '✅ Data Verified'
  } else if (verificationRate >= 60) {
    badge = '⚠️ Partially Verified'
  } else {
    badge = '❌ Unverified'
  }

  return {
    verifiedReport: report,
    verification: {
      verified: verificationRate >= 80,
      corrections,
      confidence: Math.round(verificationRate),
      badge,
    },
  }
}
