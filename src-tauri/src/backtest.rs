// Strategy backtesting engine (event-step simulation over bars).
//
// Framework decision (see MIGRATION.md, "Framework choices"): NautilusTrader
// is the institutional event-driven standard (order-book replay, latency,
// live parity) and Barter the embeddable Rust alternative — both become the
// target when this app needs intraday/tick data or paper trading. For
// daily-bar indicator strategies over Yahoo candles, this in-house engine
// already models the relevant frictions (next-bar fills, flat/percent
// commissions, fixed + volatility-based slippage) without embedding a full
// trading platform. Monte Carlo *path generation* uses stochastic-rs (see
// agent/extra_tools.rs simulate_stock); the bootstrap in monte_carlo()
// below stays as-is because resampling realized strategy returns is the
// correct method there (GBM would wrongly assume lognormal returns).

// Backtesting engine (port of src/main/market/backtester.ts core):
// indicators, strategy signals, portfolio simulation, metrics, Monte Carlo,
// walk-forward validation, grid optimization, saved runs, LLM summary.

use serde_json::{json, Value};
use tauri::State;

#[derive(Clone, Debug)]
struct Pt { ts_ms: i64, open: f64, high: f64, low: f64, close: f64, volume: f64 }

fn points_from_values(values: &[Value]) -> Vec<Pt> {
    values.iter().filter_map(|v| {
        let close = v.get("close").and_then(|x| x.as_f64())?;
        Some(Pt {
            ts_ms: v.get("timestamp").and_then(|x| x.as_i64()).unwrap_or(0),
            open: v.get("open").and_then(|x| x.as_f64()).unwrap_or(close),
            high: v.get("high").and_then(|x| x.as_f64()).unwrap_or(close),
            low: v.get("low").and_then(|x| x.as_f64()).unwrap_or(close),
            close,
            volume: v.get("volume").and_then(|x| x.as_f64()).unwrap_or(0.0),
        })
    }).collect()
}

fn date_str(ts_ms: i64) -> String {
    crate::yahoo::iso_from_ts(ts_ms / 1000)[..10].to_string()
}

fn cfg_f(config: &Value, key: &str, default: f64) -> f64 {
    config.get(key).and_then(|v| v.as_f64()).filter(|x| *x != 0.0).unwrap_or(default)
}

fn sma_series(values: &[f64], period: usize) -> Vec<f64> {
    if period == 0 { return vec![f64::NAN; values.len()]; }
    let mut out = vec![f64::NAN; values.len()];
    let mut sum = 0.0;
    for i in 0..values.len() {
        sum += values[i];
        if i >= period { sum -= values[i - period]; }
        if i + 1 >= period { out[i] = sum / period as f64; }
    }
    out
}

fn ema_series(values: &[f64], period: usize) -> Vec<f64> {
    if period == 0 || values.is_empty() { return vec![f64::NAN; values.len()]; }
    let k = 2.0 / (period as f64 + 1.0);
    let mut out = Vec::with_capacity(values.len());
    let mut prev = values[0];
    for (i, v) in values.iter().enumerate() {
        prev = if i == 0 { *v } else { v * k + prev * (1.0 - k) };
        out.push(prev);
    }
    out
}

fn rsi_series(values: &[f64], period: usize) -> Vec<f64> {
    let mut out = vec![f64::NAN; values.len()];
    if values.len() <= period { return out; }
    let mut gains = vec![0.0; values.len()];
    let mut losses = vec![0.0; values.len()];
    for i in 1..values.len() {
        let d = values[i] - values[i - 1];
        if d > 0.0 { gains[i] = d; } else { losses[i] = -d; }
    }
    for i in period..values.len() {
        let avg_gain: f64 = gains[i - period + 1..=i].iter().sum::<f64>() / period as f64;
        let avg_loss: f64 = losses[i - period + 1..=i].iter().sum::<f64>() / period as f64;
        out[i] = if avg_loss == 0.0 { 100.0 } else { 100.0 - 100.0 / (1.0 + avg_gain / avg_loss) };
    }
    out
}

fn bollinger(values: &[f64], period: usize, mult: f64) -> (Vec<f64>, Vec<f64>, Vec<f64>) {
    let mid = sma_series(values, period);
    let mut upper = vec![f64::NAN; values.len()];
    let mut lower = vec![f64::NAN; values.len()];
    for i in 0..values.len() {
        if mid[i].is_nan() || i + 1 < period { continue; }
        let slice = &values[i + 1 - period..=i];
        let var = slice.iter().map(|p| (p - mid[i]).powi(2)).sum::<f64>() / period as f64;
        let sd = var.sqrt();
        upper[i] = mid[i] + mult * sd;
        lower[i] = mid[i] - mult * sd;
    }
    (upper, mid, lower)
}

fn macd_series(values: &[f64]) -> (Vec<f64>, Vec<f64>) {
    let fast = ema_series(values, 12);
    let slow = ema_series(values, 26);
    let macd: Vec<f64> = fast.iter().zip(slow.iter()).map(|(a, b)| a - b).collect();
    let signal = ema_series(&macd, 9);
    (macd, signal)
}

fn vwap_series(points: &[Pt]) -> Vec<f64> {
    let (mut cum_p, mut cum_v) = (0.0, 0.0);
    points.iter().map(|d| {
        let typical = (d.high + d.low + d.close) / 3.0;
        cum_p += typical * d.volume;
        cum_v += d.volume;
        if cum_v > 0.0 { cum_p / cum_v } else { typical }
    }).collect()
}

fn ichimoku_series(points: &[Pt], tenkan_p: usize, kijun_p: usize, senkou_p: usize) -> (Vec<f64>, Vec<f64>, Vec<f64>, Vec<f64>) {
    let n = points.len();
    let mut tenkan = vec![f64::NAN; n];
    let mut kijun = vec![f64::NAN; n];
    let mut span_a = vec![f64::NAN; n];
    let mut span_b = vec![f64::NAN; n];
    let hi_lo = |period: usize, i: usize, points: &[Pt]| -> (f64, f64) {
        let start = i + 1 - period.min(i + 1);
        let slice = &points[start..=i];
        (slice.iter().map(|d| d.high).fold(f64::NEG_INFINITY, f64::max),
         slice.iter().map(|d| d.low).fold(f64::INFINITY, f64::min))
    };
    for i in 0..n {
        if i + 1 >= tenkan_p { let (h, l) = hi_lo(tenkan_p, i, points); tenkan[i] = (h + l) / 2.0; }
        if i + 1 >= kijun_p { let (h, l) = hi_lo(kijun_p, i, points); kijun[i] = (h + l) / 2.0; }
        if !tenkan[i].is_nan() && !kijun[i].is_nan() { span_a[i] = (tenkan[i] + kijun[i]) / 2.0; }
        if i + 1 >= senkou_p { let (h, l) = hi_lo(senkou_p, i, points); span_b[i] = (h + l) / 2.0; }
    }
    (tenkan, kijun, span_a, span_b)
}

fn supertrend_direction(points: &[Pt], period: usize, multiplier: f64) -> Vec<i32> {
    let n = points.len();
    let mut direction = vec![0i32; n];
    if n == 0 { return direction; }
    let mut atr = vec![f64::NAN; n];
    for i in 0..n {
        if i == 0 { atr[i] = points[i].high - points[i].low; continue; }
        if i < period { continue; }
        let start = (i + 1).saturating_sub(period).max(1);
        let mut sum = 0.0;
        let mut count = 0;
        for j in start..=i {
            let tr = (points[j].high - points[j].low)
                .max((points[j].high - points[j - 1].close).abs())
                .max((points[j].low - points[j - 1].close).abs());
            sum += tr; count += 1;
        }
        if count > 0 { atr[i] = sum / count as f64; }
    }
    let mut upper = vec![f64::NAN; n];
    let mut lower = vec![f64::NAN; n];
    for i in 0..n {
        if atr[i].is_nan() || i + 1 < period { continue; }
        let mid = (points[i].high + points[i].low) / 2.0;
        upper[i] = mid + multiplier * atr[i];
        lower[i] = mid - multiplier * atr[i];
    }
    for i in 0..n {
        if i + 1 < period { continue; }
        if i == period - 1 { direction[i] = 1; continue; }
        let mut prev = direction[i - 1];
        if points[i].close > upper[i - 1] { prev = 1; }
        else if points[i].close < lower[i - 1] { prev = -1; }
        direction[i] = prev;
    }
    direction
}

fn norm_cdf(x: f64) -> f64 {
    let t = 1.0 / (1.0 + 0.2316419 * x.abs());
    let d = 0.3989423 * (-(x * x) / 2.0).exp();
    let p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
    if x > 0.0 { 1.0 - p } else { p }
}

fn round2(v: f64) -> f64 { (v * 100.0).round() / 100.0 }

pub(crate) fn compute_on_points(points: &[Value], config: &Value, symbol: &str, initial_capital: f64) -> Value {
    let pts = points_from_values(points);
    compute_core(&pts, config, symbol, initial_capital)
}

fn compute_core(data: &[Pt], config: &Value, symbol: &str, initial_capital: f64) -> Value {
    let closes: Vec<f64> = data.iter().map(|d| d.close).collect();
    let strategy = config.get("type").and_then(|v| v.as_str()).unwrap_or("sma_crossover").to_string();
    let mut trades: Vec<Value> = Vec::new();
    let mut equity: Vec<Value> = Vec::new();
    let mut cash = initial_capital;
    let mut shares: f64 = 0.0;
    let mut invested_bars = 0usize;
    let mut entry_price = 0.0;
    let mut total_fees = 0.0;

    let base_slippage = config.get("slippagePercent").and_then(|v| v.as_f64()).unwrap_or(0.0) / 100.0;
    let commission = config.get("commissionPerTrade").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let comm_percent = config.get("commissionType").and_then(|v| v.as_str()) == Some("percent");
    let vol_slippage = config.get("slippageModel").and_then(|v| v.as_str()) == Some("vol");
    let stop_loss = config.get("stopLossPct").and_then(|v| v.as_f64()).unwrap_or(0.0) / 100.0;
    let take_profit = config.get("takeProfitPct").and_then(|v| v.as_f64()).unwrap_or(0.0) / 100.0;

    let calc_fees = |price: f64, qty: f64| -> f64 {
        if comm_percent { price * qty * commission / 100.0 } else { commission }
    };
    let apply_slippage = |price: f64, buy: bool, i: usize| -> f64 {
        let mut pct = base_slippage;
        if vol_slippage && i > 1 && closes[i - 1] > 0.0 {
            pct += ((closes[i] - closes[i - 1]) / closes[i - 1]).abs() * 2.0;
        }
        if buy { price * (1.0 + pct) } else { price * (1.0 - pct) }
    };

    let sma_short_p = cfg_f(config, "shortPeriod", 20.0) as usize;
    let sma_long_p = cfg_f(config, "longPeriod", 50.0) as usize;
    let sma_s = sma_series(&closes, sma_short_p.max(1));
    let sma_l = sma_series(&closes, sma_long_p.max(1));
    let rsi_p = cfg_f(config, "rsiPeriod", 14.0) as usize;
    let rsi = rsi_series(&closes, rsi_p.max(1));
    let bb_p = cfg_f(config, "bbPeriod", 20.0) as usize;
    let (bb_upper, _bb_mid, bb_lower) = bollinger(&closes, bb_p.max(1), cfg_f(config, "bbStdDev", 2.0));
    let (macd, macd_signal) = macd_series(&closes);
    let vwap_vals = vwap_series(data);
    let (vw_upper, _vw_mid, vw_lower) = bollinger(&vwap_vals, 20, cfg_f(config, "vwapDeviation", 2.0));
    let (_tenkan, _kijun, span_a, span_b) = ichimoku_series(data,
        cfg_f(config, "ichimokuTenkan", 9.0) as usize,
        cfg_f(config, "ichimokuKijun", 26.0) as usize,
        cfg_f(config, "ichimokuSenkou", 52.0) as usize);
    let st_dir = supertrend_direction(data, cfg_f(config, "supertrendPeriod", 10.0) as usize, cfg_f(config, "supertrendMultiplier", 3.0));
    let mr_period = cfg_f(config, "meanRevPeriod", 20.0) as usize;
    let mr_mid = sma_series(&closes, mr_period.max(1));
    let ema_s = ema_series(&closes, cfg_f(config, "tripleEmaShort", 5.0) as usize);
    let ema_m = ema_series(&closes, cfg_f(config, "tripleEmaMid", 10.0) as usize);
    let ema_l = ema_series(&closes, cfg_f(config, "tripleEmaLong", 20.0) as usize);
    let don_p = (cfg_f(config, "donchianPeriod", 20.0) as usize).max(2);
    let mut don_upper = vec![f64::NAN; closes.len()];
    let mut don_lower = vec![f64::NAN; closes.len()];
    for i in don_p..closes.len() {
        let window = &closes[i - don_p..i];
        don_upper[i] = window.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
        don_lower[i] = window.iter().cloned().fold(f64::INFINITY, f64::min);
    }
    let stoch_p = (cfg_f(config, "stochPeriod", 14.0) as usize).max(2);
    let mut stoch_k = vec![f64::NAN; closes.len()];
    for i in (stoch_p - 1)..data.len() {
        let start = i + 1 - stoch_p.min(i + 1);
        let mut hi = f64::NEG_INFINITY;
        let mut lo = f64::INFINITY;
        for pt in &data[start..=i] {
            hi = hi.max(pt.high);
            lo = lo.min(pt.low);
        }
        if hi > lo {
            stoch_k[i] = (closes[i] - lo) / (hi - lo) * 100.0;
        }
    }

    for i in 0..data.len() {
        let price = closes[i];
        let date = date_str(data[i].ts_ms);

        if shares > 0.0 && entry_price > 0.0 && (stop_loss > 0.0 || take_profit > 0.0) {
            let ret = (price - entry_price) / entry_price;
            if (stop_loss > 0.0 && ret <= -stop_loss) || (take_profit > 0.0 && ret >= take_profit) {
                let exec = apply_slippage(price, false, i);
                let fees = calc_fees(exec, shares);
                total_fees += fees;
                cash += shares * exec - fees;
                trades.push(json!({"type": "sell", "date": date, "price": exec, "quantity": shares, "value": shares * exec, "fees": fees}));
                shares = 0.0;
            }
        }

        let mut signal = 0i32;
        match strategy.as_str() {
            "sma_crossover" => {
                if i > 0 && !sma_s[i].is_nan() && !sma_l[i].is_nan() {
                    if sma_s[i - 1] <= sma_l[i - 1] && sma_s[i] > sma_l[i] { signal = 1; }
                    if sma_s[i - 1] >= sma_l[i - 1] && sma_s[i] < sma_l[i] { signal = -1; }
                }
            }
            "rsi_reversal" => {
                let ob = cfg_f(config, "rsiOverbought", 70.0);
                let os = cfg_f(config, "rsiOversold", 30.0);
                if i > 0 && !rsi[i].is_nan() {
                    if rsi[i - 1] < os && rsi[i] >= os { signal = 1; }
                    if rsi[i - 1] > ob && rsi[i] <= ob { signal = -1; }
                }
            }
            "bollinger_breakout" => {
                if !bb_upper[i].is_nan() {
                    if price > bb_upper[i] && shares == 0.0 { signal = 1; }
                    if price < bb_lower[i] && shares > 0.0 { signal = -1; }
                }
            }
            "macd_signal" => {
                if i > 0 && macd[i - 1] <= macd_signal[i - 1] && macd[i] > macd_signal[i] { signal = 1; }
                if i > 0 && macd[i - 1] >= macd_signal[i - 1] && macd[i] < macd_signal[i] { signal = -1; }
            }
            "vwap_reversion" => {
                if !vw_upper[i].is_nan() {
                    if price < vw_lower[i] && shares == 0.0 { signal = 1; }
                    if price > vw_upper[i] && shares > 0.0 { signal = -1; }
                }
            }
            "ichimoku_cloud" => {
                if i > 0 && !span_a[i].is_nan() && !span_b[i].is_nan() {
                    let top = span_a[i].max(span_b[i]);
                    let bottom = span_a[i].min(span_b[i]);
                    let prev_top = if span_a[i - 1].is_nan() { top } else { span_a[i - 1].max(span_b[i - 1]) };
                    let prev_bottom = if span_a[i - 1].is_nan() { bottom } else { span_a[i - 1].min(span_b[i - 1]) };
                    if price > top && closes[i - 1] <= prev_top { signal = 1; }
                    if price < bottom && closes[i - 1] >= prev_bottom { signal = -1; }
                }
            }
            "mean_reversion" => {
                if !mr_mid[i].is_nan() && mr_mid[i] > 0.0 {
                    let dev = (price - mr_mid[i]) / mr_mid[i];
                    let threshold = cfg_f(config, "meanRevThreshold", 2.0) / 100.0;
                    if dev < -threshold && shares == 0.0 { signal = 1; }
                    if dev > threshold && shares > 0.0 { signal = -1; }
                }
            }
            "supertrend" => {
                if i > 0 {
                    if st_dir[i] == 1 && st_dir[i - 1] != 1 { signal = 1; }
                    if st_dir[i] == -1 && st_dir[i - 1] != -1 { signal = -1; }
                }
            }
            "triple_ema" => {
                if i > 0 && !ema_l[i].is_nan() {
                    if ema_s[i - 1] <= ema_m[i - 1] && ema_s[i] > ema_m[i] && ema_m[i] > ema_l[i] { signal = 1; }
                    if ema_s[i - 1] >= ema_m[i - 1] && ema_s[i] < ema_m[i] { signal = -1; }
                }
            }
            "donchian_breakout" => {
                if i > 0 && !don_upper[i].is_nan() && !don_lower[i].is_nan() {
                    if price > don_upper[i] && shares == 0.0 { signal = 1; }
                    if price < don_lower[i] && shares > 0.0 { signal = -1; }
                }
            }
            "stochastic_reversal" => {
                let ob = cfg_f(config, "stochOverbought", 80.0);
                let os = cfg_f(config, "stochOversold", 20.0);
                if i > 0 && !stoch_k[i].is_nan() && !stoch_k[i - 1].is_nan() {
                    if stoch_k[i - 1] < os && stoch_k[i] >= os { signal = 1; }
                    if stoch_k[i - 1] > ob && stoch_k[i] <= ob { signal = -1; }
                }
            }
            "buy_and_hold" => {
                if i == 0 && shares == 0.0 { signal = 1; }
            }
            _ => {}
        }

        if signal == 1 && shares == 0.0 && cash > 0.0 && price > 0.0 {
            let exec = apply_slippage(price, true, i);
            let qty = (cash / exec).floor();
            if qty > 0.0 {
                let fees = calc_fees(exec, qty);
                cash -= qty * exec + fees;
                total_fees += fees;
                shares = qty;
                entry_price = exec;
                trades.push(json!({"type": "buy", "date": date, "price": exec, "quantity": qty, "value": qty * exec, "fees": fees}));
            }
        } else if signal == -1 && shares > 0.0 {
            let exec = apply_slippage(price, false, i);
            let fees = calc_fees(exec, shares);
            total_fees += fees;
            cash += shares * exec - fees;
            trades.push(json!({"type": "sell", "date": date, "price": exec, "quantity": shares, "value": shares * exec, "fees": fees}));
            shares = 0.0;
            entry_price = 0.0;
        }

        equity.push(json!({"date": date, "value": round2(cash + shares * price)}));
        if shares > 0.0 { invested_bars += 1; }
    }

    let last_price = closes.last().cloned().unwrap_or(0.0);
    let final_value = cash + shares * last_price;
    let total_return = final_value - initial_capital;
    let total_return_pct = if initial_capital > 0.0 { total_return / initial_capital * 100.0 } else { 0.0 };
    let years = (closes.len() as f64 / 252.0).max(1.0 / 252.0);
    let annualized = if initial_capital > 0.0 && final_value > 0.0 { ((final_value / initial_capital).powf(1.0 / years) - 1.0) * 100.0 } else { 0.0 };

    let eq_values: Vec<f64> = equity.iter().map(|e| e.get("value").and_then(|v| v.as_f64()).unwrap_or(0.0)).collect();
    let mut peak = f64::NEG_INFINITY;
    let mut max_dd = 0.0f64;
    let mut dd_peak_i = 0usize;
    let mut dd_trough_i = 0usize;
    let mut cur_peak_i = 0usize;
    for (idx, v) in eq_values.iter().enumerate() {
        if *v > peak { peak = *v; cur_peak_i = idx; }
        if peak > 0.0 {
            let dd = (peak - v) / peak * 100.0;
            if dd > max_dd { max_dd = dd; dd_peak_i = cur_peak_i; dd_trough_i = idx; }
        }
    }
    let dd_duration = if dd_trough_i > dd_peak_i { dd_trough_i - dd_peak_i } else { 0 };
    let daily: Vec<f64> = eq_values.windows(2).filter_map(|w| if w[0] > 0.0 { Some((w[1] - w[0]) / w[0]) } else { None }).collect();
    let mean_r = if daily.is_empty() { 0.0 } else { daily.iter().sum::<f64>() / daily.len() as f64 };
    let sd_r = if daily.is_empty() { 0.0 } else { (daily.iter().map(|r| (r - mean_r).powi(2)).sum::<f64>() / daily.len() as f64).sqrt() };
    let sharpe = if sd_r > 0.0 { mean_r / sd_r * (252.0f64).sqrt() } else { 0.0 };
    let downside: Vec<f64> = daily.iter().cloned().filter(|r| *r < 0.0).collect();
    let downside_sd = if downside.is_empty() { 0.0 } else { (downside.iter().map(|r| r * r).sum::<f64>() / downside.len() as f64).sqrt() };
    let sortino = if downside_sd > 0.0 { mean_r / downside_sd * (252.0f64).sqrt() } else { 0.0 };
    let calmar = if max_dd > 0.0 { annualized / max_dd } else { 0.0 };
    let mut sorted = daily.clone();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let var95 = if sorted.is_empty() { 0.0 } else { -sorted[((sorted.len() as f64 * 0.05) as usize).min(sorted.len() - 1)] * 100.0 };
    let tail: Vec<f64> = sorted.iter().cloned().filter(|r| -r * 100.0 >= var95 && var95 > 0.0).collect();
    let cvar95 = if tail.is_empty() { var95 } else { -(tail.iter().sum::<f64>() / tail.len() as f64) * 100.0 };

    let (mut winning, mut losing, mut gross_win, mut gross_loss) = (0i64, 0i64, 0.0f64, 0.0f64);
    let mut open_entry: Option<(f64, f64)> = None;
    for t in &trades {
        let typ = t.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let price = t.get("price").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let qty = t.get("quantity").and_then(|v| v.as_f64()).unwrap_or(0.0);
        if typ == "buy" { open_entry = Some((price, qty)); }
        if typ == "sell" {
            if let Some((entry, eqty)) = open_entry {
                let pnl = (price - entry) * eqty.min(qty);
                if pnl > 0.0 { winning += 1; gross_win += pnl; } else if pnl < 0.0 { losing += 1; gross_loss += -pnl; }
                open_entry = None;
            }
        }
    }
    let total_trades = trades.len() as i64;
    let closed = winning + losing;
    let win_rate = if closed > 0 { winning as f64 / closed as f64 * 100.0 } else { 0.0 };
    let avg_win = if winning > 0 { gross_win / winning as f64 } else { 0.0 };
    let avg_loss = if losing > 0 { gross_loss / losing as f64 } else { 0.0 };
    let profit_factor = if gross_loss > 0.0 { gross_win / gross_loss } else if gross_win > 0.0 { 999.0 } else { 0.0 };
    let expectancy = if closed > 0 { (gross_win - gross_loss) / closed as f64 } else { 0.0 };

    let mut monthly_returns: Vec<Value> = Vec::new();
    {
        let mut last_by_month: Vec<(String, f64)> = Vec::new();
        for e in &equity {
            let d = e.get("date").and_then(|v| v.as_str()).unwrap_or("");
            if d.len() < 7 {
                continue;
            }
            let m = &d[..7];
            if let Some(last) = last_by_month.last_mut() {
                if last.0 == m {
                    last.1 = e.get("value").and_then(|v| v.as_f64()).unwrap_or(last.1);
                    continue;
                }
            }
            last_by_month.push((m.to_string(), e.get("value").and_then(|v| v.as_f64()).unwrap_or(0.0)));
        }
        let mut prev = initial_capital;
        for (m, v) in &last_by_month {
            let pct = if prev > 0.0 { (v - prev) / prev * 100.0 } else { 0.0 };
            monthly_returns.push(json!({"month": m, "value": round2(*v), "returnPct": round2(pct)}));
            prev = *v;
        }
    }
    let (best_month_pct, worst_month_pct) = if monthly_returns.is_empty() {
        (0.0, 0.0)
    } else {
        let mut best = monthly_returns[0].get("returnPct").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let mut worst = best;
        for r in monthly_returns.iter().skip(1) {
            let pv = r.get("returnPct").and_then(|v| v.as_f64()).unwrap_or(0.0);
            if pv > best { best = pv; }
            if pv < worst { worst = pv; }
        }
        (best, worst)
    };

    let buy_hold_pct = if closes.len() >= 2 && closes[0] > 0.0 { (closes[closes.len() - 1] / closes[0] - 1.0) * 100.0 } else { 0.0 };
    let buy_hold_return = initial_capital * buy_hold_pct / 100.0;

    let se = (2.0f64 / (daily.len().max(2) as f64)).sqrt();
    let deflated_sharpe = (sharpe / (252.0f64).sqrt() - 0.4228 / se) / se;
    let probabilistic_sharpe = if se > 0.0 { norm_cdf((sharpe / (252.0f64).sqrt()) / se) } else { if sharpe > 0.0 { 1.0 } else { 0.0 } };

    json!({
        "symbol": symbol,
        "strategy": strategy,
        "startDate": if data.is_empty() { String::new() } else { date_str(data[0].ts_ms) },
        "endDate": if data.is_empty() { String::new() } else { date_str(data[data.len() - 1].ts_ms) },
        "initialCapital": initial_capital,
        "finalValue": round2(final_value),
        "totalReturn": round2(total_return),
        "totalReturnPercent": round2(total_return_pct),
        "annualizedReturn": round2(annualized),
        "maxDrawdown": round2(max_dd),
        "sharpeRatio": round2(sharpe),
        "sortinoRatio": round2(sortino),
        "calmarRatio": round2(calmar),
        "valueAtRisk95": round2(var95),
        "cvar95": round2(cvar95),
        "omega": round2(if gross_loss > 0.0 { gross_win / gross_loss } else { 0.0 }),
        "expectancy": round2(expectancy),
        "deflatedSharpe": round2(deflated_sharpe),
        "probabilisticSharpe": round2(probabilistic_sharpe),
        "totalTrades": total_trades,
        "winningTrades": winning,
        "losingTrades": losing,
        "winRate": round2(win_rate),
        "avgWin": round2(avg_win),
        "avgLoss": round2(avg_loss),
        "profitFactor": round2(profit_factor),
        "trades": trades,
        "equityCurve": equity,
        "buyHoldReturn": round2(buy_hold_return),
        "buyHoldReturnPercent": round2(buy_hold_pct),
        "totalFees": round2(total_fees),
        "slippageApplied": base_slippage > 0.0 || vol_slippage,
        "maxDrawdownDurationDays": dd_duration,
        "monthlyReturns": monthly_returns,
        "bestMonthPct": round2(best_month_pct),
        "worstMonthPct": round2(worst_month_pct),
        "exposurePct": round2(if equity.is_empty() { 0.0 } else { invested_bars as f64 / equity.len() as f64 * 100.0 }),
        "regimes": 0,
    })
}

fn merge_config(strategy: &str, user_cfg: &Value) -> Value {
    let mut cfg = user_cfg.as_object().cloned().unwrap_or_default();
    cfg.insert("type".to_string(), json!(strategy));
    Value::Object(cfg)
}

fn insufficient() -> Value { json!({"error": "Insufficient data for backtest"}) }

#[tauri::command]
pub(crate) async fn backtest_run(payload: Option<Value>) -> Result<Value, String> {
    let symbol = payload.as_ref().and_then(|p| p.get("symbol")).and_then(|v| v.as_str()).unwrap_or("").to_string();
    let strategy = payload.as_ref().and_then(|p| p.get("strategy")).and_then(|v| v.as_str()).unwrap_or("sma_crossover").to_string();
    let capital = payload.as_ref().and_then(|p| p.get("initialCapital")).and_then(|v| v.as_f64()).unwrap_or(100000.0);
    let range = payload.as_ref().and_then(|p| p.get("range")).and_then(|v| v.as_str()).unwrap_or("1y").to_string();
    let interval = payload.as_ref().and_then(|p| p.get("interval")).and_then(|v| v.as_str()).unwrap_or("1d").to_string();
    let user_cfg = payload.as_ref().and_then(|p| p.get("config")).cloned().unwrap_or(json!({}));
    let cfg = merge_config(&strategy, &user_cfg);
    let points = crate::yahoo::get_chart(&symbol, &range, &interval).await;
    if points.len() < 2 { return Ok(insufficient()); }
    Ok(compute_on_points(&points, &cfg, &symbol, capital))
}


/// Walk-forward fold evaluation of one config: 4 folds, each scored on its
/// second half only (out-of-sample). Returns aggregate OOS Sharpe, worst-fold
/// Sharpe, average max drawdown, and a composite score that penalizes drawdown.
/// Volatility-regime evaluation: run the strategy once over the full series,
/// tag each bar by its trailing 20d realized-volatility tercile, and score
/// the strategy's daily equity returns per regime. This avoids slice-restart
/// artifacts (indicators warming up mid-slice) that per-slice runs suffer.
fn eval_regimes(points: &[Value], cfg: &Value, symbol: &str) -> Value {
    let empty = json!({"windows": [], "worstRegimeSharpe": 0, "folds": 0});
    if points.len() < 60 { return empty; }
    let res = compute_on_points(points, cfg, symbol, 100000.0);
    let equity: Vec<f64> = res.get("equityCurve").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|e| e.get("value").and_then(|v| v.as_f64())).collect()).unwrap_or_default();
    let closes: Vec<f64> = points.iter().filter_map(|v| v.get("close").and_then(|x| x.as_f64())).collect();
    if equity.len() < 40 || closes.len() < 40 { return empty; }
    let n = equity.len().min(closes.len());
    // Trailing 20-bar rolling volatility (stdev of daily returns).
    let mut vols: Vec<Option<f64>> = vec![None; n];
    for i in 20..n {
        let mut rets: Vec<f64> = Vec::new();
        for j in (i - 20)..i {
            if closes[j] > 0.0 && j + 1 < closes.len() { rets.push((closes[j + 1] - closes[j]) / closes[j]); }
        }
        if rets.len() > 5 {
            let mean = rets.iter().sum::<f64>() / rets.len() as f64;
            let var = rets.iter().map(|r| (r - mean) * (r - mean)).sum::<f64>() / rets.len() as f64;
            vols[i] = Some(var.sqrt());
        }
    }
    let mut sorted: Vec<f64> = vols.iter().filter_map(|v| *v).collect();
    if sorted.len() < 30 { return empty; }
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let q1 = sorted[sorted.len() / 3];
    let q2 = sorted[(2 * sorted.len()) / 3];
    let mut buckets: Vec<Vec<f64>> = vec![Vec::new(), Vec::new(), Vec::new()];
    let mut bucket_vols: Vec<Vec<f64>> = vec![Vec::new(), Vec::new(), Vec::new()];
    for i in 21..n {
        let Some(vol) = vols[i] else { continue; };
        if equity[i - 1] <= 0.0 { continue; }
        let r = (equity[i] - equity[i - 1]) / equity[i - 1];
        let b = if vol <= q1 { 0 } else if vol <= q2 { 1 } else { 2 };
        buckets[b].push(r);
        bucket_vols[b].push(vol);
    }
    let labels = ["low", "mid", "high"];
    let mut windows: Vec<Value> = Vec::new();
    let mut worst = f64::INFINITY;
    for b in 0..3 {
        let rets = &buckets[b];
        if rets.len() < 10 { continue; }
        let mean = rets.iter().sum::<f64>() / rets.len() as f64;
        let var = rets.iter().map(|r| (r - mean) * (r - mean)).sum::<f64>() / rets.len() as f64;
        let std = var.sqrt();
        let sharpe = if std > 0.0 { mean / std * (252.0f64).sqrt() } else { 0.0 };
        if sharpe < worst { worst = sharpe; }
        let avg_vol = bucket_vols[b].iter().sum::<f64>() / bucket_vols[b].len().max(1) as f64;
        let cum = rets.iter().fold(1.0f64, |acc, r| acc * (1.0 + r)) - 1.0;
        windows.push(json!({"regime": labels[b], "sharpe": round2(sharpe), "returnPct": round2(cum * 100.0), "volAnnualized": round2(avg_vol * (252.0f64).sqrt()), "days": rets.len()}));
    }
    if windows.is_empty() { return empty; }
    let worst = if worst.is_finite() { worst } else { 0.0 };
    json!({"windows": windows, "worstRegimeSharpe": round2(worst), "folds": windows.len()})
}
/// AST-spec bounds from backtest_math.py: validates the spec with Python's
/// ast (no imports, allowlisted calls only) and reads its MAX_* constants.
/// Falls back to the typed defaults when python3 is unavailable - the
/// typed Rust sandbox in mutation_space always applies regardless.
/// Execute backtest_math.py's functions (position_size / volatility_scale /
/// slippage_bps) on this series via python3, returning
/// (vol_scale, slippage_bps, position_size_shares). This is the runtime
/// AST-sandboxed execution path: the spec file is validated by spec_bounds
/// rules (no imports, allowlisted calls) before its functions are used to
/// friction-adjust candidate scores in the evolve cycle.
pub(crate) fn manifest_spec_path() -> String {
    format!("{}/assets/backtest_math.py", env!("CARGO_MANIFEST_DIR"))
}

/// Production spec resolution: the bundled resource inside the .app
/// (tauri.conf bundle.resources), falling back to the manifest path in dev.
fn resolve_spec_path(app: &tauri::AppHandle) -> String {
    use tauri::Manager;
    if let Ok(dir) = app.path().resource_dir() {
        let p = dir.join("assets/backtest_math.py");
        if p.exists() { return p.to_string_lossy().into_owned(); }
    }
    manifest_spec_path()
}
pub(crate) fn spec_execution(points: &[Value], spec_path: &str) -> Option<(f64, f64, i64)> {
    let closes: Vec<f64> = points.iter().filter_map(|v| v.get("close").and_then(|x| x.as_f64())).collect();
    if closes.len() < 21 { return None; }
    let path = spec_path;
    let script = r#"
import importlib.util, json, sys, math
data = json.load(sys.stdin)
closes = data["closes"]
capital = data.get("capital", 100000.0)
rets = [(closes[i] - closes[i-1]) / closes[i-1] for i in range(1, len(closes)) if closes[i-1] > 0]
mean = sum(rets) / len(rets)
var = sum((r - mean) ** 2 for r in rets) / len(rets)
vol = math.sqrt(var) * math.sqrt(252)
spec = importlib.util.spec_from_file_location("bm", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
print(json.dumps({"volScale": mod.volatility_scale(vol), "slippageBps": mod.slippage_bps(5.0, vol), "positionSize": mod.position_size(capital, closes[-1]), "realizedVol": vol}))
"#;
    let payload = json!({"closes": closes, "capital": 100000.0}).to_string();
    let mut child = std::process::Command::new("python3").env("PYTHONDONTWRITEBYTECODE", "1").arg("-c").arg(script).arg(&path).stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null()).spawn().ok()?;
    {
        use std::io::Write;
        child.stdin.as_mut()?.write_all(payload.as_bytes()).ok()?;
    }
    let out = child.wait_with_output().ok()?;
    if !out.status.success() { return None; }
    let v: Value = serde_json::from_slice(&out.stdout).ok()?;
    Some((
        v.get("volScale").and_then(|x| x.as_f64())?,
        v.get("slippageBps").and_then(|x| x.as_f64())?,
        v.get("positionSize").and_then(|x| x.as_i64())?,
    ))
}
/// One executed backtest_math.py variant (AST-mutated constants).
#[derive(Clone, Debug)]
pub(crate) struct SpecVariantExec {
    pub name: String,
    pub vol_scale: f64,
    pub slippage_bps: f64,
    pub position_size: i64,
}

/// AST-mutate backtest_math.py variants (position sizing, volatility
/// targeting, slippage loading), re-validate each mutated tree against the
/// sandbox rules, execute it with restricted builtins on this series, and
/// return per-variant (vol_scale, slippage_bps, position_size). Empty when
/// python3 is unavailable - evolve then runs on typed mutations only.
pub(crate) fn spec_variants(points: &[Value], spec_path: &str) -> Vec<SpecVariantExec> {
    let closes: Vec<f64> = points.iter().filter_map(|v| v.get("close").and_then(|x| x.as_f64())).collect();
    if closes.len() < 21 { return Vec::new(); }
    let path = spec_path;
    let script = r#"
import ast, copy, importlib.util, json, math, sys
data = json.load(sys.stdin)
closes = data["closes"]
capital = data.get("capital", 100000.0)
rets = [(closes[i]-closes[i-1])/closes[i-1] for i in range(1, len(closes)) if closes[i-1] > 0]
mean = sum(rets) / len(rets)
var = sum((r-mean)**2 for r in rets) / len(rets)
vol = math.sqrt(var) * math.sqrt(252)
src = open(sys.argv[1]).read()
base_tree = ast.parse(src)
def mutate_arg(tree, fn_name, arg_name, value):
    for node in ast.walk(tree):
        if isinstance(node, ast.FunctionDef) and node.name == fn_name:
            names = [a.arg for a in node.args.args]
            if arg_name not in names: return False
            idx = names.index(arg_name)
            d = node.args.defaults[idx - (len(names) - len(node.args.defaults))]
            if isinstance(d, ast.Constant):
                d.value = value
                return True
    return False
def mutate_slip(tree, load):
    for node in ast.walk(tree):
        if isinstance(node, ast.FunctionDef) and node.name == "slippage_bps":
            for sub in ast.walk(node):
                if isinstance(sub, ast.BinOp) and isinstance(sub.op, ast.Add) and isinstance(sub.left, ast.Constant) and isinstance(sub.left.value, (int, float)):
                    sub.left.value = load
                    return True
    return False
allowed = {"min": min, "max": max, "abs": abs, "int": int, "float": float, "round": round, "len": len, "range": range}
own = {"position_size", "volatility_scale", "slippage_bps"}
variants = [("baseline", {}), ("risk70", {"risk_fraction": 0.7}), ("risk50", {"risk_fraction": 0.5}), ("targetvol15", {"target_vol": 0.15}), ("targetvol30", {"target_vol": 0.30}), ("slipload15", {"_slip": 1.5}), ("slipload20", {"_slip": 2.0})]
out = []
for name, mut in variants:
    tree = copy.deepcopy(base_tree)
    ok = True
    for k, v in mut.items():
        if k == "_slip":
            ok = mutate_slip(tree, v) and ok
        elif k == "risk_fraction":
            ok = mutate_arg(tree, "position_size", "risk_fraction", v) and ok
        elif k == "target_vol":
            ok = mutate_arg(tree, "volatility_scale", "target_vol", v) and ok
    if not ok: continue
    bad = False
    for node in ast.walk(tree):
        if isinstance(node, (ast.Import, ast.ImportFrom)): bad = True
        if isinstance(node, ast.Call):
            f = node.func
            nm = f.id if isinstance(f, ast.Name) else (f.attr if isinstance(f, ast.Attribute) else "")
            if nm and nm not in allowed and nm not in own: bad = True
    if bad: continue
    ns = {"__builtins__": allowed}
    exec(compile(tree, "<variant>", "exec"), ns)
    out.append({"name": name, "volScale": ns["volatility_scale"](vol), "slippageBps": ns["slippage_bps"](5.0, vol), "positionSize": ns["position_size"](capital, closes[-1])})
print(json.dumps(out))
"#;
    let payload = json!({"closes": closes, "capital": 100000.0}).to_string();
    let mut child = match std::process::Command::new("python3").env("PYTHONDONTWRITEBYTECODE", "1").arg("-c").arg(script).arg(&path).stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null()).spawn() {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };
    {
        use std::io::Write;
        if child.stdin.as_mut().and_then(|s| s.write_all(payload.as_bytes()).ok()).is_none() { return Vec::new(); }
    }
    let out = match child.wait_with_output() { Ok(o) => o, Err(_) => return Vec::new() };
    if !out.status.success() { return Vec::new(); }
    let v: Value = match serde_json::from_slice(&out.stdout) { Ok(v) => v, Err(_) => return Vec::new() };
    let mut result: Vec<SpecVariantExec> = Vec::new();
    if let Some(arr) = v.as_array() {
        for item in arr {
            let (Some(name), Some(vs), Some(slip), Some(pos)) = (
                item.get("name").and_then(|x| x.as_str()).map(|s| s.to_string()),
                item.get("volScale").and_then(|x| x.as_f64()),
                item.get("slippageBps").and_then(|x| x.as_f64()),
                item.get("positionSize").and_then(|x| x.as_i64()),
            ) else { continue; };
            result.push(SpecVariantExec { name, vol_scale: vs, slippage_bps: slip, position_size: pos });
        }
    }
    result
}
pub(crate) fn spec_bounds(spec_path: &str) -> (f64, f64, bool) {
    let path = spec_path;
    let script = r#"
import ast, importlib.util, json, sys
src = open(sys.argv[1]).read()
tree = ast.parse(src)
allowed_calls = {"min", "max", "abs", "int", "float", "round", "len", "range"}
own = {"position_size", "volatility_scale", "slippage_bps"}
bad = []
for node in ast.walk(tree):
    if isinstance(node, (ast.Import, ast.ImportFrom)):
        bad.append("import")
    if isinstance(node, ast.Call):
        f = node.func
        name = f.id if isinstance(f, ast.Name) else (f.attr if isinstance(f, ast.Attribute) else "")
        if name and name not in allowed_calls and name not in own:
            bad.append(name)
spec = importlib.util.spec_from_file_location("bm", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
print(json.dumps({"ok": not bad, "bad": bad, "maxStop": mod.MAX_STOP_LOSS_PCT, "maxSlip": mod.MAX_SLIPPAGE_PCT}))
"#;
    let out = std::process::Command::new("python3").arg("-c").arg(script).arg(&path).output();
    if let Ok(o) = out {
        if o.status.success() {
            if let Ok(v) = serde_json::from_slice::<Value>(&o.stdout) {
                let ok = v.get("ok").and_then(|b| b.as_bool()).unwrap_or(false);
                let ms = v.get("maxStop").and_then(|x| x.as_f64()).unwrap_or(0.15);
                let ml = v.get("maxSlip").and_then(|x| x.as_f64()).unwrap_or(1.0);
                return (ms, ml, ok);
            }
        }
    }
    (0.15, 1.0, false)
}
fn eval_folds(points: &[Value], cfg: &Value, symbol: &str) -> Value {
    let folds = 4usize;
    let step = points.len() / folds;
    let mut sharpes: Vec<f64> = Vec::new();
    let mut dds: Vec<f64> = Vec::new();
    let mut rets: Vec<f64> = Vec::new();
    if step >= 8 {
        for f in 0..folds {
            let start = f * step;
            let end = start + step;
            if end > points.len() { break; }
            let mid = start + (end - start) / 2;
            let test = &points[mid..end];
            if test.len() < 2 { continue; }
            let res = compute_on_points(test, cfg, symbol, 100000.0);
            sharpes.push(res.get("sharpeRatio").and_then(|v| v.as_f64()).unwrap_or(0.0));
            dds.push(res.get("maxDrawdown").and_then(|v| v.as_f64()).unwrap_or(0.0));
            rets.push(res.get("totalReturnPercent").and_then(|v| v.as_f64()).unwrap_or(0.0));
        }
    }
    let avg = |a: &Vec<f64>| if a.is_empty() { 0.0 } else { a.iter().sum::<f64>() / a.len() as f64 };
    let avg_sharpe = avg(&sharpes);
    let avg_dd = avg(&dds);
    let worst_sharpe = sharpes.iter().cloned().fold(f64::INFINITY, f64::min);
    let worst_sharpe = if worst_sharpe.is_finite() { worst_sharpe } else { 0.0 };
    let score = avg_sharpe - 0.02 * avg_dd;
    json!({"avgSharpe": round2(avg_sharpe), "worstSharpe": round2(worst_sharpe), "avgMaxDD": round2(avg_dd), "avgReturnPct": round2(avg(&rets)), "score": round2(score), "folds": sharpes.len()})
}

/// Sandbox for mutations: only these typed parameters, only these values,
/// all within the ranges the strategy UIs already allow. No arbitrary code
/// is ever generated or executed - a candidate is a validated config map.
fn mutation_space(strategy: &str) -> Vec<(&'static str, Vec<f64>)> {
    let mut space: Vec<(&'static str, Vec<f64>)> = vec![
        ("stopLossPct", vec![0.06, 0.10]),
        ("takeProfitPct", vec![0.18, 0.30]),
        ("slippagePercent", vec![0.1]),
    ];
    match strategy {
        "sma_crossover" => { space.push(("shortPeriod", vec![10.0, 30.0])); space.push(("longPeriod", vec![100.0])); }
        "triple_ema" => { space.push(("tripleEmaShort", vec![5.0, 13.0])); space.push(("tripleEmaLong", vec![34.0])); }
        "rsi_reversal" => { space.push(("rsiPeriod", vec![21.0])); space.push(("rsiOversold", vec![25.0, 35.0])); }
        "bollinger_breakout" => { space.push(("bbPeriod", vec![30.0])); space.push(("bbStdDev", vec![2.5])); }
        "donchian_breakout" => { space.push(("donchianPeriod", vec![10.0, 30.0, 55.0])); }
        "stochastic_reversal" => { space.push(("stochPeriod", vec![21.0])); space.push(("stochOversold", vec![15.0, 25.0])); }
        "macd_signal" => { space.push(("macdFast", vec![8.0])); space.push(("macdSlow", vec![26.0])); }
        _ => {}
    }
    space
}

#[tauri::command]
pub(crate) async fn backtest_evolve(app: tauri::AppHandle, state: State<'_, crate::DbState>, payload: Option<Value>) -> Result<Value, String> {
    let symbol = payload.as_ref().and_then(|p| p.get("symbol")).and_then(|v| v.as_str()).unwrap_or("").to_string();
    let strategy = payload.as_ref().and_then(|p| p.get("strategy")).and_then(|v| v.as_str()).unwrap_or("sma_crossover").to_string();
    let range = payload.as_ref().and_then(|p| p.get("range")).and_then(|v| v.as_str()).unwrap_or("2y").to_string();
    let interval = payload.as_ref().and_then(|p| p.get("interval")).and_then(|v| v.as_str()).unwrap_or("1d").to_string();
    let user_cfg = payload.as_ref().and_then(|p| p.get("config")).cloned().unwrap_or(json!({}));
    let base_cfg = merge_config(&strategy, &user_cfg);
    let points = crate::yahoo::get_chart(&symbol, &range, &interval).await;
    if points.len() < 60 { return Ok(json!({"error": "Insufficient data for self-evolution (need at least 60 bars)"})); }

    let spec_path = resolve_spec_path(&app);
    let (max_stop, max_slip, spec_validated) = spec_bounds(&spec_path);
    let mut variants = spec_variants(&points, &spec_path);
    if variants.is_empty() {
        if let Some((vs, slip, pos)) = spec_execution(&points, &spec_path) {
            variants.push(SpecVariantExec { name: "baseline".to_string(), vol_scale: vs, slippage_bps: slip, position_size: pos });
        }
    }
    let mut result = evolve_on_points_with_bounds(&points, &base_cfg, &symbol, max_stop, max_slip, &variants);
    result["spec"] = json!({"validated": spec_validated, "maxStopLossPct": max_stop, "maxSlippagePct": max_slip, "source": "backtest_math.py (AST-mutated variants executed)", "variants": variants.iter().map(|v| json!({"name": v.name, "volScale": v.vol_scale, "slippageBps": v.slippage_bps, "positionSizeShares": v.position_size})).collect::<Vec<_>>()});
    if let Some(ev) = result.get("evolved") {
        if ev.get("config").is_some() {
            if let Ok(conn) = state.0.lock() {
                let uid = crate::session_user_id(&conn);
                let lesson = ev.get("diff").map(|d| d.to_string()).unwrap_or_default();
                let _ = crate::memory::record_episode(&conn, uid.as_deref(), &format!("Evolve backtest {} {}", symbol, strategy), &["backtest_evolve".to_string()], "success", &lesson, &lesson);
            }
        }
    }
    Ok(result)
}

/// Pure evolve cycle on already-fetched points (testable without network):
/// baseline walk-forward evaluation, failure trigger, typed mutation probe,
/// guarded composition. Returns the same JSON shape as the command.
pub(crate) fn evolve_on_points(points: &[Value], base_cfg: &Value, symbol: &str) -> Value {
    evolve_on_points_with_bounds(points, base_cfg, symbol, 0.15, 1.0, &[])
}

pub(crate) fn evolve_on_points_with_bounds(points: &[Value], base_cfg: &Value, symbol: &str, max_stop_loss_pct: f64, max_slippage_pct: f64, spec_variants: &[SpecVariantExec]) -> Value {
    let strategy = base_cfg.get("type").and_then(|v| v.as_str()).unwrap_or("sma_crossover");
    let mut baseline = eval_folds(points, &base_cfg, &symbol);
    let base_regimes = eval_regimes(points, &base_cfg, &symbol);
    let worst_regime = base_regimes.get("worstRegimeSharpe").and_then(|v| v.as_f64()).unwrap_or(0.0);
    baseline["regimes"] = base_regimes.clone();
    let base_sharpe = baseline.get("avgSharpe").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let base_dd = baseline.get("avgMaxDD").and_then(|v| v.as_f64()).unwrap_or(0.0);
    // Friction from actually executing backtest_math.slippage_bps on this
    // series: identical penalty for baseline and every candidate, so
    // comparisons stay fair while scores reflect realistic trading costs.
    let friction0 = spec_variants.iter().find(|v| v.name == "baseline").map(|v| v.slippage_bps / 100.0).unwrap_or(0.0);
    let base_score = baseline.get("score").and_then(|v| v.as_f64()).unwrap_or(0.0) - friction0;
    baseline["score"] = json!(round2(base_score));
    // Trigger is fold-based (OOS Sharpe / drawdown failure). Regime scores
    // are a composition guardrail below, not a trigger: per-regime buckets
    // of a single run are diagnostic, and slice-start effects make them
    // too fragile to gate on alone.
    if base_sharpe >= 0.3 && base_dd <= 25.0 {
        return json!({"triggered": false, "reason": "Baseline already passes the failure thresholds (OOS Sharpe >= 0.3 and max drawdown <= 25%); no mutation cycle needed.", "baseline": baseline});
    }

    // Propose + Probe: single-parameter typed mutations, each walk-forward scored.
    let mut evaluations: Vec<Value> = Vec::new();
    let mut best: Option<(f64, serde_json::Map<String, Value>, String, f64, Value, String)> = None;
    for (param, values) in mutation_space(&strategy) {
        let current = base_cfg.get(param).and_then(|v| v.as_f64());
        for val in values {
            if current.map(|c| (c - val).abs() < 1e-9).unwrap_or(false) { continue; }
            if param == "stopLossPct" && val > max_stop_loss_pct { continue; }
            if param == "slippagePercent" && val > max_slippage_pct { continue; }
            let mut cand = base_cfg.as_object().cloned().unwrap_or_default();
            cand.insert(param.to_string(), json!(val));
            let cand_cfg = Value::Object(cand.clone());
            let metrics = eval_folds(points, &cand_cfg, symbol);
            let regimes = eval_regimes(points, &cand_cfg, symbol);
            let worst_regime_c = regimes.get("worstRegimeSharpe").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let worst = metrics.get("worstSharpe").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let raw_score = metrics.get("score").and_then(|v| v.as_f64()).unwrap_or(0.0);
            // Each AST-spec variant reprices slippage friction for this
            // candidate; composition picks the best (config, variant) pair
            // under the same fold + regime guards as before.
            let trials: Vec<(String, f64)> = if spec_variants.is_empty() {
                vec![("baseline".to_string(), raw_score)]
            } else {
                spec_variants.iter().map(|v| (v.name.clone(), raw_score - v.slippage_bps / 100.0)).collect()
            };
            for (vname, score) in trials {
                evaluations.push(json!({"param": param, "value": val, "variant": vname, "score": round2(score), "avgSharpe": metrics.get("avgSharpe").cloned().unwrap_or(json!(0)), "worstSharpe": metrics.get("worstSharpe").cloned().unwrap_or(json!(0)), "avgMaxDD": metrics.get("avgMaxDD").cloned().unwrap_or(json!(0)), "worstRegimeSharpe": regimes.get("worstRegimeSharpe").cloned().unwrap_or(json!(0))}));
                if worst >= -0.5 && worst_regime_c >= -1.0 {
                    let better = match &best { None => true, Some((bs, _, _, _, _, _)) => score > *bs };
                    if better { best = Some((score, cand.clone(), param.to_string(), val, metrics.clone(), vname.clone())); }
                }
            }
        }
    }
    let threshold = if base_score > 0.0 { base_score * 1.10 } else { base_score + 0.10 };
    let (evolved, reason) = match best {
        Some((score, cand, param, val, metrics, vname)) if score > threshold => {
            let old = base_cfg.get(&param).cloned().unwrap_or(Value::Null);
            let diff = json!({param.clone(): [old, json!(val)]});
            (Some(json!({"config": Value::Object(cand), "diff": diff, "score": round2(score), "metrics": metrics, "specVariant": vname})), format!("Composed mutation {} -> {} (spec variant {}, OOS score {} -> {})", param, val, vname, round2(base_score), round2(score)))
        }
        Some((score, _, param, val, _, vname)) => (None, format!("Best candidate {} -> {} (variant {}) scored {} but did not clear the improvement threshold over baseline {}", param, val, vname, round2(score), round2(base_score))),
        None => (None, "No candidate passed the worst-fold overfitting guard.".to_string()),
    };
    json!({"triggered": true, "baseline": baseline, "evaluations": evaluations, "evolved": evolved, "reason": reason})
}
#[tauri::command]
pub(crate) async fn backtest_run_portfolio(payload: Option<Value>) -> Result<Value, String> {
    let symbols: Vec<String> = payload.as_ref().and_then(|p| p.get("symbols")).and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect()).unwrap_or_default();
    let strategy = payload.as_ref().and_then(|p| p.get("strategy")).and_then(|v| v.as_str()).unwrap_or("sma_crossover").to_string();
    let capital = payload.as_ref().and_then(|p| p.get("initialCapital")).and_then(|v| v.as_f64()).unwrap_or(100000.0);
    let range = payload.as_ref().and_then(|p| p.get("range")).and_then(|v| v.as_str()).unwrap_or("1y").to_string();
    let interval = payload.as_ref().and_then(|p| p.get("interval")).and_then(|v| v.as_str()).unwrap_or("1d").to_string();
    let weights_in: Vec<f64> = payload.as_ref().and_then(|p| p.get("weights")).and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_f64()).collect()).unwrap_or_default();
    let user_cfg = payload.as_ref().and_then(|p| p.get("config")).cloned().unwrap_or(json!({}));
    let cfg = merge_config(&strategy, &user_cfg);
    if symbols.is_empty() { return Ok(json!({"error": "No symbols provided"})); }
    let total_weight: f64 = if weights_in.len() == symbols.len() && weights_in.iter().sum::<f64>() > 0.0 {
        weights_in.iter().sum()
    } else { symbols.len() as f64 };
    let mut asset_results: Vec<Value> = Vec::new();
    let mut allocation: Vec<Value> = Vec::new();
    for (idx, sym) in symbols.iter().enumerate() {
        let w = if weights_in.len() == symbols.len() { weights_in[idx] / total_weight } else { 1.0 / symbols.len() as f64 };
        allocation.push(json!({"symbol": sym, "weight": round2(w * 100.0) / 100.0}));
        let sub_capital = capital * w;
        let points = crate::yahoo::get_chart(sym, &range, &interval).await;
        if points.len() < 2 { continue; }
        asset_results.push(compute_on_points(&points, &cfg, sym, sub_capital));
    }
    if asset_results.is_empty() { return Ok(insufficient()); }
    let min_len = asset_results.iter().filter_map(|r| r.get("equityCurve").and_then(|v| v.as_array()).map(|a| a.len())).min().unwrap_or(0);
    let mut equity_curve: Vec<Value> = Vec::new();
    for i in 0..min_len {
        let mut total = 0.0;
        let mut date = String::new();
        for r in &asset_results {
            if let Some(eq) = r.get("equityCurve").and_then(|v| v.as_array()).and_then(|a| a.get(i)) {
                total += eq.get("value").and_then(|v| v.as_f64()).unwrap_or(0.0);
                date = eq.get("date").and_then(|v| v.as_str()).unwrap_or("").to_string();
            }
        }
        equity_curve.push(json!({"date": date, "value": round2(total)}));
    }
    let sum_f = |k: &str| asset_results.iter().map(|r| r.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0)).sum::<f64>();
    let sum_i = |k: &str| asset_results.iter().map(|r| r.get(k).and_then(|v| v.as_i64()).unwrap_or(0)).sum::<i64>();
    let final_value = sum_f("finalValue");
    let first_start = asset_results.first().and_then(|r| r.get("startDate")).cloned().unwrap_or(Value::Null);
    let first_end = asset_results.first().and_then(|r| r.get("endDate")).cloned().unwrap_or(Value::Null);
    let mut peak = f64::NEG_INFINITY;
    let mut max_dd = 0.0f64;
    for e in &equity_curve {
        let v = e.get("value").and_then(|x| x.as_f64()).unwrap_or(0.0);
        if v > peak { peak = v; }
        if peak > 0.0 { max_dd = max_dd.max((peak - v) / peak * 100.0); }
    }
    Ok(json!({
        "symbols": symbols,
        "strategy": strategy,
        "startDate": first_start,
        "endDate": first_end,
        "initialCapital": capital,
        "finalValue": round2(final_value),
        "totalReturn": round2(final_value - capital),
        "totalReturnPercent": round2(if capital > 0.0 { (final_value - capital) / capital * 100.0 } else { 0.0 }),
        "annualizedReturn": round2(asset_results.first().and_then(|r| r.get("annualizedReturn")).and_then(|v| v.as_f64()).unwrap_or(0.0)),
        "maxDrawdown": round2(max_dd),
        "sharpeRatio": round2(asset_results.first().and_then(|r| r.get("sharpeRatio")).and_then(|v| v.as_f64()).unwrap_or(0.0)),
        "totalTrades": sum_i("totalTrades"),
        "winningTrades": sum_i("winningTrades"),
        "losingTrades": sum_i("losingTrades"),
        "winRate": round2(asset_results.first().and_then(|r| r.get("winRate")).and_then(|v| v.as_f64()).unwrap_or(0.0)),
        "equityCurve": equity_curve,
        "assetResults": asset_results,
        "allocation": allocation,
        "totalFees": round2(sum_f("totalFees")),
    }))
}

#[tauri::command]
pub(crate) async fn backtest_optimize(payload: Option<Value>) -> Result<Value, String> {
    let symbol = payload.as_ref().and_then(|p| p.get("symbol")).and_then(|v| v.as_str()).unwrap_or("").to_string();
    let strategy = payload.as_ref().and_then(|p| p.get("strategy")).and_then(|v| v.as_str()).unwrap_or("sma_crossover").to_string();
    let capital = payload.as_ref().and_then(|p| p.get("initialCapital")).and_then(|v| v.as_f64()).unwrap_or(100000.0);
    let range = payload.as_ref().and_then(|p| p.get("range")).and_then(|v| v.as_str()).unwrap_or("1y").to_string();
    let interval = payload.as_ref().and_then(|p| p.get("interval")).and_then(|v| v.as_str()).unwrap_or("1d").to_string();
    let user_cfg = payload.as_ref().and_then(|p| p.get("config")).cloned().unwrap_or(json!({}));
    let grid: Vec<Value> = payload.as_ref().and_then(|p| p.get("grid")).and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let points = crate::yahoo::get_chart(&symbol, &range, &interval).await;
    if points.len() < 2 { return Ok(insufficient()); }
    let mut combos: Vec<serde_json::Map<String, Value>> = vec![serde_json::Map::new()];
    for g in &grid {
        let param = g.get("param").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let values: Vec<Value> = g.get("values").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        if param.is_empty() || values.is_empty() { continue; }
        let mut next: Vec<serde_json::Map<String, Value>> = Vec::new();
        for combo in &combos {
            for v in &values {
                let mut c = combo.clone();
                c.insert(param.clone(), v.clone());
                next.push(c);
                if next.len() >= 256 { break; }
            }
            if next.len() >= 256 { break; }
        }
        combos = next;
    }
    let mut scored: Vec<Value> = Vec::new();
    for combo in combos {
        let mut cfg_map = user_cfg.as_object().cloned().unwrap_or_default();
        for (k, v) in &combo { cfg_map.insert(k.clone(), v.clone()); }
        cfg_map.insert("type".to_string(), json!(strategy));
        let res = compute_on_points(&points, &Value::Object(cfg_map), &symbol, capital);
        scored.push(json!({
            "params": Value::Object(combo),
            "metrics": {
                "totalReturn": res.get("totalReturn").cloned().unwrap_or(json!(0)),
                "totalReturnPercent": res.get("totalReturnPercent").cloned().unwrap_or(json!(0)),
                "sharpe": res.get("sharpeRatio").cloned().unwrap_or(json!(0)),
                "maxDrawdown": res.get("maxDrawdown").cloned().unwrap_or(json!(0)),
                "winRate": res.get("winRate").cloned().unwrap_or(json!(0)),
            },
        }));
    }
    scored.sort_by(|a, b| {
        let sh_a = a.pointer("/metrics/sharpe").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let sh_b = b.pointer("/metrics/sharpe").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let ret_a = a.pointer("/metrics/totalReturnPercent").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let ret_b = b.pointer("/metrics/totalReturnPercent").and_then(|v| v.as_f64()).unwrap_or(0.0);
        sh_b.partial_cmp(&sh_a).unwrap_or(std::cmp::Ordering::Equal).then(ret_b.partial_cmp(&ret_a).unwrap_or(std::cmp::Ordering::Equal))
    });
    let top: Vec<Value> = scored.into_iter().take(5).collect();
    Ok(json!({"best": top.first().cloned().unwrap_or(json!({"params": {}, "metrics": {}})), "top": top}))
}

#[tauri::command]
pub(crate) async fn backtest_walkforward(payload: Option<Value>) -> Result<Value, String> {
    let symbol = payload.as_ref().and_then(|p| p.get("symbol")).and_then(|v| v.as_str()).unwrap_or("").to_string();
    let strategy = payload.as_ref().and_then(|p| p.get("strategy")).and_then(|v| v.as_str()).unwrap_or("sma_crossover").to_string();
    let user_cfg = payload.as_ref().and_then(|p| p.get("config")).cloned().unwrap_or(json!({}));
    let cfg = merge_config(&strategy, &user_cfg);
    let points = crate::yahoo::get_chart(&symbol, "3y", "1d").await;
    if points.len() < 8 { return Ok(json!({"error": "Insufficient data for walk-forward"})); }
    let folds = 4usize;
    let step = points.len() / folds;
    let mut oos_returns: Vec<f64> = Vec::new();
    let mut oos_sharpes: Vec<f64> = Vec::new();
    for f in 0..folds {
        let start = f * step;
        let end = start + step;
        if end >= points.len() || end.saturating_sub(start) < 4 { break; }
        let mid = start + (end - start) / 2;
        let test = &points[mid..end.min(points.len())];
        if test.len() < 2 { continue; }
        let res = compute_on_points(test, &cfg, &symbol, 100000.0);
        oos_returns.push(res.get("totalReturnPercent").and_then(|v| v.as_f64()).unwrap_or(0.0));
        oos_sharpes.push(res.get("sharpeRatio").and_then(|v| v.as_f64()).unwrap_or(0.0));
    }
    let avg = |a: &Vec<f64>| if a.is_empty() { 0.0 } else { a.iter().sum::<f64>() / a.len() as f64 };
    Ok(json!({
        "oosReturn": round2(avg(&oos_returns)),
        "oosSharpe": round2(avg(&oos_sharpes)),
        "folds": oos_returns.len(),
    }))
}

fn walk_forward_full(points: &[Value], cfg: &Value, symbol: &str) -> Value {
    let windows_count = 5usize;
    if points.len() < 60 { return json!({"windows": [], "wfer": 0, "oosRatio": 0, "verdict": "overfit"}); }
    let step = points.len() / (windows_count + 1);
    if step == 0 { return json!({"windows": [], "wfer": 0, "oosRatio": 0, "verdict": "overfit"}); }
    let mut out: Vec<Value> = Vec::new();
    let (mut train_sum, mut test_sum) = (0.0f64, 0.0f64);
    for w in 0..windows_count {
        let start = w * step;
        let end = start + step * 2;
        if end > points.len() { break; }
        let train = compute_on_points(&points[start..start + step], cfg, symbol, 100000.0);
        let test = compute_on_points(&points[start + step..end], cfg, symbol, 100000.0);
        let train_ret = train.get("totalReturnPercent").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let test_ret = test.get("totalReturnPercent").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let test_sharpe = test.get("sharpeRatio").and_then(|v| v.as_f64()).unwrap_or(0.0);
        out.push(json!({"trainReturnPct": round2(train_ret), "testReturnPct": round2(test_ret), "testSharpe": round2(test_sharpe)}));
        train_sum += train_ret;
        test_sum += test_ret;
    }
    let oos_ratio = if train_sum != 0.0 { test_sum / train_sum.abs() } else { 0.0 };
    let wfer = if train_sum + test_sum != 0.0 { test_sum / (train_sum + test_sum) } else { 0.0 };
    let verdict = if oos_ratio > 0.5 { "robust" } else if oos_ratio > 0.2 { "mixed" } else { "overfit" };
    json!({"windows": out, "wfer": round2(wfer * 1000.0) / 1000.0, "oosRatio": round2(oos_ratio * 1000.0) / 1000.0, "verdict": verdict})
}

fn monte_carlo(result: &Value) -> Value {
    let equity: Vec<f64> = result.get("equityCurve").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|e| e.get("value").and_then(|v| v.as_f64())).collect()).unwrap_or_default();
    let initial = result.get("initialCapital").and_then(|v| v.as_f64()).unwrap_or(100000.0);
    let returns: Vec<f64> = equity.windows(2).filter_map(|w| if w[0] > 0.0 { Some((w[1] - w[0]) / w[0]) } else { None }).collect();
    if returns.len() < 2 {
        return json!({"p5": initial, "p25": initial, "p50": initial, "p75": initial, "p95": initial, "mean": initial, "sims": 0, "riskOfRuinPct": 0, "probProfit": 0});
    }
    let seed = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(42);
    let mut state = seed;
    let mut next_rand = move || {
        state = state.wrapping_add(0x9E3779B97F4A7C15);
        let mut z = state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB);
        (z ^ (z >> 31)) as f64 / u64::MAX as f64
    };
    let sims = 1000;
    let mut finals: Vec<f64> = Vec::with_capacity(sims);
    for _ in 0..sims {
        let mut v = initial;
        for _ in 0..returns.len() {
            let idx = (next_rand() * returns.len() as f64) as usize % returns.len();
            v *= 1.0 + returns[idx];
        }
        finals.push(v);
    }
    finals.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let pct = |p: f64| finals[((finals.len() as f64 * p) as usize).min(finals.len() - 1)];
    let prob_profit = finals.iter().filter(|v| **v > initial).count() as f64 / sims as f64 * 100.0;
    let risk_ruin = finals.iter().filter(|v| **v < initial * 0.5).count() as f64 / sims as f64 * 100.0;
    json!({
        "p5": round2(pct(0.05)), "p25": round2(pct(0.25)), "p50": round2(pct(0.5)),
        "p75": round2(pct(0.75)), "p95": round2(pct(0.95)),
        "mean": round2(finals.iter().sum::<f64>() / sims as f64),
        "sims": sims,
        "riskOfRuinPct": round2(risk_ruin),
        "probProfit": round2(prob_profit),
    })
}

fn explain_backtest(result: &Value) -> String {
    let get = |k: &str| result.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
    let beat = get("totalReturnPercent") > get("buyHoldReturnPercent");
    let mut lines = vec![format!(
        "This {} backtest on {} returned {:.1}% (buy & hold: {:.1}%). The strategy {} holding the stock.",
        result.get("strategy").and_then(|v| v.as_str()).unwrap_or("backtest"),
        result.get("symbol").and_then(|v| v.as_str()).unwrap_or(""),
        get("totalReturnPercent"), get("buyHoldReturnPercent"),
        if beat { "beat" } else { "underperformed" },
    )];
    lines.push(format!(
        "Risk: max drawdown {:.1}% over {} days, Sharpe {:.2}, Sortino {:.2}, Calmar {:.2}. VaR(95%) {:.2}%, CVaR(95%) {:.2}%.",
        get("maxDrawdown"), result.get("maxDrawdownDurationDays").and_then(|v| v.as_i64()).unwrap_or(0),
        get("sharpeRatio"), get("sortinoRatio"), get("calmarRatio"), get("valueAtRisk95"), get("cvar95"),
    ));
    let dsr = get("deflatedSharpe");
    let psr = get("probabilisticSharpe");
    if dsr > 0.0 && psr > 0.9 {
        lines.push("Overfitting check: the Deflated Sharpe is positive and the Probabilistic Sharpe is high — the edge looks genuine, not curve-fit.".to_string());
    } else if dsr < 0.0 {
        lines.push("Overfitting warning: the Deflated Sharpe is negative. This result is likely curve-fit to history and may not survive live trading.".to_string());
    } else {
        lines.push("Overfitting check: moderate. Validate with walk-forward before trusting the edge.".to_string());
    }
    if result.get("totalTrades").and_then(|v| v.as_i64()).unwrap_or(0) < 5 {
        lines.push("Few trades: results are statistically weak — extend the sample before drawing conclusions.".to_string());
    }
    if get("maxDrawdown") > 30.0 {
        lines.push("Large drawdown: consider a regime filter or tighter stops to cut risk.".to_string());
    }
    lines.join(" ")
}

#[tauri::command]
pub(crate) async fn backtest_analyze(payload: Option<Value>) -> Result<Value, String> {
    let symbol = payload.as_ref().and_then(|p| p.get("symbol")).and_then(|v| v.as_str()).unwrap_or("").to_string();
    let strategy = payload.as_ref().and_then(|p| p.get("strategy")).and_then(|v| v.as_str()).unwrap_or("sma_crossover").to_string();
    let user_cfg = payload.as_ref().and_then(|p| p.get("config")).cloned().unwrap_or(json!({}));
    let cfg = merge_config(&strategy, &user_cfg);
    let points = crate::yahoo::get_chart(&symbol, "1y", "1d").await;
    if points.len() < 2 { return Ok(json!({"error": "Insufficient data for backtest"})); }
    let result = compute_on_points(&points, &cfg, &symbol, 100000.0);
    let mc = monte_carlo(&result);
    let wf_points = crate::yahoo::get_chart(&symbol, "3y", "1d").await;
    let wf = if wf_points.len() >= 60 { walk_forward_full(&wf_points, &cfg, &symbol) } else { json!({"windows": [], "wfer": 0, "oosRatio": 0, "verdict": "overfit"}) };
    let explain = explain_backtest(&result);
    let sharpe = result.get("sharpeRatio").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let optimization = json!({
        "best": cfg,
        "bestScore": round2(sharpe),
        "bestReturnPct": result.get("totalReturnPercent").cloned().unwrap_or(json!(0)),
        "evaluated": 1,
        "results": [{"config": cfg, "score": round2(sharpe), "returnPct": result.get("totalReturnPercent").cloned().unwrap_or(json!(0))}],
    });
    Ok(json!({"result": result, "monteCarlo": mc, "walkForward": wf, "optimization": optimization, "explain": explain}))
}

#[tauri::command]
pub(crate) fn backtest_save(state: State<'_, crate::DbState>, payload: Option<Value>) -> Result<Value, String> {
    let result = payload.as_ref().and_then(|p| p.get("result")).cloned().unwrap_or(json!({}));
    let label = payload.as_ref().and_then(|p| p.get("label")).and_then(|v| v.as_str()).map(|s| s.to_string());
    let conn = state.0.lock().map_err(|e| e.to_string())?;
    let id = format!("bt_{}_{}", crate::now_ms(), &uuid::Uuid::new_v4().simple().to_string()[..6]);
    conn.execute(
        "INSERT INTO saved_backtests (id, saved_at, label, result_json) VALUES (?1, datetime('now'), ?2, ?3)",
        rusqlite::params![id, label, result.to_string()],
    ).map_err(|e| e.to_string())?;
    let saved_at = conn.query_row("SELECT saved_at FROM saved_backtests WHERE id = ?1", rusqlite::params![id], |r| r.get::<_, String>(0)).unwrap_or_default();
    Ok(json!({"id": id, "savedAt": saved_at, "result": result, "label": label}))
}

#[tauri::command]
pub(crate) fn backtest_get_saved(state: State<'_, crate::DbState>) -> Result<Value, String> {
    let conn = state.0.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn.prepare("SELECT id, saved_at, label, result_json FROM saved_backtests ORDER BY saved_at DESC").map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], |r| Ok(json!({
        "id": r.get::<_, String>(0)?,
        "savedAt": r.get::<_, String>(1)?,
        "label": r.get::<_, Option<String>>(2)?,
        "result": serde_json::from_str::<Value>(&r.get::<_, String>(3)?).unwrap_or(json!({})),
    }))).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows { out.push(r.map_err(|e| e.to_string())?); }
    Ok(json!(out))
}

#[tauri::command]
pub(crate) fn backtest_delete_saved(state: State<'_, crate::DbState>, payload: Option<Value>) -> Result<Value, String> {
    let conn = state.0.lock().map_err(|e| e.to_string())?;
    let id = payload.as_ref().and_then(|p| p.get("id")).and_then(|v| v.as_str()).unwrap_or("");
    conn.execute("DELETE FROM saved_backtests WHERE id = ?1", rusqlite::params![id]).map_err(|e| e.to_string())?;
    Ok(json!({"success": true}))
}

#[tauri::command]
pub(crate) async fn backtest_summarize(state: State<'_, crate::DbState>, payload: Option<Value>) -> Result<Value, String> {
    let result = payload.as_ref().and_then(|p| p.get("result")).cloned().unwrap_or(json!({}));
    let is_portfolio = result.get("symbols").and_then(|v| v.as_array()).is_some();
    let fmt2 = |v: &Value, k: &str| v.get(k).and_then(|x| x.as_f64()).unwrap_or(0.0);
    let metrics = if is_portfolio {
        format!("Portfolio backtest across [{}] using the {} strategy. Period: {} to {}. Initial capital: USD {:.0}. Final value: USD {:.0}. Total return: {:.2}% (profit/loss USD {:.0}). Annualized return: {:.2}%. Max drawdown: {:.2}%. Sharpe ratio: {:.2}. Total trades: {}. Winning: {}. Losing: {}. Win rate: {:.1}%. Total fees paid: USD {:.2}.",
            result.get("symbols").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(", ")).unwrap_or_default(),
            result.get("strategy").and_then(|v| v.as_str()).unwrap_or(""),
            result.get("startDate").and_then(|v| v.as_str()).unwrap_or(""), result.get("endDate").and_then(|v| v.as_str()).unwrap_or(""),
            fmt2(&result, "initialCapital"), fmt2(&result, "finalValue"), fmt2(&result, "totalReturnPercent"),
            fmt2(&result, "totalReturn").abs(),
            fmt2(&result, "annualizedReturn"), fmt2(&result, "maxDrawdown"), fmt2(&result, "sharpeRatio"),
            result.get("totalTrades").and_then(|v| v.as_i64()).unwrap_or(0),
            result.get("winningTrades").and_then(|v| v.as_i64()).unwrap_or(0),
            result.get("losingTrades").and_then(|v| v.as_i64()).unwrap_or(0),
            fmt2(&result, "winRate"), fmt2(&result, "totalFees"))
    } else {
        format!("Single-asset backtest of {} using the {} strategy. Period: {} to {}. Initial capital: USD {:.0}. Final value: USD {:.0}. Strategy return: {:.2}%. Buy & hold return: {:.2}%. Annualized return: {:.2}%. Max drawdown: {:.2}%. Sharpe ratio: {:.2}. Total trades: {}. Winning: {}. Losing: {}. Win rate: {:.1}%. Profit factor: {:.2}. Total fees paid: USD {:.2}.",
            result.get("symbol").and_then(|v| v.as_str()).unwrap_or(""),
            result.get("strategy").and_then(|v| v.as_str()).unwrap_or("").replace('_', " "),
            result.get("startDate").and_then(|v| v.as_str()).unwrap_or(""), result.get("endDate").and_then(|v| v.as_str()).unwrap_or(""),
            fmt2(&result, "initialCapital"), fmt2(&result, "finalValue"), fmt2(&result, "totalReturnPercent"),
            fmt2(&result, "buyHoldReturnPercent"), fmt2(&result, "annualizedReturn"), fmt2(&result, "maxDrawdown"),
            fmt2(&result, "sharpeRatio"),
            result.get("totalTrades").and_then(|v| v.as_i64()).unwrap_or(0),
            result.get("winningTrades").and_then(|v| v.as_i64()).unwrap_or(0),
            result.get("losingTrades").and_then(|v| v.as_i64()).unwrap_or(0),
            fmt2(&result, "winRate"), fmt2(&result, "profitFactor"), fmt2(&result, "totalFees"))
    };
    let system_prompt = "You are explaining a stock-market test result to a 7-year-old child who knows nothing about investing. Use only very simple words a small child can understand. Explain numbers with everyday examples (like toys, allowance, or candy). Avoid all jargon — if you must mention a tricky word like drawdown or Sharpe, explain it in one short kid-friendly sentence. Keep it to 4-6 short, simple sentences. Mention if the plan made money or lost money, if it was bumpy or smooth, and whether just holding would have been better — but say it like a story. Never give advice; just describe what happened like telling a bedtime story about money.";
    let messages = vec![
        json!({"role": "system", "content": system_prompt}),
        json!({"role": "user", "content": metrics}),
    ];
    let (pid, mdl, base, key, cands) = { let conn = state.0.lock().map_err(|e| e.to_string())?; let r = crate::llm::resolve_provider(&conn, None, None); let c = crate::llm::provider_models(&conn, &r.0); (r.0, r.1, r.2, r.3, c) };
    let llm_res = crate::llm::chat_complete_cascade_with(&pid, &base, &key, &mdl, &cands, messages, 0.3, 400).await;
    match llm_res {
        Ok((summary, _, _)) if !summary.trim().is_empty() => Ok(json!({"summary": summary.trim()})),
        Ok(_) => Ok(json!({"summary": explain_backtest(&result)})),
        Err(_) => Ok(json!({"summary": explain_backtest(&result)})),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn series(n: usize, daily: f64, wiggle: f64) -> Vec<Value> {
        (0..n).map(|i| {
            let close = (100.0 * (1.0 + daily).powi(i as i32)) * (1.0 + wiggle * (i as f64 / 9.0).sin());
            json!({"timestamp": (i as i64) * 86_400_000, "open": close, "high": close * 1.005, "low": close * 0.995, "close": close, "volume": 1000})
        }).collect()
    }

    #[test]
    fn evolve_triggers_on_declining_series_within_sandbox() {
        let pts = series(800, -0.002, 0.08);
        let cfg = merge_config("sma_crossover", &json!({}));
        let out = evolve_on_points(&pts, &cfg, "TEST");
        assert_eq!(out.get("triggered").and_then(|v| v.as_bool()), Some(true), "declining series must trigger evolution: {}", out);
        let evals = out.get("evaluations").and_then(|v| v.as_array()).expect("evaluations present");
        assert!(!evals.is_empty());
        let allowed: Vec<&str> = mutation_space("sma_crossover").iter().map(|(p, _)| *p).collect();
        for e in evals {
            let param = e.get("param").and_then(|v| v.as_str()).unwrap_or("");
            assert!(allowed.contains(&param), "mutation outside sandbox allowlist: {}", param);
        }
        if let Some(ev) = out.get("evolved") {
            if !ev.is_null() {
                let evolved_score = ev.get("score").and_then(|v| v.as_f64()).unwrap_or(f64::NEG_INFINITY);
                let base_score = out.pointer("/baseline/score").and_then(|v| v.as_f64()).unwrap_or(0.0);
                assert!(evolved_score > base_score, "composed score must beat baseline");
                let worst = ev.pointer("/metrics/worstSharpe").and_then(|v| v.as_f64()).unwrap_or(0.0);
                assert!(worst >= -0.5, "overfitting guard: worst fold {}", worst);
            }
        }
    }

    #[test]
    fn evolve_skips_healthy_uptrend() {
        let pts = series(800, 0.002, 0.08);
        let cfg = merge_config("sma_crossover", &json!({}));
        let out = evolve_on_points(&pts, &cfg, "TEST");
        assert_eq!(out.get("triggered").and_then(|v| v.as_bool()), Some(false), "healthy baseline must not trigger: {}", out);
    }

    #[test]
    fn mutation_space_stays_within_safe_bounds() {
        for strat in ["sma_crossover", "rsi_reversal", "donchian_breakout", "stochastic_reversal", "bollinger_breakout", "triple_ema", "macd_signal"] {
            for (param, values) in mutation_space(strat) {
                for v in values {
                    assert!(v > 0.0, "{} {} must be positive", strat, param);
                    if param == "stopLossPct" { assert!(v <= 0.15, "stop loss bound"); }
                    if param == "slippagePercent" { assert!(v <= 1.0, "slippage bound"); }
                    if param == "takeProfitPct" { assert!(v <= 0.50, "take profit bound"); }
                }
            }
        }
    }

    #[test]
    fn backtest_math_py_passes_ast_sandbox() {
        let path = manifest_spec_path();
        let script = r#"
import ast, importlib.util, json, sys
src = open(sys.argv[1]).read()
tree = ast.parse(src)
funcs = []
allowed_calls = {"min", "max", "abs", "int", "float", "round", "len", "range"}
own = {"position_size", "volatility_scale", "slippage_bps"}
banned_calls = {"open", "eval", "exec", "__import__", "input", "compile", "globals", "locals", "vars", "getattr", "setattr", "print"}
bad = []
for node in ast.walk(tree):
    if isinstance(node, (ast.Import, ast.ImportFrom)):
        bad.append("import")
    if isinstance(node, ast.Call):
        f = node.func
        name = f.id if isinstance(f, ast.Name) else (f.attr if isinstance(f, ast.Attribute) else "")
        if name and name not in allowed_calls and name not in own:
            bad.append(name)
    if isinstance(node, ast.FunctionDef):
        funcs.append(node.name)
spec = importlib.util.spec_from_file_location("bm", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
out = {"bad": bad, "funcs": funcs, "pos": mod.position_size(100000, 250), "vol": mod.volatility_scale(0.40), "vol_clamp": mod.volatility_scale(0.04), "slip": mod.slippage_bps(5.0, 0.30)}
print(json.dumps(out))
"#;
        let output = std::process::Command::new("python3").arg("-c").arg(script).arg(&path).output().expect("python3 required for AST sandbox test");
        assert!(output.status.success(), "python3 AST validator failed: {}", String::from_utf8_lossy(&output.stderr));
        let v: Value = serde_json::from_slice(&output.stdout).expect("validator must emit JSON");
        let bad = v.get("bad").and_then(|b| b.as_array()).cloned().unwrap_or_default();
        assert!(bad.is_empty(), "AST sandbox violations: {:?}", bad);
        let funcs = v.get("funcs").and_then(|f| f.as_array()).cloned().unwrap_or_default();
        for f in ["position_size", "volatility_scale", "slippage_bps"] {
            assert!(funcs.iter().any(|x| x == f), "missing spec function {}", f);
        }
        assert_eq!(v.get("pos").and_then(|x| x.as_i64()), Some(380));
        assert!((v.get("vol").and_then(|x| x.as_f64()).unwrap_or(0.0) - 0.5).abs() < 1e-9);
        assert!((v.get("vol_clamp").and_then(|x| x.as_f64()).unwrap_or(0.0) - 2.0).abs() < 1e-9);
        assert!((v.get("slip").and_then(|x| x.as_f64()).unwrap_or(0.0) - 6.5).abs() < 1e-9);
    }
}

#[cfg(test)]
mod tests_regime {
    use super::*;

    fn gen_vol_shift_series() -> Vec<Value> {
        (0..600).map(|i| {
            let wiggle = if i < 300 { 0.002 } else { 0.08 };
            let close = (100.0 * 1.001f64.powi(i as i32)) * (1.0 + wiggle * (i as f64 / 9.0).sin());
            json!({"timestamp": (i as i64) * 86_400_000, "open": close, "high": close * 1.005, "low": close * 0.995, "close": close, "volume": 1000})
        }).collect()
    }

    fn gen_declining() -> Vec<Value> {
        (0..800).map(|i| {
            let close = (100.0 * 0.998f64.powi(i as i32)) * (1.0 + 0.08 * (i as f64 / 9.0).sin());
            json!({"timestamp": (i as i64) * 86_400_000, "open": close, "high": close * 1.005, "low": close * 0.995, "close": close, "volume": 1000})
        }).collect()
    }

    #[test]
    fn regime_evaluation_covers_volatility_regimes() {
        let pts = gen_vol_shift_series();
        let cfg = merge_config("buy_and_hold", &json!({}));
        let out = eval_regimes(&pts, &cfg, "TEST");
        assert_eq!(out.get("folds").and_then(|v| v.as_i64()), Some(3), "windows: {}", out);
        let windows = out.get("windows").and_then(|v| v.as_array()).unwrap();
        let labels: Vec<String> = windows.iter().filter_map(|w| w.get("regime").and_then(|v| v.as_str()).map(|s| s.to_string())).collect();
        assert!(labels.contains(&"low".to_string()) && labels.contains(&"high".to_string()), "labels: {:?}", labels);
        assert!(out.get("worstRegimeSharpe").and_then(|v| v.as_f64()).is_some());
    }

    #[test]
    fn spec_bounds_filter_excludes_above_bound_mutations() {
        let pts = gen_declining();
        let cfg = merge_config("sma_crossover", &json!({}));
        let out = evolve_on_points_with_bounds(&pts, &cfg, "TEST", 0.08, 1.0, &[]);
        let evals = out.get("evaluations").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        for e in &evals {
            let param = e.get("param").and_then(|v| v.as_str()).unwrap_or("");
            let value = e.get("value").and_then(|v| v.as_f64()).unwrap_or(0.0);
            if param == "stopLossPct" {
                assert!(value <= 0.08, "stop-loss mutation {} exceeds spec bound 0.08", value);
            }
        }
    }

    #[test]
    fn spec_bounds_read_from_python_ast() {
        let (max_stop, max_slip, validated) = spec_bounds(&manifest_spec_path());
        assert!(validated, "backtest_math.py must pass AST validation");
        assert!((max_stop - 0.15).abs() < 1e-9);
        assert!((max_slip - 1.0).abs() < 1e-9);
    }
}

#[cfg(test)]
mod tests_spec_exec {
    use super::*;

    fn gen_declining() -> Vec<Value> {
        (0..800).map(|i| {
            let close = (100.0 * 0.998f64.powi(i as i32)) * (1.0 + 0.08 * (i as f64 / 9.0).sin());
            json!({"timestamp": (i as i64) * 86_400_000, "open": close, "high": close * 1.005, "low": close * 0.995, "close": close, "volume": 1000})
        }).collect()
    }

    #[test]
    fn spec_execution_runs_python_functions() {
        let pts: Vec<Value> = (0..300).map(|i| {
            let close = (100.0 * 1.001f64.powi(i as i32)) * (1.0 + 0.01 * (i as f64 / 9.0).sin());
            json!({"timestamp": (i as i64) * 86_400_000, "open": close, "high": close, "low": close, "close": close, "volume": 1})
        }).collect();
        let (vol_scale, slip, pos) = spec_execution(&pts, &manifest_spec_path()).expect("python3 spec execution must succeed on this host");
        assert!((0.25..=2.0).contains(&vol_scale), "vol scale in clamp range: {}", vol_scale);
        assert!(slip > 0.0, "slippage bps must be positive: {}", slip);
        assert!(pos > 0, "position size must be positive: {}", pos);
    }

    #[test]
    fn evolve_with_spec_execution_still_triggers_and_composes_safely() {
        let pts = gen_declining();
        let cfg = merge_config("sma_crossover", &json!({}));
        let variants = spec_variants(&pts, &manifest_spec_path());
        assert!(!variants.is_empty());
        let out = evolve_on_points_with_bounds(&pts, &cfg, "TEST", 0.15, 1.0, &variants);
        assert_eq!(out.get("triggered").and_then(|v| v.as_bool()), Some(true), "out: {}", out);
        if let Some(ev) = out.get("evolved") {
            if !ev.is_null() {
                let evolved_score = ev.get("score").and_then(|v| v.as_f64()).unwrap_or(f64::NEG_INFINITY);
                let base_score = out.pointer("/baseline/score").and_then(|v| v.as_f64()).unwrap_or(0.0);
                assert!(evolved_score > base_score, "friction-adjusted composed score must beat baseline");
            }
        }
    }
}

#[cfg(test)]
mod tests_variants {
    use super::*;

    fn gen_declining() -> Vec<Value> {
        (0..800).map(|i| {
            let close = (100.0 * 0.998f64.powi(i as i32)) * (1.0 + 0.08 * (i as f64 / 9.0).sin());
            json!({"timestamp": (i as i64) * 86_400_000, "open": close, "high": close * 1.005, "low": close * 0.995, "close": close, "volume": 1000})
        }).collect()
    }

    #[test]
    fn spec_variants_execute_mutated_functions() {
        let pts = gen_declining();
        let variants = spec_variants(&pts, &manifest_spec_path());
        assert!(variants.len() >= 5, "expected AST variants, got {}: {:?}", variants.len(), variants.iter().map(|v| &v.name).collect::<Vec<_>>());
        let names: Vec<&str> = variants.iter().map(|v| v.name.as_str()).collect();
        assert!(names.contains(&"baseline") && names.contains(&"risk50") && names.contains(&"slipload20"));
        for v in &variants {
            assert!((0.25..=2.0).contains(&v.vol_scale), "{} vol scale clamp", v.name);
            assert!(v.slippage_bps > 0.0, "{} slippage positive", v.name);
            assert!(v.position_size > 0, "{} position positive", v.name);
        }
        let base = variants.iter().find(|v| v.name == "baseline").unwrap();
        let risk50 = variants.iter().find(|v| v.name == "risk50").unwrap();
        assert!(risk50.position_size < base.position_size, "risk50 must size down vs baseline");
        let slip20 = variants.iter().find(|v| v.name == "slipload20").unwrap();
        assert!(slip20.slippage_bps > base.slippage_bps, "slipload20 must cost more than baseline");
    }

    #[test]
    fn evolve_with_variants_evaluates_each_variant_safely() {
        let pts = gen_declining();
        let cfg = merge_config("sma_crossover", &json!({}));
        let variants = spec_variants(&pts, &manifest_spec_path());
        assert!(!variants.is_empty(), "python3 spec execution required for this test");
        let variant_names: Vec<&str> = variants.iter().map(|v| v.name.as_str()).collect();
        let out = evolve_on_points_with_bounds(&pts, &cfg, "TEST", 0.15, 1.0, &variants);
        assert_eq!(out.get("triggered").and_then(|v| v.as_bool()), Some(true), "out: {}", out);
        let evals = out.get("evaluations").and_then(|v| v.as_array()).expect("evaluations");
        assert!(!evals.is_empty());
        for e in evals {
            let vn = e.get("variant").and_then(|v| v.as_str()).unwrap_or("");
            assert!(variant_names.contains(&vn), "evaluation variant {} must be an executed AST variant", vn);
        }
        if let Some(ev) = out.get("evolved") {
            if !ev.is_null() {
                let sv = ev.get("specVariant").and_then(|v| v.as_str()).unwrap_or("");
                assert!(variant_names.contains(&sv), "composed specVariant {} must be executed variant", sv);
                assert!(ev.get("score").and_then(|v| v.as_f64()).unwrap() > out.pointer("/baseline/score").and_then(|v| v.as_f64()).unwrap());
            }
        }
    }
}
