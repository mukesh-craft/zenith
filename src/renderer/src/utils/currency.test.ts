import { describe, it, expect } from 'vitest'
import { getCurrencySymbol } from './currency'

describe('getCurrencySymbol', () => {
  it('maps major currencies to their symbols', () => {
    expect(getCurrencySymbol('INR')).toBe('₹')
    expect(getCurrencySymbol('EUR')).toBe('€')
    expect(getCurrencySymbol('GBP')).toBe('£')
    expect(getCurrencySymbol('JPY')).toBe('¥')
    expect(getCurrencySymbol('CNY')).toBe('¥')
    expect(getCurrencySymbol('HKD')).toBe('HK$')
    expect(getCurrencySymbol('KRW')).toBe('₩')
    expect(getCurrencySymbol('SGD')).toBe('S$')
    expect(getCurrencySymbol('AUD')).toBe('A$')
    expect(getCurrencySymbol('CAD')).toBe('C$')
    expect(getCurrencySymbol('CHF')).toBe('CHF')
    expect(getCurrencySymbol('USD')).toBe('$')
  })
  it('defaults to $ for missing/unknown currencies', () => {
    expect(getCurrencySymbol(undefined)).toBe('$')
    expect(getCurrencySymbol(null)).toBe('$')
    expect(getCurrencySymbol('XXX')).toBe('$')
  })
  it('resolves currency pairs by their quote currency', () => {
    expect(getCurrencySymbol('USDINR=X')).toBe('₹')
    expect(getCurrencySymbol('EURUSD=X')).toBe('$')
    expect(getCurrencySymbol('USDJPY=X')).toBe('¥')
    expect(getCurrencySymbol('EURINR=X')).toBe('₹')
  })
})
