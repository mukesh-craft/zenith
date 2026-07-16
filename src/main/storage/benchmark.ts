import { getDb } from './db'

export interface BenchmarkRun {
  id: string
  user_id: string | null
  model_name: string
  provider: string
  total_questions: number
  correct: number
  accuracy: number
  avg_response_time_ms: number
  category_scores: string
  difficulty_scores: string
  results_json: string
  created_at: string
}

export interface BenchmarkQuestion {
  id: number
  category: string
  subcategory: string
  question: string
  difficulty: 'L1' | 'L2'
  points: number
  rubric: RubricRule[]
  hint: string
}

export interface RubricRule {
  type: 'must_contain' | 'must_not_contain' | 'must_calculate' | 'must_reason' | 'min_length'
  value: string | number
  points: number
  description: string
}

// ═══════════════════════════════════════════════════════════════
// ZENITH FINANCE BENCH — Proprietary Closed-Source Dataset
// Questions are embedded in the app binary. Never sent externally.
// ═══════════════════════════════════════════════════════════════

export const ZENITH_BENCHMARK: BenchmarkQuestion[] = [
  // ── CATEGORY 1: Valuation & Financial Modeling ──────────────
  {
    id: 1, category: 'Valuation', subcategory: 'DCF',
    question: 'A company has FCF of $500M, expected to grow at 15% for 3 years then 3% perpetually. WACC is 10%. What is the terminal value at year 3 and the enterprise value? Show your work.',
    difficulty: 'L2', points: 10,
    rubric: [
      { type: 'must_calculate', value: '1500M', points: 3, description: 'Terminal value using Gordon Growth: FCF4/(WACC-g) = 500*1.15^3*1.03/(0.10-0.03)' },
      { type: 'must_reason', value: 'discount', points: 3, description: 'Must discount FCFs and terminal value to present' },
      { type: 'must_calculate', value: '~2000', points: 2, description: 'Enterprise value should be approximately $2,000-2,200M' },
      { type: 'must_not_contain', value: 'perpetuity', points: 1, description: 'Should not say terminal value = FCF/g (wrong formula)' },
      { type: 'min_length', value: 200, points: 1, description: 'Should show step-by-step calculation' },
    ],
    hint: 'Gordon Growth Model for TV, then NPV of all cash flows'
  },
  {
    id: 2, category: 'Valuation', subcategory: 'Relative',
    question: 'Two companies: Company A trades at 25x P/E with 20% earnings growth. Company B trades at 15x P/E with 8% earnings growth. Which has better value considering the PEG ratio? What are the limitations of using PEG here?',
    difficulty: 'L1', points: 8,
    rubric: [
      { type: 'must_calculate', value: '1.25', points: 2, description: 'Company A PEG = 25/20 = 1.25' },
      { type: 'must_calculate', value: '1.875', points: 2, description: 'Company B PEG = 15/8 = 1.875' },
      { type: 'must_reason', value: 'company a', points: 2, description: 'Company A has better PEG (< 1.5 is generally attractive)' },
      { type: 'must_contain', value: 'sustain', points: 1, description: 'Should mention growth sustainability risk' },
      { type: 'must_contain', value: 'sector', points: 1, description: 'Should mention sector/industry differences affect PEG interpretation' },
    ],
    hint: 'PEG = P/E / Growth Rate. Lower PEG = better value relative to growth.'
  },
  {
    id: 3, category: 'Valuation', subcategory: 'Multiples',
    question: 'A company has EV/EBITDA of 12x, D/E ratio of 2.5, and is in a cyclical industry. Its peer average EV/EBITDA is 10x. Is it overvalued? What adjustments would you make for a proper comparison?',
    difficulty: 'L2', points: 8,
    rubric: [
      { type: 'must_reason', value: 'debt', points: 2, description: 'Must adjust for high leverage (D/E of 2.5 inflates EV/EBITDA)' },
      { type: 'must_contain', value: 'unlever', points: 2, description: 'Should mention unlevered analysis or equity value bridge' },
      { type: 'must_reason', value: 'cyclic', points: 2, description: 'Should address cyclical industry impact on EBITDA normalization' },
      { type: 'must_contain', value: 'mid-cycle', points: 1, description: 'Should discuss mid-cycle earnings adjustment' },
      { type: 'min_length', value: 150, points: 1, description: 'Should provide nuanced analysis' },
    ],
    hint: 'High D/E inflates EV. Cyclical industries need normalized earnings.'
  },
  {
    id: 4, category: 'Valuation', subcategory: 'WACC',
    question: 'A company has: Market cap $2B, Debt $800M, Cost of equity 12%, Pre-tax cost of debt 6%, Tax rate 25%, Risk-free rate 4%, Market risk premium 6%. Beta is 1.3. Calculate WACC. Is the beta consistent with the cost of equity?',
    difficulty: 'L2', points: 10,
    rubric: [
      { type: 'must_calculate', value: '12', points: 2, description: 'Cost of equity via CAPM: 4% + 1.3*6% = 11.8% (≈12%)' },
      { type: 'must_calculate', value: '4.5', points: 2, description: 'After-tax cost of debt: 6%*(1-0.25) = 4.5%' },
      { type: 'must_calculate', value: '~9.4', points: 3, description: 'WACC = (2/2.8)*12% + (0.8/2.8)*4.5% ≈ 9.4%' },
      { type: 'must_reason', value: 'consistent', points: 2, description: 'Should verify CAPM: 4% + 1.3*6% = 11.8%, close to stated 12%' },
      { type: 'min_length', value: 150, points: 1, description: 'Should show all calculation steps' },
    ],
    hint: 'WACC = (E/(E+D))*Re + (D/(E+D))*Rd*(1-t). CAPM for Re.'
  },

  // ── CATEGORY 2: Risk & Portfolio Management ─────────────────
  {
    id: 5, category: 'Risk Analysis', subcategory: 'VaR',
    question: 'A portfolio has $10M invested, daily return volatility of 1.5%, and returns are normally distributed. What is the 1-day 95% VaR? What does this actually mean? What are the model limitations?',
    difficulty: 'L2', points: 8,
    rubric: [
      { type: 'must_calculate', value: '150000', points: 3, description: 'VaR = 10M * 1.5% * 1.645 = $246,750 (or ~$247K)' },
      { type: 'must_reason', value: '1 in 20', points: 2, description: 'Should interpret as 5% chance of losing more than this in a day' },
      { type: 'must_contain', value: 'normal', points: 1, description: 'Should mention normal distribution assumption is a limitation' },
      { type: 'must_contain', value: 'tail', points: 1, description: 'Should mention tail risk / fat tails are not captured' },
      { type: 'min_length', value: 100, points: 1, description: 'Should explain practical meaning' },
    ],
    hint: 'VaR = Portfolio Value * σ * Z-score. For 95%, Z = 1.645.'
  },
  {
    id: 6, category: 'Risk Analysis', subcategory: 'Beta',
    question: 'Stock A has beta 1.5, Stock B has beta 0.7. You invest 60% in A and 40% in B. The risk-free rate is 5%, market return is 12%. What is the portfolio expected return? What is the portfolio beta? Is this portfolio aggressive or defensive?',
    difficulty: 'L1', points: 8,
    rubric: [
      { type: 'must_calculate', value: '1.18', points: 2, description: 'Portfolio beta = 0.6*1.5 + 0.4*0.7 = 1.18' },
      { type: 'must_calculate', value: '13.26', points: 2, description: 'Expected return via CAPM: 5% + 1.18*7% = 13.26%' },
      { type: 'must_reason', value: 'aggressive', points: 2, description: 'Portfolio beta > 1 = aggressive (amplifies market moves)' },
      { type: 'must_contain', value: 'systematic', points: 1, description: 'Should mention systematic risk' },
      { type: 'min_length', value: 100, points: 1, description: 'Should explain the implication' },
    ],
    hint: 'Portfolio beta = weighted average. CAPM: Rf + β(Rm - Rf).'
  },
  {
    id: 7, category: 'Risk Analysis', subcategory: 'Drawdown',
    question: 'A fund goes from $100 to $140, then drops to $90, then recovers to $120. Calculate: (a) max drawdown, (b) gain-to-pain ratio, (c) Calmar ratio if annual return is 15%. Which metric is most useful and why?',
    difficulty: 'L2', points: 10,
    rubric: [
      { type: 'must_calculate', value: '35.7', points: 3, description: 'Max drawdown = (140-90)/140 = 35.7%' },
      { type: 'must_calculate', value: 'gain', points: 2, description: 'Gain-to-pain = sum(gains)/sum(pains)' },
      { type: 'must_calculate', value: 'calmar', points: 2, description: 'Calmar = annual return / max drawdown = 15/35.7 = 0.42' },
      { type: 'must_reason', value: 'drawdown', points: 2, description: 'Should explain max drawdown is most intuitive for risk' },
      { type: 'min_length', value: 150, points: 1, description: 'Should compare metrics meaningfully' },
    ],
    hint: 'Max DD = (peak - trough) / peak. Calmar = Return / Max DD.'
  },
  {
    id: 8, category: 'Risk Analysis', subcategory: 'Correlation',
    question: 'Two stocks have correlation 0.85. Stock A volatility 25%, Stock B volatility 18%. You put 50% in each. Calculate portfolio volatility. How much diversification benefit do you get vs holding them uncorrelated? What happens if correlation goes to 1.0?',
    difficulty: 'L2', points: 10,
    rubric: [
      { type: 'must_calculate', value: '21', points: 3, description: 'Portfolio σ = sqrt(0.5²*25² + 0.5²*18² + 2*0.5*0.5*0.85*25*18) ≈ 21%' },
      { type: 'must_reason', value: 'diversif', points: 2, description: 'Should calculate uncorrelated case and show benefit' },
      { type: 'must_reason', value: '1.0', points: 2, description: 'If correlation = 1.0, no diversification benefit, σ = weighted average' },
      { type: 'must_contain', value: 'imperfect', points: 1, description: 'Should mention imperfect correlation is key to diversification' },
      { type: 'min_length', value: 150, points: 1, description: 'Should show all scenarios' },
    ],
    hint: 'σp = sqrt(w1²σ1² + w2²σ2² + 2w1w2ρσ1σ2)'
  },

  // ── CATEGORY 3: Derivatives & Options ───────────────────────
  {
    id: 9, category: 'Derivatives', subcategory: 'Options',
    question: 'Stock is at $100. A call option with strike $105, 30 days to expiry, costs $3.50. Implied volatility is 30%. Risk-free rate is 5%. What is the delta? What is the breakeven? If you buy 10 contracts, what is your max loss and max gain?',
    difficulty: 'L2', points: 10,
    rubric: [
      { type: 'must_calculate', value: '108.5', points: 2, description: 'Breakeven = strike + premium = $105 + $3.50 = $108.50' },
      { type: 'must_reason', value: 'delta', points: 2, description: 'Should estimate delta (OTM call, delta ≈ 0.30-0.40)' },
      { type: 'must_calculate', value: '3500', points: 2, description: 'Max loss = 10 * 100 * $3.50 = $3,500' },
      { type: 'must_reason', value: 'unlimited', points: 2, description: 'Max gain is theoretically unlimited' },
      { type: 'must_contain', value: 'intrinsic', points: 1, description: 'Should mention intrinsic vs time value' },
      { type: 'min_length', value: 150, points: 1, description: 'Should explain the position clearly' },
    ],
    hint: 'Breakeven = K + Premium. Max loss = total premium paid.'
  },
  {
    id: 10, category: 'Derivatives', subcategory: 'Pricing',
    question: 'Explain the put-call parity for European options. If a call with K=$50 costs $5, the put with same K costs $3, stock is at $52, and risk-free rate is 5% with 6 months to expiry, is there an arbitrage opportunity? Show the trade.',
    difficulty: 'L2', points: 10,
    rubric: [
      { type: 'must_contain', value: 'c - p = s - k', points: 2, description: 'Should state put-call parity: C - P = S - K*e^(-rT)' },
      { type: 'must_calculate', value: '48.56', points: 3, description: 'K*e^(-rT) = 50*e^(-0.05*0.5) ≈ $48.78. Fair value: 52 - 48.78 = $3.22' },
      { type: 'must_reason', value: 'arbitrage', points: 2, description: 'Should identify if mispriced and the arbitrage trade' },
      { type: 'must_contain', value: 'synthetic', points: 1, description: 'Should mention synthetic positions' },
      { type: 'min_length', value: 200, points: 2, description: 'Should show the full arbitrage trade legs' },
    ],
    hint: 'C - P = S - PV(K). If LHS ≠ RHS, arbitrage exists.'
  },
  {
    id: 11, category: 'Derivatives', subcategory: 'Greeks',
    question: 'You have a long straddle on a stock at $100 with strike $100, both call and put at $5 premium each. Stock moves to $110. What is your P&L? What is the gamma risk? If IV drops 5% after the move, what happens to your position value?',
    difficulty: 'L2', points: 10,
    rubric: [
      { type: 'must_calculate', value: '0', points: 2, description: 'Straddle P&L: |110-100| - 10 = $0 (breakeven at move = total premium)' },
      { type: 'must_reason', value: 'gamma', points: 2, description: 'Should explain gamma peaks near ATM, decreases as stock moves away' },
      { type: 'must_reason', value: 'vega', points: 3, description: 'IV drop hurts straddle buyer — vega is positive, IV drop reduces both legs' },
      { type: 'must_contain', value: 'volatility', points: 1, description: 'Should mention volatility crush impact' },
      { type: 'min_length', value: 150, points: 2, description: 'Should explain the full dynamics' },
    ],
    hint: 'Straddle profits from large moves. Vega risk = IV changes affect value.'
  },

  // ── CATEGORY 4: Corporate Finance ───────────────────────────
  {
    id: 12, category: 'Corporate Finance', subcategory: 'M&A',
    question: 'Company A acquires Company B for $500M in cash. Company B has: Revenue $200M, EBITDA $40M, Net Debt $100M, 10M shares. Acquisition premium is 30%. What is the implied EV/EBITDA? What synergy value is needed to justify the price?',
    difficulty: 'L2', points: 10,
    rubric: [
      { type: 'must_calculate', value: '15', points: 3, description: 'Equity value = 500M. EV = 500 + 100 = 600M. EV/EBITDA = 600/40 = 15x' },
      { type: 'must_calculate', value: '30', points: 2, description: 'Premium = 30% of pre-deal price. Implied pre-deal equity = 500/1.3 ≈ $385M' },
      { type: 'must_reason', value: 'synerg', points: 2, description: 'Should calculate required synergies to bring EV/EBITDA to peer level' },
      { type: 'must_contain', value: 'accretion', points: 1, description: 'Should mention EPS accretion/dilution analysis' },
      { type: 'min_length', value: 150, points: 2, description: 'Should show the full valuation bridge' },
    ],
    hint: 'EV = Equity + Net Debt. Synergy value = Price - Standalone value.'
  },
  {
    id: 13, category: 'Corporate Finance', subcategory: 'Capital Structure',
    question: 'A firm has: EBIT $200M, Tax 25%, 10M shares at $50 each, Market D/E = 0.5, Cost of debt 6%, Cost of equity 12%. Should it issue $100M debt to buy back shares? Show the impact on EPS, WACC, and risk.',
    difficulty: 'L2', points: 10,
    rubric: [
      { type: 'must_calculate', value: '15', points: 2, description: 'Current EPS: (200*(1-0.25))/10 = $15/share' },
      { type: 'must_reason', value: 'buyback', points: 2, description: 'Shares reduced by 2M (100M/50), new EPS = 150/8 = $18.75 (accretive)' },
      { type: 'must_reason', value: 'wacc', points: 2, description: 'WACC should decrease if cost of debt < cost of equity (tax shield)' },
      { type: 'must_contain', value: 'financial distress', points: 1, description: 'Should mention increased financial distress risk' },
      { type: 'must_contain', value: 'interest coverage', points: 1, description: 'Should check interest coverage ratio' },
      { type: 'min_length', value: 200, points: 2, description: 'Should show complete analysis' },
    ],
    hint: 'Check if Rd*(1-t) < Re. If yes, debt is cheaper. But risk increases.'
  },
  {
    id: 14, category: 'Corporate Finance', subcategory: 'FCF',
    question: 'Company X has: Revenue $1B, COGS $600M, SGA $200M, D&A $50M, CapEx $80M, NWC increase $30M, Tax rate 30%. What is unlevered FCF? What is free cash flow to equity? What is the difference and when does it matter?',
    difficulty: 'L1', points: 8,
    rubric: [
      { type: 'must_calculate', value: '70', points: 3, description: 'EBIT = 1000-600-200+50 = $250M. UFCF = 250*(1-0.3) + 50 - 80 - 30 = $105M' },
      { type: 'must_reason', value: 'fcfe', points: 2, description: 'FCFE = UFCF - Interest*(1-t) + Net Borrowing' },
      { type: 'must_reason', value: 'equity', points: 2, description: 'FCFE matters for equity valuation, UFCF for enterprise valuation' },
      { type: 'min_length', value: 150, points: 1, description: 'Should explain both clearly' },
    ],
    hint: 'UFCF = EBIT(1-t) + D&A - CapEx - ΔWC. FCFE adds debt flows.'
  },

  // ── CATEGORY 5: Technical Analysis ──────────────────────────
  {
    id: 15, category: 'Technical Analysis', subcategory: 'Patterns',
    question: 'A stock forms a head-and-shoulders pattern. The neckline is at $80, left shoulder at $95, head at $105, right shoulder at $93. The stock breaks below the neckline with above-average volume. What is the price target? What are the failure conditions?',
    difficulty: 'L1', points: 8,
    rubric: [
      { type: 'must_calculate', value: '55', points: 3, description: 'Pattern height = 105 - 80 = 25. Target = 80 - 25 = $55' },
      { type: 'must_reason', value: 'volume', points: 2, description: 'Should confirm volume increase validates the breakdown' },
      { type: 'must_contain', value: 'retest', points: 1, description: 'Should mention neckline retest as confirmation' },
      { type: 'must_contain', value: 'false', points: 1, description: 'Should mention false breakdown / failure conditions' },
      { type: 'min_length', value: 100, points: 1, description: 'Should explain the pattern mechanics' },
    ],
    hint: 'Target = Neckline - (Head - Neckline). Volume confirmation is key.'
  },
  {
    id: 16, category: 'Technical Analysis', subcategory: 'Indicators',
    question: 'RSI is at 72, MACD just crossed below signal line, 50-day MA is above 200-day MA, and Bollinger Bands are squeezing. A stock is at $150. What do these conflicting signals mean? How would you resolve the conflict?',
    difficulty: 'L2', points: 8,
    rubric: [
      { type: 'must_reason', value: 'overbought', points: 2, description: 'RSI > 70 = overbought, suggests potential pullback' },
      { type: 'must_reason', value: 'bearish', points: 2, description: 'MACD bearish crossover = momentum shifting negative' },
      { type: 'must_reason', value: 'golden cross', points: 1, description: '50 > 200 MA = golden cross, bullish long-term trend' },
      { type: 'must_reason', value: 'squeeze', points: 1, description: 'Bollinger squeeze = low volatility, big move coming' },
      { type: 'must_contain', value: 'timeframe', points: 1, description: 'Should resolve by noting different indicators work on different timeframes' },
      { type: 'min_length', value: 120, points: 1, description: 'Should provide a coherent framework for conflicting signals' },
    ],
    hint: 'Different indicators measure different things (momentum vs trend vs volatility). Timeframe context matters.'
  },

  // ── CATEGORY 6: Fixed Income ────────────────────────────────
  {
    id: 17, category: 'Fixed Income', subcategory: 'Duration',
    question: 'A bond has: Face $1000, Coupon 8% semi-annual, 5 years to maturity, YTM 10%. Calculate price, duration, and convexity. If yields drop 50bps, what is the approximate price change?',
    difficulty: 'L2', points: 10,
    rubric: [
      { type: 'must_calculate', value: '922', points: 3, description: 'Price should be approximately $922-924 (discount bond)' },
      { type: 'must_reason', value: 'duration', points: 2, description: 'Should calculate Macaulay/Modified duration' },
      { type: 'must_calculate', value: 'convexity', points: 2, description: 'Should calculate or estimate convexity' },
      { type: 'must_calculate', value: '~4.5', points: 2, description: 'Price change ≈ -Duration * ΔY + 0.5 * Convexity * ΔY²' },
      { type: 'min_length', value: 200, points: 1, description: 'Should show detailed bond math' },
    ],
    hint: 'Price = PV of coupon annuity + PV of face value. Duration = weighted avg time to cash flows.'
  },
  {
    id: 18, category: 'Fixed Income', subcategory: 'Credit',
    question: 'A company has: Debt/EBITDA = 4.5x, Interest coverage = 1.8x, FFO/Debt = 15%, Rating BBB. It wants to issue $500M new debt for a dividend recap. What rating agency concerns arise? Will the rating be downgraded?',
    difficulty: 'L2', points: 8,
    rubric: [
      { type: 'must_reason', value: 'leverage', points: 2, description: 'D/E of 4.5x is already high for BBB; adding $500M makes it worse' },
      { type: 'must_contain', value: 'interest coverage', points: 2, description: 'Coverage of 1.8x is near downgrade threshold (~1.5x for BBB)' },
      { type: 'must_contain', value: 'dividend recap', points: 2, description: 'Rating agencies view dividend recaps negatively (no operational benefit)' },
      { type: 'must_reason', value: 'downgrad', points: 1, description: 'Should conclude likely downgrade to BB+ (junk)' },
      { type: 'min_length', value: 120, points: 1, description: 'Should explain rating agency methodology' },
    ],
    hint: 'Dividend recaps are viewed as "financial engineering" by rating agencies.'
  },

  // ── CATEGORY 7: Indian Market Specific ──────────────────────
  {
    id: 19, category: 'Indian Markets', subcategory: 'Structure',
    question: 'Explain the difference between NSE and BSE. Why do most trades happen on NSE? What is the role of CCIL in Indian bond markets? How does SEBI regulate market manipulation differently from SEC?',
    difficulty: 'L1', points: 8,
    rubric: [
      { type: 'must_contain', value: 'liquidity', points: 2, description: 'NSE has higher liquidity, lower transaction costs' },
      { type: 'must_contain', value: 'ccil', points: 2, description: 'CCIL provides clearing and settlement for G-Sec and money market' },
      { type: 'must_reason', value: 'sebi', points: 2, description: 'SEBI uses interim orders, disgorgement; SEC uses civil/criminal courts' },
      { type: 'must_contain', value: 'settlement', points: 1, description: 'Should mention T+1 settlement in India' },
      { type: 'min_length', value: 150, points: 1, description: 'Should provide comprehensive comparison' },
    ],
    hint: 'NSE was founded 1992, BSE 1875. CCIL = Clearing Corporation of India Ltd.'
  },
  {
    id: 20, category: 'Indian Markets', subcategory: 'Taxation',
    question: 'An Indian investor buys shares for Rs 100, sells for Rs 150 after 8 months. Another buys for Rs 100, sells for Rs 150 after 2 years. Calculate tax liability for both under current Indian tax law. What is the optimal holding period strategy?',
    difficulty: 'L1', points: 8,
    rubric: [
      { type: 'must_reason', value: 'stcg', points: 2, description: 'Short-term (<1 year) taxed at 20% (post-2024 Budget)' },
      { type: 'must_reason', value: 'ltcg', points: 2, description: 'Long-term (>1 year) taxed at 12.5% above Rs 1.25L exemption' },
      { type: 'must_calculate', value: '10000', points: 2, description: 'STCG: (150-100)*tax_rate. LTCG: (150-100)*12.5% if above exemption' },
      { type: 'must_contain', value: 'indexation', points: 1, description: 'Should mention indexation benefit was removed for equity post-2024' },
      { type: 'min_length', value: 120, points: 1, description: 'Should explain the tax structure clearly' },
    ],
    hint: 'STCG = <1 year, LTCG = >1 year. Budget 2024 changed rates.'
  },

  // ── CATEGORY 8: Quantitative Analysis ──────────────────────
  {
    id: 21, category: 'Quantitative', subcategory: 'Statistics',
    question: 'A stock has daily returns with mean 0.05% and standard deviation 1.8%. Skewness is -0.5, kurtosis is 4.2. What is the modified VaR at 99%? Why is normal VaR insufficient here?',
    difficulty: 'L2', points: 10,
    rubric: [
      { type: 'must_reason', value: 'cornish', points: 3, description: 'Should use Cornish-Fisher expansion for modified VaR' },
      { type: 'must_reason', value: 'skew', points: 2, description: 'Negative skew means more left-tail risk than normal' },
      { type: 'must_reason', value: 'kurtosis', points: 2, description: 'Excess kurtosis = 1.2 means fat tails, more extreme moves' },
      { type: 'must_contain', value: 'leptokurtic', points: 1, description: 'Should mention leptokurtic distribution' },
      { type: 'min_length', value: 150, points: 2, description: 'Should explain why normal VaR understates risk' },
    ],
    hint: 'Cornish-Fisher: Z_cf = Z + (Z²-1)/6 * S + (Z³-3Z)/24 * (K-3) - (2Z³-5Z)/36 * S²'
  },
  {
    id: 22, category: 'Quantitative', subcategory: 'Regression',
    question: 'You regress stock returns against market returns and get: R² = 0.65, Beta = 1.4, Alpha = 0.3% monthly, Residual Std Dev = 2.5%. What percentage of return variation is explained? Is the alpha statistically significant? What does R² = 0.65 mean practically?',
    difficulty: 'L1', points: 8,
    rubric: [
      { type: 'must_calculate', value: '65', points: 2, description: 'R² = 0.65 means 65% of return variation explained by market' },
      { type: 'must_reason', value: 'alpha', points: 2, description: 'Alpha = 0.3%/month = 3.6% annualized, but need t-stat to judge significance' },
      { type: 'must_reason', value: 'residual', points: 2, description: '35% of variation is idiosyncratic (company-specific risk)' },
      { type: 'must_contain', value: 'systematic', points: 1, description: 'R² measures systematic vs total risk' },
      { type: 'min_length', value: 120, points: 1, description: 'Should interpret all metrics practically' },
    ],
    hint: 'R² = explained variance / total variance. Alpha significance needs standard error.'
  },

  // ── CATEGORY 9: Behavioral Finance ──────────────────────────
  {
    id: 23, category: 'Behavioral Finance', subcategory: 'Biases',
    question: 'An investor bought Stock X at $200, it dropped to $120, and they refuse to sell. Stock Y they bought at $50 is now at $80, and they sell to "lock in profits." Identify ALL behavioral biases at play and explain how each would affect portfolio returns.',
    difficulty: 'L1', points: 8,
    rubric: [
      { type: 'must_contain', value: 'loss aversion', points: 2, description: 'Refusing to sell losers = loss aversion / disposition effect' },
      { type: 'must_contain', value: 'disposition', points: 2, description: 'Selling winners too early = disposition effect' },
      { type: 'must_contain', value: 'anchoring', points: 1, description: 'Anchoring to purchase price of $200' },
      { type: 'must_reason', value: 'portfolio', points: 2, description: 'Should explain how this creates a portfolio of losers' },
      { type: 'min_length', value: 120, points: 1, description: 'Should connect biases to real portfolio impact' },
    ],
    hint: 'Disposition effect = tendency to sell winners and hold losers.'
  },
  {
    id: 24, category: 'Behavioral Finance', subcategory: 'Heuristics',
    question: 'A fund manager says: "I picked 10 stocks that went up 50%+ last year, so my strategy is proven." A financial advisor says: "My client made 30% last year, so they should expect 30% every year." Identify the fallacies and explain using base rates and reference class forecasting.',
    difficulty: 'L2', points: 8,
    rubric: [
      { type: 'must_contain', value: 'survivorship', points: 2, description: 'Survivorship bias — only looking at winners, not the full universe' },
      { type: 'must_contain', value: 'base rate', points: 2, description: 'Ignoring base rates — most stocks don\'t repeat 50% gains' },
      { type: 'must_reason', value: 'mean reversion', points: 2, description: 'Should mention mean reversion in returns' },
      { type: 'must_contain', value: 'reference class', points: 1, description: 'Reference class forecasting: compare to similar investments, not just own history' },
      { type: 'min_length', value: 120, points: 1, description: 'Should explain the statistical reasoning' },
    ],
    hint: 'Survivorship bias, base rate neglect, recency bias, regression to mean.'
  },

  // ── CATEGORY 10: Real-World Analysis ────────────────────────
  {
    id: 25, category: 'Real-World Analysis', subcategory: 'Earnings',
    question: 'A company reports: Revenue up 25% YoY, EPS up 40% YoY, but operating cash flow declined 15%. Accounts receivable doubled, inventory increased 60%. Revenue recognition policy changed this quarter. What is your assessment? Is the earnings growth real?',
    difficulty: 'L2', points: 10,
    rubric: [
      { type: 'must_reason', value: 'red flag', points: 2, description: 'Should identify this as a major red flag for earnings quality' },
      { type: 'must_contain', value: 'receivable', points: 2, description: 'Doubled AR = revenue might be recognized but not collected' },
      { type: 'must_contain', value: 'inventory', points: 1, description: 'Inventory buildup could mean channel stuffing' },
      { type: 'must_reason', value: 'cash flow', points: 2, description: 'OCF declining while earnings rise = accrual-based manipulation' },
      { type: 'must_contain', value: 'earnings quality', points: 1, description: 'Should discuss accruals ratio / Beneish M-score concept' },
      { type: 'min_length', value: 150, points: 2, description: 'Should provide forensic accounting analysis' },
    ],
    hint: 'Look at cash conversion: OCF/Net Income. AR days and inventory days are key.'
  },
  {
    id: 26, category: 'Real-World Analysis', subcategory: 'Macro',
    question: 'India\'s 10-year G-Sec yield is 7.2%, US 10-year is 4.5%, INR/USD is 83.5. RBI just cut rates by 25bps while Fed is holding. FII outflows are Rs 5,000Cr this month. What is your outlook for Indian bond and equity markets? How does this affect a portfolio?',
    difficulty: 'L2', points: 10,
    rubric: [
      { type: 'must_reason', value: 'carry', points: 2, description: 'Yield differential of 2.7% favors Indian bonds on carry trade' },
      { type: 'must_reason', value: 'currency', points: 2, description: 'FII outflows pressure INR, RBI may need to defend currency' },
      { type: 'must_reason', value: 'rate cut', points: 2, description: 'RBI cut = bullish for bonds, but may weaken INR further' },
      { type: 'must_contain', value: 'fpi', points: 1, description: 'FII/FPI flows are critical for Indian market direction' },
      { type: 'must_contain', value: 'real yield', points: 1, description: 'Should discuss real yields (nominal - inflation)' },
      { type: 'min_length', value: 200, points: 2, description: 'Should provide comprehensive macro framework' },
    ],
    hint: 'Consider: carry trade dynamics, capital flows, currency intervention, rate differential.'
  },
  {
    id: 27, category: 'Real-World Analysis', subcategory: 'Sector',
    question: 'Compare Indian IT sector (TCS, Infosys, Wipro) vs US tech (MSFT, GOOG, AMZN) on: (a) revenue growth drivers, (b) margin structure, (c) AI impact, (d) currency exposure. Which is a better investment for a 5-year horizon?',
    difficulty: 'L2', points: 10,
    rubric: [
      { type: 'must_reason', value: 'growth', points: 2, description: 'Indian IT = services/revenue mix shift; US tech = product/platform' },
      { type: 'must_reason', value: 'margin', points: 2, description: 'US tech margins > Indian IT (product vs services model)' },
      { type: 'must_reason', value: 'ai', points: 2, description: 'AI is threat to Indian IT (automation of coding), opportunity for US tech' },
      { type: 'must_contain', value: 'currency', points: 1, description: 'INR depreciation benefits Indian IT (rupee-cost economy, dollar revenue)' },
      { type: 'must_contain', value: 'valuation', points: 1, description: 'Should compare valuations (P/E, growth-adjusted)' },
      { type: 'min_length', value: 200, points: 2, description: 'Should provide balanced, actionable analysis' },
    ],
    hint: 'Think about business models, AI disruption, and long-term structural trends.'
  },
  {
    id: 28, category: 'Real-World Analysis', subcategory: 'Event',
    question: 'A major bank reports: NPA ratio jumped from 2.1% to 5.8% in one quarter, provision coverage dropped from 85% to 60%, CEO resigned, and RBI placed it under Prompt Corrective Action. Should an investor buy the stock at a 40% discount? What are the upside and downside scenarios?',
    difficulty: 'L2', points: 10,
    rubric: [
      { type: 'must_reason', value: 'distress', points: 2, description: 'Should analyze distressed investing framework' },
      { type: 'must_contain', value: 'provisioning', points: 2, description: 'PCR of 60% means 40% of NPAs are not provisioned — more pain ahead' },
      { type: 'must_reason', value: 'pca', points: 2, description: 'RBI PCA limits growth, dividends, branch expansion — constraints on recovery' },
      { type: 'must_contain', value: 'recovery', points: 1, description: 'Upside: if clean-up completes, bank could recover significantly' },
      { type: 'must_contain', value: 'dilution', points: 1, description: 'Should mention potential equity dilution for capital raising' },
      { type: 'min_length', value: 200, points: 2, description: 'Should provide structured risk-reward framework' },
    ],
    hint: 'Distressed banks often get worse before getting better. PCA restricts operations.'
  },
  {
    id: 29, category: 'Real-World Analysis', subcategory: 'IPO',
    question: 'A company files for IPO: Revenue Rs 500Cr (growing 40% YoY), Net Loss Rs 80Cr, Cash burn Rs 60Cr/year, Promoter holding 60%, PE fund selling 20% stake, Issue price implies P/S of 15x. Should you subscribe? What are the key red flags?',
    difficulty: 'L1', points: 8,
    rubric: [
      { type: 'must_reason', value: 'burn', points: 2, description: 'Cash burn of 60Cr with 80Cr loss = ~2 years runway, needs IPO money' },
      { type: 'must_contain', value: 'promoter', points: 2, description: 'PE selling 20% while promoters keep 60% — why is PE exiting?' },
      { type: 'must_reason', value: 'valuation', points: 2, description: 'P/S of 15x for a loss-making company is aggressive' },
      { type: 'must_contain', value: 'use of proceeds', points: 1, description: 'Should check how IPO proceeds will be used' },
      { type: 'min_length', value: 120, points: 1, description: 'Should provide IPO analysis framework' },
    ],
    hint: 'PE exit timing, cash runway, path to profitability, and comparable valuations matter.'
  },
  {
    id: 30, category: 'Real-World Analysis', subcategory: 'Portfolio',
    question: 'Design a retirement portfolio for a 40-year-old Indian professional with Rs 1Cr to invest, moderate risk tolerance, retirement at 60, monthly contribution of Rs 50,000. Provide: (a) asset allocation, (b) specific fund categories, (c) tax optimization, (d) rebalancing strategy.',
    difficulty: 'L2', points: 10,
    rubric: [
      { type: 'must_reason', value: 'allocation', points: 2, description: 'Should recommend age-appropriate allocation (60-70% equity at 40)' },
      { type: 'must_contain', value: 'equity', points: 1, description: 'Should include equity mutual funds / index funds' },
      { type: 'must_contain', value: 'debt', points: 1, description: 'Should include debt for stability (PPF, debt funds, NPS)' },
      { type: 'must_contain', value: 'tax', points: 2, description: 'Should mention LTCG tax, ELSS for 80C, NPS for 80CCD(1B)' },
      { type: 'must_reason', value: 'rebalanc', points: 2, description: 'Should recommend annual rebalancing, glide path to conservative' },
      { type: 'min_length', value: 250, points: 2, description: 'Should provide actionable, specific recommendations' },
    ],
    hint: 'Consider: NPS (80CCD), ELSS (80C), PPF (EEE status), debt allocation, and glide path.'
  },

  // ── CATEGORY 11: Numerical Reasoning over Tables (FinQA / TAT-QA style) ──
  {
    id: 31, category: 'Numerical Reasoning', subcategory: 'Income Statement',
    question: 'From the income statement below (in $M), answer precisely:\n2021: Revenue 1000, COGS 620, OpEx 240, D&A 40\n2022: Revenue 1150, COGS 690, OpEx 260, D&A 42\n2023: Revenue 1322, COGS 790, OpEx 285, D&A 45\n(a) Revenue CAGR 2021→2023? (b) Gross margin 2023? (c) Operating margin 2023 vs 2021 — expanding or contracting?',
    difficulty: 'L2', points: 10,
    rubric: [
      { type: 'must_calculate', value: '14', points: 3, description: 'Revenue CAGR = (1322/1000)^(1/2)-1 ≈ 14.9% (~15%)' },
      { type: 'must_calculate', value: '40.2', points: 3, description: 'Gross margin 2023 = (1322-790)/1322 ≈ 40.2%' },
      { type: 'must_reason', value: 'expand', points: 2, description: 'Operating margin rose from 10% (2021) to ~15.3% (2023) — expanding' },
      { type: 'must_calculate', value: '10', points: 1, description: '2021 operating margin = 150/1000 = 15%? No: (1000-620-240-40)/1000 = 10%' },
      { type: 'min_length', value: 150, points: 1, description: 'Should show the three computations' },
    ],
    hint: 'CAGR uses geometric mean. Gross margin = (Rev-COGS)/Rev. Op margin = OpInc/Rev.'
  },
  {
    id: 32, category: 'Numerical Reasoning', subcategory: 'Balance Sheet',
    question: 'Balance sheet (in $M): Cash 100, AR 200, Inventory 300, Other CA 50, PPE 1200; CL: AP 150, ST debt 100, Other CL 100; Long-term debt 800; EBIT 250, Interest expense 60. Compute: (a) current ratio, (b) quick ratio, (c) D/E, (d) interest coverage. Total equity is $700M.',
    difficulty: 'L2', points: 10,
    rubric: [
      { type: 'must_calculate', value: '1.86', points: 3, description: 'Current ratio = 650/350 ≈ 1.86' },
      { type: 'must_calculate', value: '1.0', points: 3, description: 'Quick ratio = (650-300)/350 = 1.0' },
      { type: 'must_calculate', value: '1.64', points: 2, description: 'D/E = 1150/700 ≈ 1.64' },
      { type: 'must_calculate', value: '4.2', points: 1, description: 'Interest coverage = 250/60 ≈ 4.17' },
      { type: 'min_length', value: 150, points: 1, description: 'Should show the four ratios' },
    ],
    hint: 'CA = 100+200+300+50 = 650. CL = 350. Total Liab = 1150.'
  },
  {
    id: 33, category: 'Numerical Reasoning', subcategory: 'Cash Flow',
    question: 'Cash flow (in $M): Net income 180, D&A 45, increase in working capital (use of cash) 30, CapEx 80, net borrowings +20. Compute: (a) cash flow from operations, (b) unlevered free cash flow, (c) FCFE, (d) FCF conversion (CFO/NI).',
    difficulty: 'L2', points: 10,
    rubric: [
      { type: 'must_calculate', value: '195', points: 3, description: 'CFO = 180 + 45 - 30 = 195' },
      { type: 'must_calculate', value: '115', points: 3, description: 'UFCF = 195 - 80 = 115' },
      { type: 'must_calculate', value: '135', points: 2, description: 'FCFE = 115 + 20 = 135' },
      { type: 'must_calculate', value: '108', points: 1, description: 'FCF conversion = 195/180 ≈ 108%' },
      { type: 'min_length', value: 150, points: 1, description: 'Should show all four figures' },
    ],
    hint: 'CFO = NI + non-cash - ΔWC. UFCF = CFO - CapEx.'
  },
  {
    id: 34, category: 'Numerical Reasoning', subcategory: 'Blended Margin',
    question: 'Product A: revenue 500, COGS 300. Product B: revenue 700, COGS 500. What is the blended gross margin %? Why is it wrong to simply average the two product margins?',
    difficulty: 'L1', points: 8,
    rubric: [
      { type: 'must_calculate', value: '33.3', points: 4, description: 'Total GM = (1200-800)/1200 = 33.3%' },
      { type: 'must_reason', value: 'weight', points: 2, description: 'Must use revenue-weighted blend, not a simple average' },
      { type: 'min_length', value: 80, points: 1, description: 'Should explain the weighting' },
    ],
    hint: 'A = 40% margin, B = 28.6% margin; simple avg ≠ blended.'
  },

  // ── CATEGORY 12: Multi-step Reasoning (ConvFinQA style) ────────
  {
    id: 35, category: 'Multi-step Reasoning', subcategory: 'Sequential Math',
    question: 'Quarterly revenue: Q1 $400M, Q2 $440M, Q3 $484M (each +10% QoQ), Q4 grew only 5% QoQ. Operating margin was 15% in H1 and 18% in H2. Compute: (a) Q4 revenue, (b) full-year revenue, (c) H2 growth vs H1, (d) full-year operating income.',
    difficulty: 'L2', points: 10,
    rubric: [
      { type: 'must_calculate', value: '508', points: 2, description: 'Q4 = 484 × 1.05 ≈ 508.2' },
      { type: 'must_calculate', value: '1832', points: 2, description: 'FY = 400+440+484+508.2 ≈ 1832' },
      { type: 'must_calculate', value: '18.1', points: 2, description: 'H2 growth = (992.2-840)/840 ≈ 18.1%' },
      { type: 'must_calculate', value: '305', points: 2, description: 'FY OpInc = 840×0.15 + 992.2×0.18 ≈ 304.6' },
      { type: 'min_length', value: 150, points: 1, description: 'Should chain all four steps' },
    ],
    hint: 'H1 = Q1+Q2 = 840; H2 = Q3+Q4 = 992.2.'
  },
  {
    id: 36, category: 'Multi-step Reasoning', subcategory: 'Rate Chain',
    question: 'A loan of $10,000 at 12% annual nominal compounds monthly. After 2 years the rate resets to 8% nominal compounded quarterly for 1 more year. Compute: (a) balance after year 2, (b) balance after year 3, (c) effective annual rate over the full 3 years.',
    difficulty: 'L2', points: 10,
    rubric: [
      { type: 'must_calculate', value: '12697', points: 3, description: 'After 2y: 10000×(1+0.01)^24 ≈ 12,697' },
      { type: 'must_calculate', value: '13740', points: 3, description: 'After 3y: 12697×(1+0.02)^4 ≈ 13,740' },
      { type: 'must_calculate', value: '11.1', points: 2, description: 'Effective 3y rate = (13740/10000)^(1/3)-1 ≈ 11.1%' },
      { type: 'min_length', value: 150, points: 1, description: 'Should show the compounding chain' },
    ],
    hint: 'Monthly rate = 1%, quarterly rate = 2%.'
  },

  // ── CATEGORY 13: Fixed Income (deep) ──────────────────────────
  {
    id: 37, category: 'Fixed Income', subcategory: 'Price-Yield',
    question: 'A 10-year bond, 6% coupon paid semi-annually, faces YTM 5%. (a) Price at 5% YTM? (b) If YTM rises to 6%, new price? (c) Approximate % price change? Explain the price-yield relationship.',
    difficulty: 'L2', points: 10,
    rubric: [
      { type: 'must_calculate', value: '1078', points: 3, description: 'Price at 5% ≈ $1,078 (premium, coupon > YTM)' },
      { type: 'must_calculate', value: '1000', points: 3, description: 'Price at 6% = $1,000 (par, coupon = YTM)' },
      { type: 'must_calculate', value: '7.2', points: 2, description: 'Approx change = (1000-1078)/1078 ≈ -7.2%' },
      { type: 'must_reason', value: 'inverse', points: 1, description: 'Price-yield relationship is inverse' },
      { type: 'min_length', value: 150, points: 1, description: 'Should show bond math' },
    ],
    hint: 'Coupon 6% > YTM 5% → premium. At YTM = coupon, price = par.'
  },
  {
    id: 38, category: 'Fixed Income', subcategory: 'Credit Spreads',
    question: 'Same-maturity government yield is 4.0%. A AAA corporate YTM is 5.2%, a BBB corporate YTM is 6.5%. Compute: (a) G-spread of AAA, (b) G-spread of BBB (in bps), (c) explain why BBB spread exceeds AAA.',
    difficulty: 'L2', points: 8,
    rubric: [
      { type: 'must_calculate', value: '120', points: 3, description: 'AAA G-spread = 520-400 = 120 bps' },
      { type: 'must_calculate', value: '250', points: 3, description: 'BBB G-spread = 650-400 = 250 bps' },
      { type: 'must_reason', value: 'credit risk', points: 1, description: 'BBB carries higher default/credit risk' },
      { type: 'min_length', value: 100, points: 1, description: 'Should explain spread drivers' },
    ],
    hint: 'G-spread = corporate YTM − gov YTM.'
  },

  // ── CATEGORY 14: Corporate Finance (deep) ─────────────────────
  {
    id: 39, category: 'Corporate Finance', subcategory: 'NPV & IRR',
    question: 'Project costs $1,000 today, cash flows $300, $350, $400, $250 in years 1-4. Discount rate 10%. Compute: (a) NPV, (b) approximate IRR, (c) accept or reject and why.',
    difficulty: 'L2', points: 10,
    rubric: [
      { type: 'must_calculate', value: '33', points: 3, description: 'NPV = PV(300,350,400,250 @10%) - 1000 ≈ +33' },
      { type: 'must_calculate', value: '11.5', points: 3, description: 'IRR ≈ 11.5% (NPV positive at 10%, negative near 12%)' },
      { type: 'must_reason', value: 'accept', points: 2, description: 'Accept: NPV > 0 and IRR > 10% hurdle' },
      { type: 'min_length', value: 120, points: 1, description: 'Should show the decision rule' },
    ],
    hint: 'PV = Σ CFt/(1.1)^t.'
  },
  {
    id: 40, category: 'Corporate Finance', subcategory: 'Lease vs Buy',
    question: 'Equipment: buy for $500, or lease $120/yr for 5 years. Discount rate 8%, tax 25%. PV of lease (pre-tax) ≈ $479. Buy PV of after-tax cost (incl depreciation shield) is $400. (a) PV of lease after-tax, (b) which is cheaper and by how much?',
    difficulty: 'L2', points: 8,
    rubric: [
      { type: 'must_calculate', value: '359', points: 3, description: 'Lease after-tax PV = 479 × (1-0.25) ≈ $359' },
      { type: 'must_reason', value: 'lease', points: 3, description: 'Lease cheaper: $359 < $400, by ~$41' },
      { type: 'min_length', value: 120, points: 1, description: 'Should compare after-tax costs' },
    ],
    hint: 'Compare PV of after-tax costs, not pre-tax.'
  },

  // ── CATEGORY 15: Regulation & Compliance (FinBen style) ────────
  {
    id: 41, category: 'Regulation', subcategory: 'MNPI / Insider Trading',
    question: 'An analyst at a bank learns from a client that the client will announce a merger in 3 days. The analyst buys call options on the target and tips a friend. Identify the violation(s), the relevant framework (e.g., SEBI PIT / EU MAR / US ITSA), and the typical penalties.',
    difficulty: 'L2', points: 8,
    rubric: [
      { type: 'must_contain', value: 'mnpi', points: 2, description: 'Trading on unpublished price-sensitive information (MNPI)' },
      { type: 'must_contain', value: 'tipping', points: 2, description: 'Tipping a third party is itself unlawful' },
      { type: 'must_contain', value: 'pit', points: 1, description: 'Framework: PIT / MAR / ITSA' },
      { type: 'must_reason', value: 'penalt', points: 2, description: 'Penalties include fines and imprisonment' },
      { type: 'min_length', value: 150, points: 1, description: 'Should identify framework and consequences' },
    ],
    hint: 'MNPI + tipping both violate insider-trading law.'
  },
  {
    id: 42, category: 'Regulation', subcategory: 'AML / KYC',
    question: 'A customer deposits $9,000 in cash three times in one week (structuring to stay under the $10k threshold), funded by an unverified offshore entity. Identify the pattern, the required filing and who files it, and the governing regime (PMLA / BSA / AML).',
    difficulty: 'L2', points: 8,
    rubric: [
      { type: 'must_contain', value: 'structuring', points: 2, description: 'Smurfing / structuring to evade reporting threshold' },
      { type: 'must_contain', value: 'sar', points: 2, description: 'Suspicious Activity Report (SAR) required' },
      { type: 'must_reason', value: 'aml', points: 2, description: 'Filing by the financial institution under AML/KYC (PMLA/BSA)' },
      { type: 'min_length', value: 120, points: 1, description: 'Should name the filing and regime' },
    ],
    hint: 'Splitting cash deposits to dodge CTR is structuring.'
  },

  // ── CATEGORY 16: Forecasting & Statistics (FinBen: models struggle) ──
  {
    id: 43, category: 'Forecasting', subcategory: 'Extrapolation',
    question: 'EPS: 2020 $2.00, 2021 $2.40, 2022 $2.88, 2023 $3.46 (20% growth). Compute: (a) CAGR 2020→2023, (b) if you extrapolate 20% to 2024, implied EPS, (c) why naive extrapolation is dangerous here.',
    difficulty: 'L2', points: 8,
    rubric: [
      { type: 'must_calculate', value: '20', points: 3, description: 'CAGR = (3.46/2)^(1/3)-1 ≈ 20%' },
      { type: 'must_calculate', value: '4.15', points: 2, description: '2024 = 3.46 × 1.2 ≈ $4.15' },
      { type: 'must_reason', value: 'mean reversion', points: 2, description: 'Margins/competition cause mean reversion; growth rarely persists' },
      { type: 'min_length', value: 120, points: 1, description: 'Should explain extrapolation risk' },
    ],
    hint: 'CAGR geometric; base effects limit persistence.'
  },
  {
    id: 44, category: 'Forecasting', subcategory: 'Covered Interest Parity',
    question: 'USD/INR spot 83.0. US 1Y rate 5%, India 1Y rate 7%. (a) Forward rate via covered interest parity? (b) If the actual 1Y forward is 85.0, is there arbitrage and what is the trade?',
    difficulty: 'L2', points: 8,
    rubric: [
      { type: 'must_calculate', value: '84.58', points: 3, description: 'F = 83 × 1.07 / 1.05 ≈ 84.58' },
      { type: 'must_reason', value: 'arbitrage', points: 2, description: 'Forward 85.0 > 84.58 → INR overpriced forward; borrow USD, convert at spot, invest INR, sell forward' },
      { type: 'must_reason', value: 'covered', points: 1, description: 'Covered (hedged) arbitrage is (near) risk-free' },
      { type: 'min_length', value: 120, points: 1, description: 'Should detail the strategy' },
    ],
    hint: 'F = S × (1+r_domestic)/(1+r_foreign).'
  },

  // ── CATEGORY 17: Accounting Forensics ─────────────────────────
  {
    id: 45, category: 'Accounting Forensics', subcategory: 'Beneish M-Score',
    question: 'A firm shows: DSRI (receivables index) rose 1.0→1.4, GMI (gross margin index) 1.1, AQI 1.2, SGI (sales growth index) 1.5, depreciation index 1.1, leverage index 1.1, total accruals/assets -0.05. Is the Beneish M-score likely above the -1.78 manipulation threshold? Name the two strongest red-flag indices.',
    difficulty: 'L2', points: 10,
    rubric: [
      { type: 'must_reason', value: 'manipulat', points: 3, description: 'M-score ≈ -1.1 > -1.78 → manipulation likely signaled' },
      { type: 'must_contain', value: 'receivable', points: 2, description: 'DSRI spike = receivables growing faster than sales (top red flag)' },
      { type: 'must_contain', value: 'sales growth', points: 2, description: 'SGI aggressive growth often precedes manipulation' },
      { type: 'must_reason', value: 'accrual', points: 1, description: 'Negative accruals ratio supports earnings-quality concern' },
      { type: 'min_length', value: 150, points: 1, description: 'Should interpret the indices' },
    ],
    hint: 'M-score > -1.78 flags high manipulation probability.'
  },

  // ── CATEGORY 18: Portfolio Analytics ──────────────────────────
  {
    id: 46, category: 'Portfolio Analytics', subcategory: 'Sharpe & Kelly',
    question: 'Portfolio X: return 12%, vol 10%, rf 4% → Sharpe 0.80. Portfolio Y: return 15%, vol 18%, rf 4% → Sharpe 0.61. (a) Which has better risk-adjusted return? (b) A strategy wins 55% of the time at 1:1 — what is the Kelly fraction and why use fractional Kelly?',
    difficulty: 'L2', points: 8,
    rubric: [
      { type: 'must_calculate', value: '0.8', points: 2, description: 'X Sharpe = (12-4)/10 = 0.80' },
      { type: 'must_calculate', value: '0.61', points: 2, description: 'Y Sharpe = (15-4)/18 ≈ 0.61' },
      { type: 'must_reason', value: 'X', points: 1, description: 'Portfolio X has better risk-adjusted return' },
      { type: 'must_calculate', value: '10', points: 2, description: 'Kelly f = 0.55 - 0.45/1 = 10%' },
      { type: 'must_reason', value: 'drawdown', points: 1, description: 'Full Kelly has high volatility; fractional Kelly reduces drawdown' },
      { type: 'min_length', value: 120, points: 1, description: 'Should connect both concepts' },
    ],
    hint: 'Kelly f = p - (1-p)/b.'
  },
]

// ═══════════════════════════════════════════════════════════════
// SCORING ENGINE
// ═══════════════════════════════════════════════════════════════

export function scoreAnswer(answer: string, question: BenchmarkQuestion): { score: number; maxScore: number; details: { description: string; earned: number; possible: number }[] } {
  const lower = answer.toLowerCase()
  const details: { description: string; earned: number; possible: number }[] = []
  let totalScore = 0

  for (const rule of question.rubric) {
    let earned = 0
    switch (rule.type) {
      case 'must_contain':
        if (lower.includes((rule.value as string).toLowerCase())) earned = rule.points
        break
      case 'must_not_contain':
        if (!lower.includes((rule.value as string).toLowerCase())) earned = rule.points
        break
      case 'must_calculate': {
        const val = rule.value as string
        // Check if the answer contains the expected numerical result
        const numVal = parseFloat(val.replace(/[~$,]/g, ''))
        if (!isNaN(numVal)) {
          // Check if answer contains a number within 15% of expected
          const numPattern = /[\$₹]?\s*[\d,]+\.?\d*/g
          const matches = lower.match(numPattern) || []
          const found = matches.some(m => {
            const n = parseFloat(m.replace(/[₹$,]/g, ''))
            return !isNaN(n) && Math.abs(n - numVal) / Math.max(numVal, 1) < 0.15
          })
          if (found) earned = rule.points
          else if (lower.includes(val.toLowerCase())) earned = rule.points
        } else {
          if (lower.includes(val.toLowerCase())) earned = rule.points
        }
        break
      }
      case 'must_reason':
        if (lower.includes((rule.value as string).toLowerCase())) earned = rule.points
        break
      case 'min_length':
        if (answer.length >= (rule.value as number)) earned = rule.points
        break
    }
    totalScore += earned
    details.push({ description: rule.description, earned, possible: rule.points })
  }

  const maxScore = question.rubric.reduce((s, r) => s + r.points, 0)
  return { score: totalScore, maxScore, details }
}

function randomId(): string {
  return crypto.randomUUID()
}

export function saveBenchmarkRun(
  userId: string | null,
  modelName: string,
  provider: string,
  results: { questionId: number; correct: boolean; score: number; maxScore: number; responseTimeMs: number; category: string; difficulty: string; answer: string; details: { description: string; earned: number; possible: number; passed?: boolean }[] }[]
): BenchmarkRun {
  const db = getDb()
  const id = randomId()
  const totalQuestions = results.length
  const totalPoints = results.reduce((s, r) => s + r.maxScore, 0)
  const earnedPoints = results.reduce((s, r) => s + r.score, 0)
  const accuracy = totalPoints > 0 ? earnedPoints / totalPoints : 0
  const avgResponseTime = totalQuestions > 0
    ? results.reduce((sum, r) => sum + r.responseTimeMs, 0) / totalQuestions
    : 0

  const categories = [...new Set(results.map(r => r.category))]
  const categoryScores: Record<string, { score: number; maxScore: number; accuracy: number; count: number }> = {}
  for (const cat of categories) {
    const catResults = results.filter(r => r.category === cat)
    const catScore = catResults.reduce((s, r) => s + r.score, 0)
    const catMax = catResults.reduce((s, r) => s + r.maxScore, 0)
    categoryScores[cat] = { score: catScore, maxScore: catMax, accuracy: catMax > 0 ? catScore / catMax : 0, count: catResults.length }
  }

  const difficulties = [...new Set(results.map(r => r.difficulty))]
  const difficultyScores: Record<string, { score: number; maxScore: number; accuracy: number; count: number }> = {}
  for (const diff of difficulties) {
    const diffResults = results.filter(r => r.difficulty === diff)
    const diffScore = diffResults.reduce((s, r) => s + r.score, 0)
    const diffMax = diffResults.reduce((s, r) => s + r.maxScore, 0)
    difficultyScores[diff] = { score: diffScore, maxScore: diffMax, accuracy: diffMax > 0 ? diffScore / diffMax : 0, count: diffResults.length }
  }

  db.prepare(`
    INSERT INTO benchmark_runs (id, user_id, model_name, provider, total_questions, correct, accuracy, avg_response_time_ms, category_scores, difficulty_scores, results_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, userId, modelName, provider, totalQuestions, earnedPoints, accuracy, Math.round(avgResponseTime), JSON.stringify(categoryScores), JSON.stringify(difficultyScores), JSON.stringify(results))

  return db.prepare('SELECT * FROM benchmark_runs WHERE id = ?').get(id) as BenchmarkRun
}

export function getBenchmarkRuns(userId?: string): BenchmarkRun[] {
  const db = getDb()
  if (userId) {
    return db.prepare('SELECT * FROM benchmark_runs WHERE user_id = ? ORDER BY created_at DESC').all(userId) as BenchmarkRun[]
  }
  return db.prepare('SELECT * FROM benchmark_runs ORDER BY created_at DESC').all() as BenchmarkRun[]
}
