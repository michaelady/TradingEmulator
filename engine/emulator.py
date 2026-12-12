#!/usr/bin/env python3
"""Paper-trading emulator.

Emulated orders only. This process never talks to a brokerage and never
places a live order. It reads a portfolio, prices it, and writes a
simulation-state.json file the web desk can import.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from statistics import stdev

WINDOW = {"3M": 63, "6M": 126, "1Y": 252, "2Y": 504}
TRADING_DAYS = 252
QTY_EPS = 1e-6
NOTIONAL_EPS = 0.5

DEFAULT_FX = {"USD": 0.88, "EUR": 0.94, "GBP": 1.12, "CHF": 1.0}
DEFAULT_PARAMS = {
    "commissionFlat": 1.0,
    "commissionBps": 5.0,
    "slippageBps": 5.0,
    "maxPositionWeight": 0.25,
    "cashReserve": 0.05,
    "trailingStop": 0.12,
    "cadence": "weekly",
    "startingCash": 25000.0,
}

STRATEGIES = ("adaptive", "momentum", "meanrev", "trend", "buyhold")


def currency_of_symbol(symbol: str) -> str:
    s = symbol.strip().upper()
    if s.endswith(".SW") or s == "^SSMI":
        return "CHF"
    if s.endswith(".DE") or s.endswith(".AS") or s.endswith(".F") or s.endswith(".PA"):
        return "EUR"
    if s.endswith(".L"):
        return "GBP"
    return "USD"


def sanitize_fx(fx: dict | None) -> dict:
    raw = fx or {}
    out = {}
    for key, fallback in DEFAULT_FX.items():
        try:
            value = float(raw.get(key, fallback))
        except (TypeError, ValueError):
            value = fallback
        out[key] = value if value > 0 else fallback
    out["CHF"] = 1.0
    return out


def to_base(amount: float, currency: str, fx: dict, base: str) -> float:
    table = sanitize_fx(fx)
    return amount * table[currency] / table[base]


def parse_number(raw: str | None) -> float | None:
    if raw is None:
        return None
    s = raw.strip()
    if not s or s == "--" or s.lower() == "n/a" or s == "-":
        return None
    s = s.replace("$", "").replace(",", "").replace(" ", "").replace("%", "")
    if s.startswith("(") and s.endswith(")"):
        s = "-" + s[1:-1]
    try:
        value = float(s)
    except ValueError:
        return None
    return value if math.isfinite(value) else None


def parse_date(raw: str | None) -> str | None:
    if raw is None:
        return None
    s = raw.strip()
    if not s:
        return None
    if len(s) == 8 and s.isdigit():
        return f"{s[0:4]}-{s[4:6]}-{s[6:8]}"
    if len(s) >= 10 and s[4] == "-" and s[7] == "-":
        return s[:10]
    parts = s.split("/")
    if len(parts) == 3 and len(parts[2]) == 4:
        month, day, year = parts
        if month.isdigit() and day.isdigit():
            return f"{year}-{int(month):02d}-{int(day):02d}"
    return None


def parse_side(raw: str | None, quantity: float) -> str:
    s = (raw or "").strip().upper()
    if "SELL" in s or s == "S":
        return "SELL"
    if "BUY" in s or s == "B":
        return "BUY"
    if quantity < 0:
        return "SELL"
    return "BUY"


def parse_csv(text: str) -> list[list[str]]:
    rows: list[list[str]] = []
    row: list[str] = []
    field: list[str] = []
    in_quotes = False
    src = text.lstrip("\ufeff")
    i = 0
    while i < len(src):
        ch = src[i]
        if in_quotes:
            if ch == '"':
                if i + 1 < len(src) and src[i + 1] == '"':
                    field.append('"')
                    i += 1
                else:
                    in_quotes = False
            else:
                field.append(ch)
            i += 1
            continue
        if ch == '"':
            in_quotes = True
        elif ch == ",":
            row.append("".join(field))
            field = []
        elif ch == "\n":
            row.append("".join(field))
            field = []
            if not (len(row) == 1 and row[0].strip() == ""):
                rows.append(row)
            row = []
        elif ch != "\r":
            field.append(ch)
        i += 1
    if field or row:
        row.append("".join(field))
        if not (len(row) == 1 and row[0].strip() == ""):
            rows.append(row)
    return rows


_HEADER = {
    "symbol": "symbol",
    "currentprice": "currentPrice",
    "date": "date",
    "time": "time",
    "change": "change",
    "open": "open",
    "high": "high",
    "low": "low",
    "volume": "volume",
    "tradedate": "tradeDate",
    "purchaseprice": "purchasePrice",
    "quantity": "quantity",
    "qty": "quantity",
    "shares": "quantity",
    "commission": "commission",
    "highlimit": "highLimit",
    "lowlimit": "lowLimit",
    "comment": "comment",
    "transactiontype": "transactionType",
    "type": "transactionType",
    "action": "transactionType",
}


def _norm_header(value: str) -> str:
    return "".join(ch for ch in value.replace("\ufeff", "").strip().lower() if ch not in " _")


def parse_lots(text: str, source: str = "CSV") -> tuple[list[dict], list[str]]:
    table = parse_csv(text)
    if len(table) < 2:
        raise ValueError(f"{source} has no data rows.")
    headers = [_HEADER.get(_norm_header(cell), _norm_header(cell)) for cell in table[0]]
    if "symbol" not in headers or "quantity" not in headers:
        raise ValueError(f"{source} is missing Symbol and Quantity columns.")
    if "purchasePrice" not in headers:
        raise ValueError(f"{source} is missing a Purchase Price column.")
    warnings: list[str] = []
    lots: list[dict] = []
    for r, cells in enumerate(table[1:], start=2):
        if all(not cell.strip() for cell in cells):
            continue

        def get(key: str) -> str:
            if key not in headers:
                return ""
            idx = headers.index(key)
            return cells[idx] if idx < len(cells) else ""

        symbol = get("symbol").strip().upper()
        if not symbol:
            warnings.append(f"Row {r}: skipped a line with an empty symbol.")
            continue
        qty_raw = parse_number(get("quantity"))
        if qty_raw is None or qty_raw == 0:
            warnings.append(f"Row {r} ({symbol}): skipped because quantity is empty or zero.")
            continue
        lots.append(
            {
                "symbol": symbol,
                "tradeDate": parse_date(get("tradeDate")) or parse_date(get("date")),
                "purchasePrice": parse_number(get("purchasePrice")) or 0.0,
                "quantity": abs(qty_raw),
                "commission": abs(parse_number(get("commission")) or 0.0),
                "side": parse_side(get("transactionType"), qty_raw),
                "comment": get("comment").strip(),
                "row": r,
            }
        )
    if not lots:
        raise ValueError(f"{source} did not contain any usable lots.")
    return lots, warnings


def aggregate_lots(lots: list[dict]) -> dict:
    warnings: list[str] = []
    ordered = sorted(enumerate(lots), key=lambda item: (item[1].get("tradeDate") or "0000-01-01", item[0]))
    book: dict[str, dict] = {}
    for _, lot in ordered:
        entry = book.setdefault(
            lot["symbol"],
            {"symbol": lot["symbol"], "quantity": 0.0, "cost": 0.0, "realized": 0.0, "comment": ""},
        )
        if lot.get("comment"):
            entry["comment"] = lot["comment"]
        if lot["side"] == "BUY":
            entry["cost"] += lot["purchasePrice"] * lot["quantity"] + lot["commission"]
            entry["quantity"] += lot["quantity"]
            continue
        if entry["quantity"] <= QTY_EPS:
            warnings.append(f"{lot['symbol']}: ignored a sell of {lot['quantity']} with no open shares.")
            continue
        sell_qty = min(lot["quantity"], entry["quantity"])
        if sell_qty + QTY_EPS < lot["quantity"]:
            warnings.append(
                f"{lot['symbol']}: sell of {lot['quantity']} clamped to the {sell_qty} shares that were open."
            )
        avg = entry["cost"] / entry["quantity"]
        entry["realized"] += (lot["purchasePrice"] - avg) * sell_qty - lot["commission"]
        entry["cost"] -= avg * sell_qty
        entry["quantity"] -= sell_qty
        if entry["quantity"] < 1e-8:
            entry["quantity"] = 0.0
            entry["cost"] = 0.0
    holdings = []
    closed = []
    for symbol in sorted(book):
        entry = book[symbol]
        currency = currency_of_symbol(symbol)
        if entry["quantity"] > 1e-8:
            holdings.append(
                {
                    "symbol": symbol,
                    "quantity": round(entry["quantity"], 6),
                    "avgCost": entry["cost"] / entry["quantity"],
                    "currency": currency,
                    "locked": False,
                    "realizedPnl": entry["realized"],
                    "comment": entry["comment"] or None,
                }
            )
        elif abs(entry["realized"]) > 1e-8:
            closed.append({"symbol": symbol, "realizedPnl": entry["realized"], "currency": currency})
    return {"holdings": holdings, "closed": closed, "lots": len(lots), "warnings": warnings}


def parse_portfolio_csv(texts: list[str]) -> dict:
    lots: list[dict] = []
    warnings: list[str] = []
    for index, text in enumerate(texts, start=1):
        parsed, parsed_warnings = parse_lots(text, f"File {index}" if len(texts) > 1 else "CSV")
        lots.extend(parsed)
        warnings.extend(parsed_warnings)
    result = aggregate_lots(lots)
    result["warnings"] = warnings + result["warnings"]
    return result


def sma(values: list[float], period: int) -> list[float | None]:
    out: list[float | None] = [None] * len(values)
    total = 0.0
    for i, value in enumerate(values):
        total += value
        if i >= period:
            total -= values[i - period]
        if i >= period - 1:
            out[i] = total / period
    return out


def ema(values: list[float], period: int) -> list[float | None]:
    out: list[float | None] = [None] * len(values)
    if len(values) < period or period <= 0:
        return out
    prev = sum(values[:period]) / period
    out[period - 1] = prev
    k = 2 / (period + 1)
    for i in range(period, len(values)):
        prev = values[i] * k + prev * (1 - k)
        out[i] = prev
    return out


def sample_stdev(values: list[float]) -> float:
    if len(values) < 2:
        return 0.0
    return stdev(values)


def rsi(closes: list[float], period: int = 14) -> list[float | None]:
    out: list[float | None] = [None] * len(closes)
    if len(closes) <= period:
        return out
    gain = loss = 0.0
    for i in range(1, period + 1):
        change = closes[i] - closes[i - 1]
        if change >= 0:
            gain += change
        else:
            loss -= change
    avg_gain = gain / period
    avg_loss = loss / period

    def to_rsi() -> float:
        if avg_loss == 0:
            return 100.0
        return 100 - 100 / (1 + avg_gain / avg_loss)

    out[period] = to_rsi()
    for i in range(period + 1, len(closes)):
        change = closes[i] - closes[i - 1]
        g = change if change > 0 else 0.0
        loss_step = -change if change < 0 else 0.0
        avg_gain = (avg_gain * (period - 1) + g) / period
        avg_loss = (avg_loss * (period - 1) + loss_step) / period
        out[i] = to_rsi()
    return out


def bollinger(values: list[float], period: int = 20, mult: float = 2.0) -> tuple[list[float | None], list[float | None]]:
    upper: list[float | None] = [None] * len(values)
    lower: list[float | None] = [None] * len(values)
    for i in range(period - 1, len(values)):
        window = values[i - period + 1 : i + 1]
        mid = sum(window) / period
        sd = sample_stdev(window)
        upper[i] = mid + mult * sd
        lower[i] = mid - mult * sd
    return upper, lower


def momentum(closes: list[float], lookback: int) -> list[float | None]:
    out: list[float | None] = [None] * len(closes)
    for i in range(lookback, len(closes)):
        base = closes[i - lookback]
        out[i] = closes[i] / base - 1 if base else None
    return out


def realized_vol(closes: list[float], period: int = 20) -> list[float | None]:
    out: list[float | None] = [None] * len(closes)
    for i in range(period, len(closes)):
        rets = []
        for j in range(i - period + 1, i + 1):
            prev = closes[j - 1]
            rets.append(closes[j] / prev - 1 if prev else 0.0)
        out[i] = sample_stdev(rets) * math.sqrt(TRADING_DAYS)
    return out


def true_ranges(bars: list[dict]) -> list[float]:
    out = []
    for i, bar in enumerate(bars):
        if i == 0:
            out.append(bar["high"] - bar["low"])
            continue
        prev = bars[i - 1]["close"]
        out.append(max(bar["high"] - bar["low"], abs(bar["high"] - prev), abs(bar["low"] - prev)))
    return out


def wilder(values: list[float], period: int) -> list[float | None]:
    out: list[float | None] = [None] * len(values)
    if len(values) < period:
        return out
    prev = sum(values[:period]) / period
    out[period - 1] = prev
    for i in range(period, len(values)):
        prev = (prev * (period - 1) + values[i]) / period
        out[i] = prev
    return out


def build_indicators(bars: list[dict]) -> dict[str, list[float | None]]:
    closes = [bar["close"] for bar in bars]
    upper, lower = bollinger(closes)
    return {
        "rsi14": rsi(closes),
        "ema20": ema(closes, 20),
        "ema50": ema(closes, 50),
        "sma60": sma(closes, 60),
        "sma100": sma(closes, 100),
        "bbUpper": upper,
        "bbLower": lower,
        "atr14": wilder(true_ranges(bars), 14),
        "mom20": momentum(closes, 20),
        "mom60": momentum(closes, 60),
        "mom126": momentum(closes, 126),
        "vol20": realized_vol(closes),
    }


def allocate_weights(sleeve: dict[str, float], investable: float, max_weight: float) -> dict[str, float]:
    entries = [(k, v) for k, v in sleeve.items() if v > 0]
    if not entries or investable <= 1e-12 or max_weight <= 1e-12:
        return {}
    total = sum(v for _, v in entries)
    scale = 1 / total if total > 1 else 1
    weights = {k: v * scale * investable for k, v in entries}
    capped: set[str] = set()
    for _ in range(len(entries) + 2):
        over = [k for k, v in weights.items() if k not in capped and v > max_weight + 1e-12]
        if not over:
            break
        excess = 0.0
        for key in over:
            excess += weights[key] - max_weight
            weights[key] = max_weight
            capped.add(key)
        free = [k for k in weights if k not in capped]
        if not free or excess <= 0:
            break
        free_sum = sum(weights[k] for k in free)
        if free_sum <= 1e-12:
            add = excess / len(free)
            for key in free:
                weights[key] += add
        else:
            for key in free:
                weights[key] += excess * weights[key] / free_sum
    cleaned = {}
    for key, value in weights.items():
        if value > max_weight:
            value = max_weight
        if value > 1e-12:
            cleaned[key] = value
    return cleaned


def _proportional(scores: dict[str, float]) -> dict[str, float]:
    total = sum(v for v in scores.values() if v > 0)
    if total <= 0:
        return {}
    return {k: v / total for k, v in scores.items() if v > 0}


def adaptive_decision(ctx) -> tuple[dict[str, float], dict[str, str]]:
    scores: dict[str, float] = {}
    rsis: dict[str, float] = {}
    moms: list[float] = []
    for symbol in ctx.symbols:
        if ctx.cooling(symbol):
            continue
        mom20, mom60, vol, rsi14 = ctx.ind(symbol, "mom20"), ctx.ind(symbol, "mom60"), ctx.ind(symbol, "vol20"), ctx.ind(symbol, "rsi14")
        close = ctx.close(symbol)
        if None in (mom20, mom60, vol, rsi14, close):
            continue
        moms.append(mom60)
        trend = ctx.ind(symbol, "sma100")
        if trend is None:
            trend = ctx.ind(symbol, "sma60")
        score = 0.65 * mom60 + 0.35 * mom20 - 0.25 * vol
        if trend is not None and close < trend and mom60 < 0:
            score = min(score, 0)
        if score <= 0 or vol <= 1e-8:
            continue
        scores[symbol] = score / vol
        rsis[symbol] = rsi14
    sleeve = _proportional(scores)
    defensive = bool(moms) and sum(moms) / len(moms) < -0.08
    notes = {}
    for symbol in list(sleeve):
        rsi14 = rsis[symbol]
        if rsi14 > 74:
            sleeve[symbol] *= 0.45
        elif rsi14 < 30:
            sleeve[symbol] *= 1.1
        notes[symbol] = f"Adaptive multi-factor, inverse-vol size, RSI {rsi14:.0f}" + (", defensive regime" if defensive else ", risk-on")
    total = sum(sleeve.values())
    if total > 1:
        for symbol in sleeve:
            sleeve[symbol] /= total
    if defensive:
        for symbol in list(sleeve):
            sleeve[symbol] *= 0.35
    return sleeve, notes


def momentum_decision(ctx) -> tuple[dict[str, float], dict[str, str]]:
    ranked = []
    for symbol in ctx.symbols:
        if ctx.cooling(symbol):
            continue
        mom = ctx.ind(symbol, "mom126")
        if mom is None:
            mom = ctx.ind(symbol, "mom60")
        vol = ctx.ind(symbol, "vol20")
        if mom is None or vol is None or mom <= 0 or vol <= 1e-8:
            continue
        ranked.append((symbol, mom / vol))
    ranked.sort(key=lambda item: (-item[1], item[0]))
    if not ranked:
        return {}, {}
    slots = min(4, max(1, math.ceil(len(ranked) / 3)))
    picked = ranked[:slots]
    weight = 1 / len(picked)
    sleeve = {}
    notes = {}
    for index, (symbol, _score) in enumerate(picked, start=1):
        sleeve[symbol] = weight
        notes[symbol] = f"Momentum rotation rank {index} of {len(ranked)}, risk-adjusted 6-month momentum"
    return sleeve, notes


def mean_reversion_decision(ctx) -> tuple[dict[str, float], dict[str, str]]:
    rows = []
    for symbol in ctx.symbols:
        if ctx.cooling(symbol):
            continue
        close, sma60, rsi14 = ctx.close(symbol), ctx.ind(symbol, "sma60"), ctx.ind(symbol, "rsi14")
        if close is None or sma60 is None or rsi14 is None or close <= sma60:
            continue
        lower, upper = ctx.ind(symbol, "bbLower"), ctx.ind(symbol, "bbUpper")
        intensity, reason = 0.4, "uptrend, neutral band"
        if rsi14 < 35 or (lower is not None and close < lower):
            intensity, reason = 1.0, "oversold pullback in an uptrend"
        elif rsi14 > 70 or (upper is not None and close > upper):
            intensity, reason = 0.0, "overbought extension trimmed to cash"
        rows.append((symbol, intensity, reason))
    if not rows:
        return {}, {}
    slot = 1 / len(rows)
    sleeve, notes = {}, {}
    for symbol, intensity, reason in rows:
        if intensity <= 0:
            continue
        sleeve[symbol] = slot * intensity
        notes[symbol] = f"Mean reversion: {reason}"
    return sleeve, notes


def trend_decision(ctx) -> tuple[dict[str, float], dict[str, str]]:
    scores, notes = {}, {}
    for symbol in ctx.symbols:
        if ctx.cooling(symbol):
            continue
        close = ctx.close(symbol)
        ema20, ema50, atr = ctx.ind(symbol, "ema20"), ctx.ind(symbol, "ema50"), ctx.ind(symbol, "atr14")
        if close is None or ema20 is None or ema50 is None or atr is None or close <= 0:
            continue
        peak = ctx.peak(symbol)
        if not (ema20 > ema50 and close > ema20):
            continue
        if peak is not None and close < peak - 3 * atr:
            continue
        atr_pct = atr / close
        if atr_pct <= 1e-8:
            continue
        scores[symbol] = 1 / atr_pct
        notes[symbol] = "EMA20 above EMA50, inverse-ATR size"
    sleeve = _proportional(scores)
    return sleeve, {symbol: notes[symbol] for symbol in sleeve}


DECISIONS = {
    "adaptive": adaptive_decision,
    "momentum": momentum_decision,
    "meanrev": mean_reversion_decision,
    "trend": trend_decision,
}


class Ctx:
    def __init__(self, date, symbols, close, ind, peak, cooling):
        self.date = date
        self.symbols = symbols
        self.close = close
        self.ind = ind
        self.peak = peak
        self.cooling = cooling


def _prepare(series: dict) -> dict | None:
    bars = [bar for bar in series.get("bars", []) if bar.get("date") and float(bar.get("close") or 0) > 0]
    bars.sort(key=lambda bar: bar["date"])
    if not bars:
        return None
    return {
        "symbol": series["symbol"],
        "currency": series.get("currency") or currency_of_symbol(series["symbol"]),
        "bars": bars,
        "dates": [bar["date"] for bar in bars],
        "ind": build_indicators(bars),
    }


def _index_on_or_before(dates: list[str], date: str) -> int:
    lo, hi, ans = 0, len(dates) - 1, -1
    while lo <= hi:
        mid = (lo + hi) // 2
        if dates[mid] <= date:
            ans = mid
            lo = mid + 1
        else:
            hi = mid - 1
    return ans


def _close_at(prep: dict, date: str) -> tuple[int, float] | None:
    index = _index_on_or_before(prep["dates"], date)
    if index < 0:
        return None
    return index, prep["bars"][index]["close"]


def _iso_week(date: str) -> str:
    year, week, _day = datetime.strptime(date, "%Y-%m-%d").isocalendar()
    return f"{year}-W{week:02d}"


def _is_rebalance(date: str, prev: str | None, cadence: str) -> bool:
    if prev is None:
        return True
    if cadence == "daily":
        return True
    if cadence == "weekly":
        return _iso_week(date) != _iso_week(prev)
    return date[:7] != prev[:7]


def _unit(price: float, currency: str, fx: dict, base: str) -> float:
    return to_base(price, currency, fx, base)


def _mark(positions: dict, prepared: dict, date: str, fx: dict, base: str, cash: float) -> dict:
    rows = []
    securities = 0.0
    for symbol in sorted(positions):
        pos = positions[symbol]
        if pos["quantity"] <= QTY_EPS:
            continue
        prep = prepared.get(symbol)
        quote = _close_at(prep, date) if prep else None
        price = quote[1] if quote else pos["avgCost"]
        currency = prep["currency"] if prep else pos["currency"]
        market_value = to_base(price * pos["quantity"], currency, fx, base)
        cost_value = to_base(pos["avgCost"] * pos["quantity"], currency, fx, base)
        securities += market_value
        rows.append(
            {
                "symbol": symbol,
                "quantity": pos["quantity"],
                "avgCost": pos["avgCost"],
                "currency": currency,
                "locked": pos["locked"],
                "price": price,
                "marketValue": market_value,
                "weight": 0.0,
                "unrealizedPnl": market_value - cost_value,
            }
        )
    value = cash + securities
    for row in rows:
        row["weight"] = row["marketValue"] / value if value else 0.0
    return {"date": date, "cash": cash, "value": value, "positions": rows}


def _sell(state, symbol, quantity, close, date, rationale, strategy, params, fx, base, currency=None):
    pos = state["positions"].get(symbol)
    if not pos or pos["locked"]:
        return
    qty = min(pos["quantity"], quantity)
    if qty <= QTY_EPS:
        return
    ccy = currency or pos["currency"]
    fill = close * (1 - params["slippageBps"] / 10_000)
    notional = _unit(fill, ccy, fx, base) * qty
    gross = _unit(close, ccy, fx, base) * qty
    commission = params["commissionFlat"] + notional * params["commissionBps"] / 10_000
    realized = _unit(fill - pos["avgCost"], ccy, fx, base) * qty - commission
    state["cash"] += notional - commission
    pos["quantity"] = round(pos["quantity"] - qty, 6)
    if pos["quantity"] <= QTY_EPS:
        del state["positions"][symbol]
    state["trades"].append(
        {
            "date": date,
            "symbol": symbol,
            "side": "SELL",
            "quantity": round(qty, 6),
            "fillPrice": fill,
            "closePrice": close,
            "commission": commission,
            "slippageCost": max(0.0, gross - notional),
            "realizedPnl": realized,
            "rationale": rationale,
            "strategy": strategy,
        }
    )


def _buy(state, symbol, quantity, close, date, rationale, strategy, params, fx, base, currency, floor_cash=0.0) -> None:
    existing = state["positions"].get(symbol)
    if existing and existing["locked"]:
        return
    fill = close * (1 + params["slippageBps"] / 10_000)
    unit = _unit(fill, currency, fx, base)
    if unit <= 0 or quantity <= QTY_EPS:
        return
    available = state["cash"] - floor_cash
    if available <= params["commissionFlat"] + 1e-8:
        return
    variable = 1 + params["commissionBps"] / 10_000
    affordable = (available - params["commissionFlat"]) / (unit * variable)
    qty = round(min(quantity, max(0.0, affordable)), 6)
    if qty <= QTY_EPS:
        return
    notional = unit * qty
    close_notional = _unit(close, currency, fx, base) * qty
    commission = params["commissionFlat"] + notional * params["commissionBps"] / 10_000
    commission_native = commission * sanitize_fx(fx)[base] / sanitize_fx(fx)[currency]
    prev_qty = existing["quantity"] if existing else 0.0
    prev_avg = existing["avgCost"] if existing else 0.0
    state["cash"] -= notional + commission
    state["positions"][symbol] = {
        "quantity": round(prev_qty + qty, 6),
        "avgCost": (prev_qty * prev_avg + fill * qty + commission_native) / (prev_qty + qty),
        "currency": currency,
        "locked": False,
        "peak": max(existing["peak"], close) if existing else close,
    }
    state["trades"].append(
        {
            "date": date,
            "symbol": symbol,
            "side": "BUY",
            "quantity": qty,
            "fillPrice": fill,
            "closePrice": close,
            "commission": commission,
            "slippageCost": max(0.0, notional - close_notional),
            "realizedPnl": 0.0,
            "rationale": rationale,
            "strategy": strategy,
        }
    )


def _rebalance(state, weights, price_of, prepared, date, fx, base, params, notes, strategy, equity):
    desired: dict[str, float] = {}
    for symbol, weight in weights.items():
        quote = price_of(symbol)
        prep = prepared.get(symbol)
        if not quote or not prep or quote[1] <= 0:
            continue
        desired[symbol] = (weight * equity) / _unit(quote[1], prep["currency"], fx, base)
    for symbol, pos in list(state["positions"].items()):
        if not pos["locked"] and symbol not in desired:
            desired[symbol] = 0.0
    for symbol in sorted(desired):
        pos = state["positions"].get(symbol)
        if pos and pos["locked"]:
            continue
        current = pos["quantity"] if pos else 0.0
        target = desired[symbol]
        if target >= current - QTY_EPS:
            continue
        quote = price_of(symbol)
        prep = prepared.get(symbol)
        if not quote or not prep:
            continue
        delta = current - target
        if _unit(quote[1], prep["currency"], fx, base) * delta < NOTIONAL_EPS and delta < 0.01:
            continue
        _sell(state, symbol, delta, quote[1], date, notes.get(symbol, "Rebalance toward target weight"), strategy, params, fx, base, prep["currency"])
    floor_cash = params["cashReserve"] * equity
    for symbol in sorted(desired):
        pos = state["positions"].get(symbol)
        if pos and pos["locked"]:
            continue
        current = state["positions"].get(symbol, {}).get("quantity", 0.0)
        target = desired[symbol]
        if target <= current + QTY_EPS:
            continue
        quote = price_of(symbol)
        prep = prepared.get(symbol)
        if not quote or not prep:
            continue
        delta = target - current
        if _unit(quote[1], prep["currency"], fx, base) * delta < NOTIONAL_EPS:
            continue
        _buy(state, symbol, delta, quote[1], date, notes.get(symbol, "Rebalance toward target weight"), strategy, params, fx, base, prep["currency"], floor_cash)


def daily_returns(values: list[float]) -> list[float]:
    return [values[i] / values[i - 1] - 1 if values[i - 1] else 0.0 for i in range(1, len(values))]


def max_drawdown(values: list[float]) -> float | None:
    if not values:
        return None
    peak = values[0]
    worst = 0.0
    for value in values:
        peak = max(peak, value)
        if peak > 0:
            worst = min(worst, value / peak - 1)
    return worst


def sharpe_ratio(values: list[float]) -> float | None:
    rets = daily_returns(values)
    if len(rets) < 2:
        return None
    sd = sample_stdev(rets)
    if sd == 0:
        return None
    return (sum(rets) / len(rets) / sd) * math.sqrt(TRADING_DAYS)


def sortino_ratio(values: list[float]) -> float | None:
    rets = daily_returns(values)
    if len(rets) < 2:
        return None
    downside = math.sqrt(sum(min(ret, 0) ** 2 for ret in rets) / len(rets))
    if downside == 0:
        return None
    return (sum(rets) / len(rets) / downside) * math.sqrt(TRADING_DAYS)


def trade_stats(trades: list[dict]) -> dict:
    closed = [trade for trade in trades if trade["side"] == "SELL"]
    wins = [trade for trade in closed if trade["realizedPnl"] > 1e-8]
    losses = [trade for trade in closed if trade["realizedPnl"] < -1e-8]
    gross_profit = sum(trade["realizedPnl"] for trade in wins)
    gross_loss = abs(sum(trade["realizedPnl"] for trade in losses))
    if gross_loss > 1e-8:
        factor = gross_profit / gross_loss
    elif gross_profit > 1e-8:
        factor = math.inf
    else:
        factor = None
    return {
        "winRate": (len(wins) / (len(wins) + len(losses))) if wins or losses else None,
        "profitFactor": factor,
        "fees": sum(trade["commission"] + trade["slippageCost"] for trade in trades),
        "trades": len(trades),
    }


def compute_metrics(nav: list[dict], initial: float, trades: list[dict], buy_hold: float | None = None, spx: float | None = None) -> dict:
    end = nav[-1]["value"] if nav else initial
    series = [initial, *[point["value"] for point in nav]]
    if len(series) > 1 and abs(series[0] - series[1]) < 1e-8:
        series = series[1:]
    sessions = max(0, len(nav) - 1)
    ret = end / initial - 1 if initial > 0 else None
    years = sessions / TRADING_DAYS
    cagr = None
    if initial > 0 and end > 0 and years > 0:
        cagr = (end / initial) ** (1 / years) - 1
    rets = daily_returns(series)
    vol = sample_stdev(rets) * math.sqrt(TRADING_DAYS) if len(rets) >= 2 else None
    stats = trade_stats(trades)
    return {
        "totalReturn": ret,
        "alphaVsBuyHold": (ret - buy_hold) if ret is not None and buy_hold is not None else None,
        "alphaVsSpx": (ret - spx) if ret is not None and spx is not None else None,
        "cagr": cagr,
        "maxDrawdown": max_drawdown(series),
        "sharpe": sharpe_ratio(series),
        "sortino": sortino_ratio(series),
        "volatility": vol,
        "winRate": stats["winRate"],
        "profitFactor": stats["profitFactor"],
        "trades": stats["trades"],
        "fees": stats["fees"],
    }


def simulate(
    holdings: list[dict],
    market: dict,
    params: dict,
    fx: dict,
    base: str,
    timeframe: str,
    strategy: str,
    manual_orders: list[dict] | None = None,
    resume: dict | None = None,
) -> dict:
    """Run one strategy. `resume` continues a step-mode ledger after its last date."""
    prepared = {}
    for symbol, series in market.get("series", {}).items():
        prep = _prepare({"symbol": symbol, **series})
        if prep:
            prepared[symbol] = prep
    portfolio_symbols = [h["symbol"] for h in holdings if h.get("quantity", 0) > QTY_EPS]
    union = set()
    for symbol in portfolio_symbols:
        prep = prepared.get(symbol)
        if prep:
            union.update(prep["dates"])
    if not union:
        for prep in prepared.values():
            union.update(prep["dates"])
    all_dates = sorted(union)
    window = all_dates[-WINDOW.get(timeframe, 252) :]
    if resume and resume.get("lastDate"):
        dates = [date for date in window if date > resume["lastDate"]]
    else:
        dates = list(window)
    tradable = sorted(
        {
            *[h["symbol"] for h in holdings if not h.get("locked") and h.get("quantity", 0) > QTY_EPS],
            *[order["symbol"].upper() for order in (manual_orders or [])],
        }
    )
    tradable = [symbol for symbol in tradable if symbol in prepared]
    state = {
        "cash": float(params.get("startingCash") or 0),
        "positions": {},
        "trades": [],
        "cooldown": {},
    }
    if dates:
        quote_date = dates[0]
    elif window:
        quote_date = window[0]
    else:
        quote_date = None
    if resume and resume.get("positions") is not None:
        state["cash"] = float(resume.get("cash") or 0)
        state["positions"] = {row["symbol"]: dict(row) for row in resume["positions"]}
        state["trades"] = list(resume.get("trades") or [])
        state["cooldown"] = dict(resume.get("cooldown") or {})
        initial = float(resume.get("initialCapital") or 0)
    else:
        for holding in holdings:
            if holding.get("quantity", 0) <= QTY_EPS:
                continue
            prep = prepared.get(holding["symbol"])
            quote = _close_at(prep, quote_date) if prep and quote_date else None
            state["positions"][holding["symbol"]] = {
                "quantity": holding["quantity"],
                "avgCost": holding.get("avgCost") or 0,
                "currency": prep["currency"] if prep else holding.get("currency") or currency_of_symbol(holding["symbol"]),
                "locked": bool(holding.get("locked")),
                "peak": quote[1] if quote else holding.get("avgCost") or 0,
            }
        fx0 = sanitize_fx(fx)
        initial = _mark(state["positions"], prepared, quote_date, fx0, base, state["cash"])["value"] if quote_date else state["cash"]
    nav = list(resume.get("nav") or []) if resume else []
    active = strategy != "buyhold"
    orders_by_date: dict[str, list[dict]] = {}
    if strategy == "manual":
        for order in manual_orders or []:
            symbol = order["symbol"].upper()
            if symbol not in prepared or not dates and not window:
                continue
            calendar = dates or window
            snapped = next((date for date in calendar if date >= order["date"]), None)
            if snapped:
                orders_by_date.setdefault(snapped, []).append({**order, "symbol": symbol})

    def price_of(date: str, symbol: str):
        prep = prepared.get(symbol)
        if not prep:
            return None
        return _close_at(prep, date)

    for date in dates:
        table = sanitize_fx(fx)

        def priced(symbol: str, current=date):
            return price_of(current, symbol)

        for symbol in sorted(state["positions"]):
            pos = state["positions"].get(symbol)
            if not pos or pos["quantity"] <= QTY_EPS:
                continue
            quote = priced(symbol)
            if not quote:
                continue
            pos["peak"] = max(pos["peak"], quote[1])
            if active and params.get("trailingStop", 0) > 0 and not pos["locked"] and quote[1] < pos["peak"] * (1 - params["trailingStop"]):
                _sell(
                    state,
                    symbol,
                    pos["quantity"],
                    quote[1],
                    date,
                    f"Trailing stop: close is more than {params['trailingStop'] * 100:.1f}% below the peak since entry",
                    strategy,
                    params,
                    table,
                    base,
                )
                later = window[min(window.index(date) + 5, len(window) - 1)] if date in window else date
                state["cooldown"][symbol] = later
        if active and strategy == "manual":
            for order in orders_by_date.get(date, []):
                quote = priced(order["symbol"])
                prep = prepared.get(order["symbol"])
                if not quote or not prep:
                    continue
                if order["side"] == "SELL":
                    _sell(state, order["symbol"], order["quantity"], quote[1], date, "Manual paper order", "manual", params, table, base, prep["currency"])
                else:
                    _buy(state, order["symbol"], order["quantity"], quote[1], date, "Manual paper order", "manual", params, table, base, prep["currency"])
        elif active and strategy != "manual":
            prev = None
            if date in window:
                pos_i = window.index(date)
                prev = window[pos_i - 1] if pos_i else None
            if _is_rebalance(date, prev, params.get("cadence") or "weekly"):
                equity = _mark(state["positions"], prepared, date, table, base, state["cash"])["value"]
                locked_value = 0.0
                for symbol, pos in state["positions"].items():
                    if not pos["locked"] or pos["quantity"] <= QTY_EPS:
                        continue
                    prep = prepared.get(symbol)
                    quote = _close_at(prep, date) if prep else None
                    price = quote[1] if quote else pos["avgCost"]
                    locked_value += to_base(price * pos["quantity"], prep["currency"] if prep else pos["currency"], table, base)
                locked_weight = locked_value / equity if equity else 0.0
                investable = max(0.0, 1 - params.get("cashReserve", 0) - locked_weight)
                symbols = [symbol for symbol in tradable if priced(symbol)]

                def ind(symbol: str, key: str, current=date):
                    quote = priced(symbol, current)
                    prep = prepared.get(symbol)
                    if not quote or not prep:
                        return None
                    return prep["ind"][key][quote[0]]

                ctx = Ctx(
                    date,
                    symbols,
                    lambda symbol, current=date: (priced(symbol, current) or (None, None))[1],
                    ind,
                    lambda symbol: state["positions"].get(symbol, {}).get("peak"),
                    lambda symbol, current=date: state["cooldown"].get(symbol, "") > current,
                )
                decide = DECISIONS.get(strategy)
                sleeve, notes = decide(ctx) if decide else ({}, {})
                informed = any(ind(symbol, "mom60") is not None or ind(symbol, "ema50") is not None or ind(symbol, "rsi14") is not None for symbol in symbols)
                if informed:
                    for symbol in list(sleeve):
                        if state["cooldown"].get(symbol, "") > date and state["positions"].get(symbol, {}).get("quantity", 0) <= QTY_EPS:
                            del sleeve[symbol]
                    weights = allocate_weights(sleeve, investable, params.get("maxPositionWeight") or 1)
                    _rebalance(state, weights, lambda symbol, current=date: priced(symbol, current), prepared, date, table, base, params, notes, strategy, equity)
        book = _mark(state["positions"], prepared, date, table, base, state["cash"])
        state["cash"] = book["cash"]
        nav.append({"date": date, "value": book["value"]})
    last_date = nav[-1]["date"] if nav else (resume or {}).get("lastDate")
    return {
        "strategy": strategy,
        "initialCapital": initial,
        "nav": nav,
        "trades": state["trades"],
        "cash": state["cash"],
        "positions": [{**pos, "symbol": symbol} for symbol, pos in sorted(state["positions"].items())],
        "cooldown": state["cooldown"],
        "lastDate": last_date,
        "metrics": compute_metrics(nav, initial, state["trades"] if not resume else state["trades"]),
    }


def benchmark_return(market: dict, symbols: list[str], dates: list[str], fx: dict, base: str) -> float | None:
    if not dates:
        return None
    for symbol in symbols:
        series = market.get("series", {}).get(symbol)
        if not series:
            continue
        prep = _prepare({"symbol": symbol, **series})
        if not prep:
            continue
        first = _close_at(prep, dates[0])
        last = _close_at(prep, dates[-1])
        if not first or not last or first[1] <= 0:
            continue
        u0 = first[1] * to_base(1, prep["currency"], fx, base)
        u1 = last[1] * to_base(1, prep["currency"], fx, base)
        if u0 > 0:
            return u1 / u0 - 1
    return None


def business_days(start: str, end: str) -> list[str]:
    cursor = datetime.strptime(start, "%Y-%m-%d")
    last = datetime.strptime(end, "%Y-%m-%d")
    out = []
    while cursor <= last:
        if cursor.weekday() < 5:
            out.append(cursor.strftime("%Y-%m-%d"))
        cursor += timedelta(days=1)
    return out


def _mulberry32(seed: int):
    state = seed & 0xFFFFFFFF

    def rng() -> float:
        nonlocal state
        state = (state + 0x6D2B79F5) & 0xFFFFFFFF
        t = (state ^ (state >> 15)) * (1 | state) & 0xFFFFFFFF
        t = (t + ((t ^ (t >> 7)) * (61 | t) & 0xFFFFFFFF)) & 0xFFFFFFFF
        t ^= t >> 14
        return (t & 0xFFFFFFFF) / 4294967296

    return rng


def _gaussian(rng) -> float:
    u = v = 0.0
    while u == 0:
        u = rng()
    while v == 0:
        v = rng()
    return math.sqrt(-2 * math.log(u)) * math.cos(2 * math.pi * v)


_PATHS = {
    "MSFT": (101, 310, 0.14, 0.22, "USD"),
    "NVDA": (202, 48, 0.32, 0.48, "USD"),
    "AAPL": (303, 160, 0.11, 0.24, "USD"),
    "VWCE.DE": (404, 98, 0.08, 0.14, "EUR"),
    "SPY": (505, 430, 0.10, 0.16, "USD"),
    "NESN.SW": (606, 112, 0.03, 0.15, "CHF"),
    "^GSPC": (707, 4600, 0.09, 0.16, "USD"),
    "^NDX": (808, 15500, 0.13, 0.22, "USD"),
    "^SSMI": (909, 12400, 0.04, 0.13, "CHF"),
    "URTH": (111, 128, 0.08, 0.15, "USD"),
    "QQQ": (222, 360, 0.14, 0.22, "USD"),
}


def build_synthetic_book(symbols: list[str]) -> dict:
    dates = business_days("2022-01-03", "2026-12-11")
    market_rng = _mulberry32(42)
    shocks = [_gaussian(market_rng) for _ in dates]
    wanted = set(_PATHS) | {symbol.upper() for symbol in symbols}
    series = {}
    for symbol in sorted(wanted):
        seed, start, drift, vol, currency = _PATHS.get(symbol, (abs(hash(symbol)) % 10_000 or 1, 100, 0.08, 0.2, currency_of_symbol(symbol)))
        rng = _mulberry32(seed)
        prev = start
        bars = []
        for date, shock in zip(dates, shocks):
            z = 0.6 * shock + 0.8 * _gaussian(rng)
            ret = (drift - 0.5 * vol * vol) / 252 + vol * math.sqrt(1 / 252) * z
            close = max(0.5, prev * math.exp(ret))
            span = abs(_gaussian(rng)) * vol * math.sqrt(1 / 252) * close
            bars.append(
                {
                    "date": date,
                    "open": prev,
                    "high": max(prev, close) + span,
                    "low": max(0.2, min(prev, close) - span),
                    "close": close,
                    "volume": int(250_000 + rng() * 8_000_000),
                }
            )
            prev = close
        series[symbol] = {"currency": currency, "bars": bars}
    return {
        "mode": "synthetic",
        "asOf": dates[-1],
        "series": series,
        "note": "Synthetic market simulation. These prices are generated for the paper desk and are not live quotes.",
    }


def demo_holdings() -> list[dict]:
    rows = [
        ("MSFT", 40, 380, False, 420, "Synthetic example lot"),
        ("NVDA", 25, 95, False, 1200, "Synthetic example lot"),
        ("AAPL", 30, 175, False, 0, "Synthetic example lot"),
        ("VWCE.DE", 15, 110, False, 0, "Synthetic example lot"),
        ("SPY", 10, 450, False, 0, "Synthetic example lot"),
        ("NESN.SW", 20, 92, True, 0, "Synthetic unvested RSU — locked, non-tradable"),
    ]
    return [
        {
            "symbol": symbol,
            "quantity": qty,
            "avgCost": avg,
            "currency": currency_of_symbol(symbol),
            "locked": locked,
            "realizedPnl": realized,
            "comment": comment,
        }
        for symbol, qty, avg, locked, realized, comment in rows
    ]


def fetch_yahoo_bars(symbol: str, period: str = "5y") -> list[dict]:
    try:
        import yfinance as yf
    except ImportError as exc:
        raise RuntimeError("yfinance is not installed. pip install -r engine/requirements.txt") from exc
    frame = yf.Ticker(symbol).history(period=period, auto_adjust=True, interval="1d")
    if frame is None or frame.empty:
        return []
    bars = []
    for idx, row in frame.iterrows():
        close = float(row["Close"])
        if not math.isfinite(close) or close <= 0:
            continue
        stamp = idx.to_pydatetime() if hasattr(idx, "to_pydatetime") else idx
        bars.append(
            {
                "date": stamp.strftime("%Y-%m-%d"),
                "open": float(row["Open"]) if math.isfinite(float(row["Open"])) else close,
                "high": float(row["High"]) if math.isfinite(float(row["High"])) else close,
                "low": float(row["Low"]) if math.isfinite(float(row["Low"])) else close,
                "close": close,
                "volume": float(row["Volume"]) if math.isfinite(float(row["Volume"])) else 0,
            }
        )
    return bars


def fetch_fx() -> dict:
    rates = dict(DEFAULT_FX)
    for symbol, key in (("USDCHF=X", "USD"), ("EURCHF=X", "EUR"), ("GBPCHF=X", "GBP")):
        try:
            bars = fetch_yahoo_bars(symbol, "1mo")
        except Exception:
            bars = []
        if bars and bars[-1]["close"] > 0:
            rates[key] = bars[-1]["close"]
    rates["CHF"] = 1.0
    return rates


def _json_ready(value):
    if isinstance(value, float):
        if math.isnan(value) or math.isinf(value):
            return None
        return value
    if isinstance(value, dict):
        return {k: _json_ready(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_json_ready(v) for v in value]
    return value


def build_state(holdings, market, params, fx, base, runs: dict, primary: str, manual_orders=None) -> dict:
    mode = market.get("mode") or "imported"
    if mode not in ("yahoo-live", "synthetic", "imported"):
        mode = "imported"
    forward = runs[primary]
    return {
        "version": 1,
        "kind": "trading-emulator-state",
        "generatedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
        "marketDataMode": mode,
        "baseCurrency": base,
        "fxRates": sanitize_fx(fx),
        "params": params,
        "holdings": holdings,
        "manualOrders": manual_orders or [],
        "marketData": market["series"],
        "note": market.get("note"),
        "forward": {
            "strategy": primary,
            "lastDate": forward.get("lastDate"),
            "cash": forward.get("cash"),
            "positions": forward.get("positions"),
            "trades": forward.get("trades"),
            "nav": forward.get("nav"),
            "cooldown": forward.get("cooldown"),
            "initialCapital": forward.get("initialCapital"),
        },
        "summaries": [
            {"strategy": name, **{k: run["metrics"][k] for k in ("totalReturn", "maxDrawdown", "sharpe", "trades", "fees", "alphaVsBuyHold", "alphaVsSpx")}}
            for name, run in runs.items()
        ],
    }


def _print_summary(runs: dict, base: str, output: str, mode: str) -> None:
    print(f"Paper trading simulation ({mode}). Emulated orders only.")
    for name, run in runs.items():
        metrics = run["metrics"]
        ret = metrics["totalReturn"]
        dd = metrics["maxDrawdown"]
        sharpe = metrics["sharpe"]
        print(
            f"  {name:10}  return {ret * 100:+.2f}%" if ret is not None else f"  {name}",
        )
        print(
            f"             maxDD {(dd or 0) * 100:.2f}%   sharpe {sharpe if sharpe is not None else '—'}   "
            f"trades {metrics['trades']}   fees {metrics['fees']:.2f} {base}"
        )
    print(f"Wrote {output}")


def _load_inputs(args) -> tuple[list[dict], dict | None]:
    holdings: list[dict] = []
    state = None
    if args.state:
        state = json.loads(Path(args.state).read_text())
        if state.get("kind") != "trading-emulator-state":
            raise ValueError("State file is not a trading-emulator-state document.")
        holdings = list(state.get("holdings") or [])
    texts = []
    for path in args.portfolio or []:
        text = Path(path).read_text()
        if text.lstrip().startswith("{"):
            payload = json.loads(text)
            if payload.get("kind") == "trading-emulator-state" and state is None:
                state = payload
                holdings = list(payload.get("holdings") or holdings)
            elif payload.get("holdings"):
                holdings.extend(payload["holdings"])
        else:
            texts.append(text)
    if texts:
        parsed = parse_portfolio_csv(texts)
        holdings = parsed["holdings"]
        for warning in parsed["warnings"]:
            print(warning, file=sys.stderr)
    if args.demo and not holdings:
        holdings = demo_holdings()
    if not holdings:
        raise ValueError("Provide --portfolio, --state, or --demo.")
    return holdings, state


def _market_for(args, holdings, state) -> tuple[dict, dict]:
    fx = sanitize_fx((state or {}).get("fxRates"))
    symbols = [row["symbol"] for row in holdings]
    if args.synthetic:
        book = build_synthetic_book(symbols)
        return {"series": book["series"], "mode": "synthetic", "note": book["note"]}, fx
    embedded = (state or {}).get("marketData")
    if embedded and all(symbol in embedded and embedded[symbol].get("bars") for symbol in symbols):
        mode = (state or {}).get("marketDataMode") or "imported"
        if mode == "yahoo-live":
            mode = "imported"
        return {"series": embedded, "mode": mode, "note": (state or {}).get("note")}, fx
    series = {}
    missing = []
    for symbol in sorted(set(symbols + ["^GSPC", "VWCE.DE", "^NDX", "^SSMI", "SPY", "URTH", "QQQ"])):
        try:
            bars = fetch_yahoo_bars(symbol)
        except Exception as exc:
            print(f"{symbol}: {exc}", file=sys.stderr)
            bars = []
        if bars:
            series[symbol] = {"currency": currency_of_symbol(symbol), "bars": bars}
        elif symbol in symbols:
            missing.append(symbol)
    if missing:
        print(
            "Yahoo data was unavailable for "
            + ", ".join(missing)
            + ". Falling back to a synthetic market simulation. These prices are not live quotes.",
            file=sys.stderr,
        )
        book = build_synthetic_book(symbols)
        return {"series": book["series"], "mode": "synthetic", "note": book["note"]}, fx
    try:
        fx = fetch_fx()
    except Exception as exc:
        print(f"FX download failed, using editable defaults. {exc}", file=sys.stderr)
    return {
        "series": series,
        "mode": "yahoo-live",
        "note": "Daily bars from Yahoo Finance via yfinance, adjusted for splits.",
    }, sanitize_fx(fx)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Paper-trading emulator. Emulated orders only — no brokerage connection.")
    parser.add_argument("--portfolio", action="append", default=[], help="Yahoo Finance CSV or JSON holdings. Repeatable.")
    parser.add_argument("--state", help="Existing simulation-state.json.")
    parser.add_argument("--demo", action="store_true", help="Use the synthetic example portfolio.")
    parser.add_argument("--synthetic", action="store_true", help="Force the synthetic market simulation.")
    parser.add_argument("--mode", choices=("backtest", "step"), default="backtest")
    parser.add_argument("--strategy", default="adaptive", choices=(*STRATEGIES, "all"))
    parser.add_argument("--timeframe", default="1Y", choices=tuple(WINDOW))
    parser.add_argument("--base-currency", default="CHF", choices=("CHF", "USD", "EUR"))
    parser.add_argument("--cash", type=float, help="Starting extra cash in the base currency.")
    parser.add_argument("--commission-flat", type=float)
    parser.add_argument("--commission-bps", type=float)
    parser.add_argument("--slippage-bps", type=float)
    parser.add_argument("--max-weight", type=float, help="Max position weight in percent.")
    parser.add_argument("--cash-reserve", type=float, help="Cash reserve in percent.")
    parser.add_argument("--trail-stop", type=float, help="Trailing stop in percent. 0 disables it.")
    parser.add_argument("--cadence", choices=("daily", "weekly", "monthly"))
    parser.add_argument("--output", default="simulation-state.json")
    args = parser.parse_args(argv)
    try:
        holdings, state = _load_inputs(args)
        params = dict(DEFAULT_PARAMS)
        if state and state.get("params"):
            params.update(state["params"])
        if args.cash is not None:
            params["startingCash"] = args.cash
        if args.commission_flat is not None:
            params["commissionFlat"] = args.commission_flat
        if args.commission_bps is not None:
            params["commissionBps"] = args.commission_bps
        if args.slippage_bps is not None:
            params["slippageBps"] = args.slippage_bps
        if args.max_weight is not None:
            params["maxPositionWeight"] = args.max_weight / 100
        if args.cash_reserve is not None:
            params["cashReserve"] = args.cash_reserve / 100
        if args.trail_stop is not None:
            params["trailingStop"] = args.trail_stop / 100
        if args.cadence:
            params["cadence"] = args.cadence
        base = args.base_currency or (state or {}).get("baseCurrency") or "CHF"
        market, fx = _market_for(args, holdings, state)
        names = list(STRATEGIES) if args.strategy == "all" else [args.strategy]
        if "buyhold" not in names:
            names = ["buyhold", *names]
        resume = None
        if args.mode == "step" and state and state.get("forward") and state["forward"].get("strategy") == (args.strategy if args.strategy != "all" else "adaptive"):
            resume = state["forward"]
        runs = {}
        for name in names:
            runs[name] = simulate(
                holdings,
                market,
                params,
                fx,
                base,
                args.timeframe,
                name,
                resume=resume if name == (state or {}).get("forward", {}).get("strategy") and args.mode == "step" else None,
            )
        spx = benchmark_return(market, ["^GSPC", "SPY"], runs["buyhold"]["nav"] and [point["date"] for point in runs["buyhold"]["nav"]] or [], fx, base)
        bh_ret = runs["buyhold"]["metrics"]["totalReturn"]
        for name, run in runs.items():
            ret = run["metrics"]["totalReturn"]
            run["metrics"]["alphaVsBuyHold"] = 0 if name == "buyhold" else (None if ret is None or bh_ret is None else ret - bh_ret)
            run["metrics"]["alphaVsSpx"] = None if ret is None or spx is None else ret - spx
        primary = "adaptive" if args.strategy == "all" else args.strategy
        if primary not in runs:
            runs[primary] = simulate(holdings, market, params, fx, base, args.timeframe, primary)
        payload = _json_ready(build_state(holdings, market, params, fx, base, runs, primary))
        text = json.dumps(payload, indent=2)
        if args.output == "-":
            print(text)
        else:
            Path(args.output).write_text(text + "\n")
            _print_summary(runs, base, args.output, market["mode"])
        return 0
    except (ValueError, OSError, json.JSONDecodeError) as exc:
        print(str(exc), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
