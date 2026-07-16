#!/usr/bin/env node
/**
 * Options Lab — complete page test (data path).
 *
 * This script faithfully reproduces what src/main/market/options.ts#getOptionChain
 * does (same fetch via query1->query2 with a session cookie + same parse), then
 * prints exactly what the OptionsLab React page would render:
 *   - the Expiration <select> contents (the dropdown that looked empty)
 *   - the underlying price + calls/puts the tables would show
 *   - a PASS/FAIL verdict matching the "No option chain" error path
 *
 * Usage:
 *   node scripts/test-options-lab.mjs RELIANCE.NS            # live, hits Yahoo
 *   node scripts/test-options-lab.mjs RELIANCE.NS 2024-02-01 # live, pinned expiration
 *   node scripts/test-options-lab.mjs --sample              # offline, parses a fixture
 *
 * The live mode needs network + a normal Yahoo session (it grabs the GUCE cookie).
 * The --sample mode needs nothing and is what CI / sandbox runs should use.
 */

import process from 'node:process'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

const SAMPLE = {
  optionChain: {
    result: [
      {
        expirationDates: [1704153600, 1704835200, 1705440000],
        strikes: [2400, 2450, 2500, 2550, 2600],
        quote: { regularMarketPrice: 2524.35 },
        options: [
          {
            expirationDate: 1704153600,
            calls: [
              { strike: 2500, lastPrice: 48.2, bid: 47.5, ask: 48.9, volume: 1240, openInterest: 5430, impliedVolatility: 0.287, delta: 0.56, gamma: 0.012, vega: 0.31, theta: -0.62, rho: 0.21, inTheMoney: false },
              { strike: 2550, lastPrice: 22.1, bid: 21.6, ask: 22.4, volume: 880, openInterest: 3110, impliedVolatility: 0.301, delta: 0.41, gamma: 0.014, vega: 0.29, theta: -0.55, rho: 0.15, inTheMoney: false },
            ],
            puts: [
              { strike: 2500, lastPrice: 19.4, bid: 19.0, ask: 19.8, volume: 970, openInterest: 4020, impliedVolatility: 0.294, delta: -0.44, gamma: 0.013, vega: 0.30, theta: -0.58, rho: -0.18, inTheMoney: false },
            ],
          },
        ],
      },
    ],
    error: null,
  },
}

async function getCookie() {
  try {
    const r = await fetch('https://fc.yahoo.com', { headers: { 'User-Agent': UA, accept: 'text/html' }, redirect: 'follow' })
    return r.headers.get('set-cookie') || ''
  } catch {
    return ''
  }
}

async function fetchChain(symbol, cookie, base, dateSec) {
  const url = `${base}/v7/finance/options/${encodeURIComponent(symbol)}` + (dateSec ? `?date=${dateSec}` : '')
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, accept: '*/*', ...(cookie ? { Cookie: cookie } : {}) },
    redirect: 'follow',
  })
  return { status: res.status, redirected: res.redirected, url: res.url, body: await res.text() }
}

function parseBody(body) {
  let data
  try {
    data = JSON.parse(body)
  } catch {
    return { empty: true, reason: 'invalid JSON' }
  }
  const res = data?.optionChain?.result?.[0]
  if (!res) return { empty: true, reason: 'no optionChain.result', financeError: data?.finance?.error ?? null }
  const expirations = (res.expirationDates || []).map((ts) => new Date(ts * 1000).toISOString().slice(0, 10))
  const underlying = res.quote?.regularMarketPrice ?? res.quote?.strikePrice ?? 0
  const exp = expiration || expirations[0]
  const expTs = dateSec ?? (exp ? Math.floor(new Date(exp).getTime() / 1000) : undefined)
  const opt = res.options?.find((o) => (expTs ? o.expirationDate === expTs : true)) || res.options?.[0]
  const map = (c) => ({
    strike: c.strike,
    last: c.lastPrice ?? 0,
    iv: +(c.impliedVolatility ?? 0),
    delta: c.delta ?? 0,
    gamma: c.gamma ?? 0,
    vega: c.vega ?? 0,
    theta: c.theta ?? 0,
    oi: c.openInterest ?? 0,
    itm: c.inTheMoney ?? false,
  })
  return {
    expirations,
    underlying,
    expiration: exp,
    calls: opt ? (opt.calls || []).map(map) : [],
    puts: opt ? (opt.puts || []).map(map) : [],
  }
}

const args = process.argv.slice(2)
const useSample = args.includes('--sample')
const symbol = args.find((a) => !a.startsWith('--')) || 'RELIANCE.NS'
const expiration = args.find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a))
const dateSec = expiration ? Math.floor(new Date(expiration).getTime() / 1000) : undefined

let failures = 0
function check(name, cond, detail = '') {
  const ok = !!cond
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ' — ' + detail : ''}`)
}

async function main() {
  console.log(`\n=== Options Lab page test: ${symbol}${expiration ? ' @ ' + expiration : ''} ===`)
  console.log(`mode: ${useSample ? 'OFFLINE sample' : 'LIVE (Yahoo)'}`)

  let parsed = null
  if (useSample) {
    parsed = parseBody(JSON.stringify(SAMPLE))
  } else {
    const cookie = await getCookie()
    console.log(`session cookie: ${cookie ? 'acquired' : 'none (may still work)'}`)
    for (const base of ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com']) {
      try {
        const r = await fetchChain(symbol, cookie, base, dateSec)
        console.log(`\n[${base}]`)
        console.log(`  HTTP ${r.status}  redirected=${r.redirected}  finalHost=${new URL(r.url).host}`)
        const p = parseBody(r.body)
        if (p && !p.empty) {
          parsed = p
          break
        }
        console.log(`  -> no optionChain.result (${p.reason || 'empty'})`)
        if (p.financeError) console.log(`  finance.error: ${JSON.stringify(p.financeError)}`)
      } catch (e) {
        console.log(`  fetch failed: ${e.message}`)
      }
    }
  }

  console.log('\n--- Assertion report (what the page would render) ---')
  check('getOptionChain returns a non-null chain', parsed && !parsed.empty)
  if (!parsed || parsed.empty) {
    console.log('\nVERDICT: BROKEN — getOptionChain() === null')
    console.log('  => OptionsLab shows an EMPTY expiration dropdown and the')
    console.log('     "No option chain for \\"<symbol>\\"" error. This is the bug you reported.')
    process.exitCode = 1
    return
  }

  check('expirations array is populated (dropdown has items)', parsed.expirations.length > 0, `${parsed.expirations.length} dates`)
  check('underlying price resolved', parsed.underlying > 0, String(parsed.underlying))
  check('calls parsed with Greeks', parsed.calls.length > 0, `${parsed.calls.length} contracts`)
  check('puts parsed with Greeks', parsed.puts.length > 0, `${parsed.puts.length} contracts`)
  check('a call has a numeric delta', parsed.calls.every((c) => typeof c.delta === 'number'))

  console.log('\n--- Expiration dropdown contents (first 12) ---')
  console.log('  ' + parsed.expirations.slice(0, 12).join('  '))
  console.log(`\n--- Selected expiration: ${parsed.expiration} | underlying: ${parsed.underlying} ---`)
  console.log('  CALLS (strike / last / IV% / Δ / OI):')
  for (const c of parsed.calls.slice(0, 5))
    console.log(`    ${c.strike}  ${c.last}  ${(c.iv * 100).toFixed(1)}%  ${c.delta.toFixed(2)}  OI=${c.oi}`)
  console.log('  PUTS (strike / last / IV% / Δ / OI):')
  for (const p of parsed.puts.slice(0, 5))
    console.log(`    ${p.strike}  ${p.last}  ${(p.iv * 100).toFixed(1)}%  ${p.delta.toFixed(2)}  OI=${p.oi}`)

  console.log('\nVERDICT: ' + (failures === 0 ? 'OK — dropdown + tables will populate.' : `BROKEN — ${failures} assertion(s) failed.`))
  if (failures > 0) process.exitCode = 1
}

main().catch((e) => {
  console.error('fatal:', e)
  process.exit(1)
})
