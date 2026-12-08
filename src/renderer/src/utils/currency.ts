// Currency code -> display symbol, shared by Market/StockDetail/Portfolio.
// Yahoo quotes carry a proper ISO currency (INR, EUR, JPY, KRW, ...); the
// selected index/stock must be priced in its own currency, never assumed $.
const SYMBOLS: Record<string, string> = {
  USD: '$',
  INR: '₹',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
  CNY: '¥',
  HKD: 'HK$',
  KRW: '₩',
  SGD: 'S$',
  AUD: 'A$',
  CAD: 'C$',
  NZD: 'NZ$',
  CHF: 'CHF',
}

export function getCurrencySymbol(currency?: string | null): string {
  if (!currency) return '$'
  const c = currency.toUpperCase()
  if (SYMBOLS[c]) return SYMBOLS[c]
  // Currency-pair symbols like USDINR=X / EURUSD=X are quoted in the second
  // currency (USDINR -> INR ₹, EURUSD -> USD $, USDJPY -> JPY ¥).
  if (c.endsWith('=X') && c.length >= 8) {
    const quote = c.slice(3, -2)
    if (SYMBOLS[quote]) return SYMBOLS[quote]
  }
  if (c.includes('INR')) return '₹'
  return '$'
}
