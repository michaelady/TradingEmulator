import json
from datetime import datetime, timedelta
from pathlib import Path

import emulator


FX = {"USD": 1.0, "EUR": 1.0, "GBP": 1.0, "CHF": 1.0}


def params(**overrides):
    base = dict(emulator.DEFAULT_PARAMS)
    base.update(
        {
            "commissionFlat": 0,
            "commissionBps": 0,
            "slippageBps": 0,
            "trailingStop": 0,
            "cashReserve": 0,
            "maxPositionWeight": 1,
            "startingCash": 0,
            "cadence": "daily",
        }
    )
    base.update(overrides)
    return base


def bars(closes, start="2024-01-02"):
    cursor = datetime.strptime(start, "%Y-%m-%d")
    out = []
    for close in closes:
        while cursor.weekday() >= 5:
            cursor += timedelta(days=1)
        out.append(
            {
                "date": cursor.strftime("%Y-%m-%d"),
                "open": close,
                "high": close * 1.01,
                "low": close * 0.99,
                "close": close,
                "volume": 1_000_000,
            }
        )
        cursor += timedelta(days=1)
    return out


def market(symbols):
    return {"series": {symbol: {"currency": "USD", "bars": bars(closes)} for symbol, closes in symbols.items()}, "mode": "synthetic"}


def holding(symbol, quantity, avg, locked=False):
    return {"symbol": symbol, "quantity": quantity, "avgCost": avg, "currency": "USD", "locked": locked, "realizedPnl": 0}


YAHOO = """Symbol,Current Price,Date,Time,Change,Open,High,Low,Volume,Trade Date,Purchase Price,Quantity,Commission,High Limit,Low Limit,Comment,Transaction Type
MSFT,420,20261201,16:00,1,410,425,408,1000000,20240115,380,40,2,,,Synthetic demo,BUY
NVDA,130,20261201,16:00,2,120,132,118,2000000,20240601,90,20,1,,,Synthetic demo,BUY
NVDA,,,,,,,,,20250301,110,10,1,,,Synthetic add,BUY
MSFT,,,,,,,,,20250901,400,10,1,,,Synthetic trim,SELL
"""


def test_csv_aggregation_matches_the_web_desk():
    result = emulator.parse_portfolio_csv([YAHOO])
    msft = next(row for row in result["holdings"] if row["symbol"] == "MSFT")
    nvda = next(row for row in result["holdings"] if row["symbol"] == "NVDA")
    assert msft["quantity"] == 30
    assert abs(msft["avgCost"] - 380.05) < 1e-6
    assert abs(msft["realizedPnl"] - 198.5) < 1e-6
    assert nvda["quantity"] == 30
    assert abs(nvda["avgCost"] - (2902 / 30)) < 1e-6
    assert emulator.currency_of_symbol("NESN.SW") == "CHF"
    assert emulator.currency_of_symbol("VWCE.DE") == "EUR"
    assert emulator.currency_of_symbol("ULVR.L") == "GBP"
    assert emulator.currency_of_symbol("^SSMI") == "CHF"
    assert emulator.currency_of_symbol("AAPL") == "USD"


def test_simple_csv_and_clamped_sell():
    simple = emulator.parse_portfolio_csv(["Symbol,Quantity,Purchase Price\nMSFT,10,300\n"])
    assert simple["holdings"][0]["quantity"] == 10
    oversold = emulator.parse_portfolio_csv(
        ["Symbol,Trade Date,Purchase Price,Quantity,Commission\nIBM,20240101,100,4,0\nIBM,20240601,150,-10,0\n"]
    )
    assert oversold["holdings"] == []
    assert abs(oversold["closed"][0]["realizedPnl"] - 200) < 1e-6


def test_metrics_and_weights():
    assert abs(emulator.max_drawdown([100, 120, 90, 110]) + 0.25) < 1e-9
    metrics = emulator.compute_metrics([{"date": "2024-01-02", "value": 100}, {"date": "2025-01-02", "value": 121}], 100, [])
    assert abs(metrics["cagr"] - 0.21) < 1e-9 or metrics["cagr"] > 0.2
    capped = emulator.allocate_weights({"A": 1}, 1, 0.3)
    assert abs(capped["A"] - 0.3) < 1e-9
    split = emulator.allocate_weights({"A": 0.5, "B": 0.5}, 1, 0.3)
    assert abs(split["A"] - 0.3) < 1e-9 and abs(split["B"] - 0.3) < 1e-9


def test_buyhold_manual_stop_and_lock():
    held = emulator.simulate([holding("MSFT", 10, 80)], market({"MSFT": [100, 110, 121]}), params(startingCash=1000, trailingStop=0.2), FX, "USD", "1Y", "buyhold")
    assert held["trades"] == []
    assert [point["value"] for point in held["nav"]] == [2000, 2100, 2210]

    trip = emulator.simulate(
        [],
        market({"MSFT": [100, 110]}),
        params(startingCash=10_000, commissionFlat=2),
        FX,
        "USD",
        "1Y",
        "manual",
        [
            {"date": "2024-01-02", "symbol": "MSFT", "side": "BUY", "quantity": 10},
            {"date": "2024-01-03", "symbol": "MSFT", "side": "SELL", "quantity": 10},
        ],
    )
    assert len(trip["trades"]) == 2
    assert abs(trip["trades"][1]["realizedPnl"] - 96) < 1e-6
    assert abs(trip["cash"] - 10096) < 1e-6

    stopped = emulator.simulate(
        [holding("MSFT", 10, 100)],
        market({"MSFT": [100, 110, 130, 100]}),
        params(trailingStop=0.1),
        FX,
        "USD",
        "1Y",
        "manual",
    )
    assert [trade["side"] for trade in stopped["trades"]] == ["SELL"]
    assert stopped["positions"] == []

    locked = emulator.simulate(
        [holding("MSFT", 10, 100, locked=True)],
        market({"MSFT": [100, 80]}),
        params(trailingStop=0.1),
        FX,
        "USD",
        "1Y",
        "manual",
        [{"date": "2024-01-02", "symbol": "MSFT", "side": "SELL", "quantity": 10}],
    )
    assert locked["trades"] == []
    assert locked["positions"][0]["quantity"] == 10
    assert locked["positions"][0]["locked"] is True


def test_position_cap_and_cash_reserve():
    closes = [100 * (1.004 ** i) for i in range(80)]
    reserved = emulator.simulate(
        [holding("MSFT", 1, 100)],
        market({"MSFT": closes}),
        params(cashReserve=0.2, maxPositionWeight=1, startingCash=100_000),
        FX,
        "USD",
        "2Y",
        "trend",
    )
    last = reserved["nav"][-1]["value"]
    assert reserved["positions"]
    weight = reserved["positions"][0]["quantity"] * closes[-1] / last
    assert 0.7 < weight < 0.85

    capped = emulator.simulate(
        [holding("MSFT", 1, 100)],
        market({"MSFT": closes}),
        params(cashReserve=0, maxPositionWeight=0.3, startingCash=100_000),
        FX,
        "USD",
        "2Y",
        "trend",
    )
    last_cap = capped["nav"][-1]["value"]
    cap_weight = capped["positions"][0]["quantity"] * closes[-1] / last_cap
    assert 0.2 < cap_weight <= 0.305


def test_strategy_decisions():
    def ctx(rows):
        return emulator.Ctx(
            "2024-06-03",
            list(rows),
            lambda symbol: rows[symbol].get("close"),
            lambda symbol, key: rows[symbol].get(key),
            lambda symbol: rows[symbol].get("peak"),
            lambda symbol: False,
        )

    trimmed = emulator.adaptive_decision(ctx({"MSFT": {"close": 110, "mom20": 0.04, "mom60": 0.1, "vol20": 0.2, "rsi14": 80, "sma100": 90}}))
    assert abs(trimmed[0]["MSFT"] - 0.45) < 1e-9
    rotation = emulator.momentum_decision(
        ctx({"AAA": {"mom126": 0.2, "vol20": 0.2}, "BBB": {"mom126": 0.05, "vol20": 0.2}, "CCC": {"mom126": -0.04, "vol20": 0.2}})
    )
    assert rotation[0] == {"AAA": 1}
    flat = emulator.trend_decision(ctx({"AAA": {"close": 100, "ema20": 110, "ema50": 100, "atr14": 2, "peak": 120}}))
    assert flat[0] == {}


def test_cli_writes_importable_state_and_step_is_stable(tmp_path: Path):
    output = tmp_path / "simulation-state.json"
    code = emulator.main(["--demo", "--synthetic", "--mode", "backtest", "--strategy", "adaptive", "--timeframe", "6M", "--output", str(output)])
    assert code == 0
    payload = json.loads(output.read_text())
    assert payload["kind"] == "trading-emulator-state"
    assert payload["version"] == 1
    assert payload["marketDataMode"] == "synthetic"
    assert "not live" in (payload.get("note") or "").lower() or "synthetic" in (payload.get("note") or "").lower()
    assert payload["baseCurrency"] == "CHF"
    symbols = {row["symbol"] for row in payload["holdings"]}
    assert {"MSFT", "NVDA", "AAPL", "VWCE.DE", "SPY", "NESN.SW"} <= symbols
    assert payload["marketData"]["MSFT"]["bars"]
    assert any(row["symbol"] == "NESN.SW" and row["locked"] for row in payload["holdings"])
    nav_len = len(payload["forward"]["nav"])
    trades = len(payload["forward"]["trades"])
    again = emulator.main(["--state", str(output), "--synthetic", "--mode", "step", "--strategy", "adaptive", "--timeframe", "6M", "--output", str(output)])
    assert again == 0
    stepped = json.loads(output.read_text())
    assert len(stepped["forward"]["nav"]) == nav_len
    assert len(stepped["forward"]["trades"]) == trades
