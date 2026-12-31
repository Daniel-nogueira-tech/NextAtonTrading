import pandas as pd
from datetime import datetime
from concurrent.futures import ThreadPoolExecutor
from utils.klines import get_klines
from controllers.symbols_controller import get_stored_symbols
from controllers.data_to_simulation_controllers import get_klines_data_simulation
from controllers.trend_clarifications_controllers import trend_clarifications_atr
from threading import Lock
import copy
import time as time_module


_RSI_CACHE = {}
_RSI_CACHE_LOCK = Lock()
_RSI_CACHE_MAX_SIZE = 16


def _rsi_interval_seconds(interval):
    if not interval:
        return 300
    try:
        value = int(interval[:-1])
        unit = interval[-1].lower()
        multipliers = {"m": 60, "h": 3600, "d": 86400}
        return value * multipliers.get(unit, 60)
    except (TypeError, ValueError):
        return 300


def _rsi_next_expiration(interval):
    interval_seconds = _rsi_interval_seconds(interval)
    now = time_module.time()
    return ((int(now) // interval_seconds) + 1) * interval_seconds


def _rsi_series_signature(closes, series_times):
    return tuple(zip(series_times, closes))


def _calculate_incremental_rsi(closes, period, previous_snapshot):
    previous_closes = previous_snapshot["closes"]
    previous_times = previous_snapshot["times"]
    start_index = len(previous_closes)

    avg_gain = previous_snapshot["avg_gain"]
    avg_loss = previous_snapshot["avg_loss"]
    rsi_values = copy.deepcopy(previous_snapshot["rsi_values"])
    alpha = 2 / (period + 1)

    for i in range(start_index, len(closes)):
        delta = closes[i] - closes[i - 1]
        gain = max(delta, 0)
        loss = max(-delta, 0)

        avg_gain = (gain * alpha) + (avg_gain * (1 - alpha))
        avg_loss = (loss * alpha) + (avg_loss * (1 - alpha))

        if avg_loss == 0:
            rsi = 100 if avg_gain > 0 else 0
        else:
            rs = avg_gain / avg_loss
            rsi = 100 - (100 / (1 + rs))

        rsi_values.append(rsi)

    rsi_series = pd.Series(rsi_values)
    return rsi_series, rsi_values, avg_gain, avg_loss


# Funcao para calcular o RSI
def calculate_rsi(closes, period=14):
    series = pd.Series(closes)
    delta = series.diff()
    gains = delta.clip(lower=0)
    losses = -delta.clip(upper=0)

    avg_gain = gains.ewm(span=period, adjust=False).mean()
    avg_loss = losses.ewm(span=period, adjust=False).mean()
    rs = avg_gain / avg_loss

    rsi = 100 - (100 / (1 + rs))
    return rsi

# Helpers para normalizar retorno dos dados de simulação e tempo real
def _get_close(kline):
    if isinstance(kline, dict):
        if "closePrice" in kline:
            return float(kline["closePrice"])
        if "Fechamento" in kline:
            return float(kline["Fechamento"])
        if "close" in kline:
            return float(kline["close"])
        if "price" in kline:
            return float(kline["price"])
    return float(kline[4])


def _get_time(kline):
    if isinstance(kline, dict):
        if "Tempo" in kline:
            return kline["Tempo"]
        if "time" in kline:
            return kline["time"]
        if "closeTime" in kline:
            return kline["closeTime"]
        timestamp = int(kline["closeTime"])
    else:
        timestamp = int(kline[0])

    return datetime.fromtimestamp(timestamp / 1000).strftime("%Y-%m-%d %H:%M:%S")


def _extract_clarification_series(trend_results):
    closes = []
    times = []

    for item in trend_results or []:
        movements = item.get("movements") if isinstance(item, dict) else None
        if not movements:
            continue

        for movement in movements:
            if not isinstance(movement, dict):
                continue

            close_value = movement.get("closePrice")
            if close_value is None:
                continue

            closes.append(float(close_value))
            times.append(movement.get("closeTime") or movement.get("time"))

    return closes, times


# Funcao principal para obter o RSI de um ativo
def _get_rsi_single(symbol="BTCUSDT", period=14, media_period=6, mode="", time="5m"):
    if period is None or period <= 0:
        raise ValueError("period deve ser um numero inteiro positivo")
    if symbol is None or not isinstance(symbol, str):
        raise ValueError("symbol deve ser uma string valida")
    if media_period is None or media_period <= 0:
        raise ValueError("media_period deve ser um numero inteiro positivo")
    if mode not in ["real", "simulation"]:
        raise ValueError("mode deve ser 'real' ou 'simulation'")

    symbol = str(symbol).strip().upper()
    cache_key = (symbol, period, media_period, mode, time)

    with _RSI_CACHE_LOCK:
        snapshot = _RSI_CACHE.get(cache_key)
        if (
            snapshot
            and (
                mode == "simulation"
                or snapshot["expires_at"] > time_module.time()
            )
        ):
            return copy.deepcopy(snapshot["result"])

    try:
        trend_results = trend_clarifications_atr(symbols=symbol, time=time, mode=mode)
        atr_closes, atr_times = _extract_clarification_series(trend_results)

        if atr_closes:
            closes = atr_closes
            series_times = atr_times
        else:
            if mode == "simulation":
                klines = get_klines_data_simulation(symbol)
            else:
                klines = get_klines(symbol, time)

            if not klines:
                return []

            closes = [_get_close(k) for k in klines]
            series_times = [_get_time(k) for k in klines]
    except Exception as e:
        print(f"Erro ao buscar dados: {str(e)}")
        return []

    current_signature = _rsi_series_signature(closes, series_times)
    with _RSI_CACHE_LOCK:
        snapshot = _RSI_CACHE.get(cache_key)

    incremental = (
        snapshot
        and len(snapshot["closes"]) <= len(closes)
        and snapshot["times"] == series_times[:len(snapshot["times"])]
        and snapshot["closes"] == closes[:len(snapshot["closes"])]
    )

    if incremental:
        rsi_series, rsi_values, avg_gain, avg_loss = _calculate_incremental_rsi(
            closes,
            period,
            snapshot,
        )
    else:
        rsi_series = calculate_rsi(closes, period).fillna(0)
        rsi_values = rsi_series.tolist()
        if len(closes) > 1:
            series = pd.Series(closes)
            delta = series.diff()
            gains = delta.clip(lower=0)
            losses = -delta.clip(upper=0)
            alpha = 2 / (period + 1)
            avg_gain_series = gains.ewm(span=period, adjust=False).mean()
            avg_loss_series = losses.ewm(span=period, adjust=False).mean()
            avg_gain = float(avg_gain_series.iloc[-1])
            avg_loss = float(avg_loss_series.iloc[-1])
        else:
            avg_gain = 0.0
            avg_loss = 0.0

    rsi_ma = rsi_series.rolling(window=media_period).mean().fillna(0)

    result = []

    for timestamp, rsi, ma in zip(series_times, rsi_values, rsi_ma):
        result.append(
            {
                "time": timestamp,
                "rsi": round(rsi, 2) if not pd.isna(rsi) else None,
                "rsi_ma": round(ma, 2) if not pd.isna(ma) else None,
            }
        )

    cache_snapshot = {
        "data_signature": current_signature,
        "closes": copy.deepcopy(closes),
        "times": copy.deepcopy(series_times),
        "rsi_values": copy.deepcopy(rsi_values),
        "avg_gain": avg_gain,
        "avg_loss": avg_loss,
        "result": copy.deepcopy(result),
        "expires_at": _rsi_next_expiration(time) if mode == "real" else 0,
    }

    with _RSI_CACHE_LOCK:
        _RSI_CACHE[cache_key] = cache_snapshot
        if len(_RSI_CACHE) > _RSI_CACHE_MAX_SIZE:
            oldest_key = next(iter(_RSI_CACHE))
            del _RSI_CACHE[oldest_key]

    return copy.deepcopy(result)


def get_rsi(symbols=None, symbol=None, period=15, media_period=15, mode=""):
    default_symbols = get_stored_symbols()

    if period is None or period <= 0:
        raise ValueError("period deve ser um numero inteiro positivo")
    if media_period is None or media_period <= 0:
        raise ValueError("media_period deve ser um numero inteiro positivo")
    if mode not in ["real", "simulation"]:
        raise ValueError("mode deve ser 'real' ou 'simulation'")

    symbols_input = symbols if symbols is not None else symbol

    if symbols_input is None or symbols_input == "":
        symbols_to_process = default_symbols
    elif isinstance(symbols_input, str):
        symbols_to_process = [
            item.strip().upper()
            for item in symbols_input.split(",")
            if item.strip()
        ]
    else:
        symbols_to_process = [
            str(item).strip().upper()
            for item in symbols_input
            if str(item).strip()
        ]

    if not symbols_to_process:
        raise ValueError("Informe pelo menos um simbolo valido.")

    def calculate_symbol(index_symbol):
        index, current_symbol = index_symbol
        
        result = _get_rsi_single(
            symbol=current_symbol,
            period=period,
            media_period=media_period,
            mode=mode,
        )
        return {
            "index": index,
            "symbol": current_symbol,
            "result": result,
        }

    max_workers = min(len(symbols_to_process), 4)

    if max_workers == 1:
        return [calculate_symbol((0, symbols_to_process[0]))]

    with ThreadPoolExecutor(max_workers=max_workers) as executor:
        return list(executor.map(calculate_symbol, enumerate(symbols_to_process)))

