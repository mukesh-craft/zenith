# Canonical backtest math spec (AST-sandboxed mutation target).
#
# This file is the reference definition of the three risk formulas the
# self-evolving backtester mutates: position sizing, volatility scaling,
# and slippage modeling. It contains NO imports and calls only allowlisted
# pure builtins (min/max/abs/int/float/round) - enforced by the Rust test
# backtest_math_py_passes_ast_sandbox, which parses this file's AST and
# rejects imports, banned calls, and any function outside the spec.
# The production engine applies the same formulas through typed,
# schema-validated Rust parameters (see mutation_space in backtest.rs);
# this module is the human-auditable source of truth they mirror.

MAX_STOP_LOSS_PCT = 0.15
MAX_SLIPPAGE_PCT = 1.0


def position_size(capital, price, risk_fraction=0.95):
    """Whole shares affordable while risking risk_fraction of capital."""
    if price <= 0 or capital <= 0:
        return 0
    return int(capital * risk_fraction // price)


def volatility_scale(realized_vol, target_vol=0.20):
    """Scale exposure toward a target volatility, clamped to [0.25, 2.0]."""
    if realized_vol <= 0:
        return 1.0
    return min(2.0, max(0.25, target_vol / realized_vol))


def slippage_bps(base_bps, realized_vol):
    """Effective slippage: base bps inflated by realized volatility."""
    if base_bps <= 0:
        return 0.0
    vol = realized_vol if realized_vol > 0 else 0.0
    return round(base_bps * (1.0 + vol), 2)
