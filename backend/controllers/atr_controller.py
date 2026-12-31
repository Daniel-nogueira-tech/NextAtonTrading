from utils.klines import get_klines, format_raw_data
import copy
import time as time_module
from threading import Lock


_ATR_CACHE = {}
_ATR_CACHE_LOCK = Lock()
_ATR_CACHE_MAX_SIZE = 16


def _atr_interval_seconds(interval):
    if not interval:
        return 300
    try:
        value = int(interval[:-1])
        unit = interval[-1].lower()
        multipliers = {"m": 60, "h": 3600, "d": 86400}
        return value * multipliers.get(unit, 60)
    except (TypeError, ValueError):
        return 300


def _atr_next_expiration(interval):
    interval_seconds = _atr_interval_seconds(interval)
    now = time_module.time()
    return ((int(now) // interval_seconds) + 1) * interval_seconds


def _merge_atr_data(previous_data, latest_data):
    merged = {
        item["Tempo"]: item
        for item in previous_data
    }
    for item in latest_data:
        merged[item["Tempo"]] = item
    return [merged[key] for key in sorted(merged)]

#  Função para calcular o ATR móvel
def calculate_atr_wilder(symbol, interval="5m", period=14):
    if period is None or period <= 0:
        raise ValueError("period deve ser um número inteiro positivo")

    symbol = str(symbol).strip().upper()
    cache_key = (symbol, interval, period)

    with _ATR_CACHE_LOCK:
        snapshot = _ATR_CACHE.get(cache_key)
        if snapshot and snapshot["expires_at"] > time_module.time():
            return copy.deepcopy(snapshot["atrs"])

    with _ATR_CACHE_LOCK:
        snapshot = _ATR_CACHE.get(cache_key)

    if snapshot and snapshot.get("data"):
        raw_data = get_klines(symbol, interval, 1000)
        latest_data = sorted(format_raw_data(raw_data), key=lambda x: x["Tempo"])
        data = _merge_atr_data(snapshot["data"], latest_data)[-5000:]
    else:
        raw_data = get_klines(symbol, interval, 5000)
        data = sorted(format_raw_data(raw_data), key=lambda x: x["Tempo"])

    trs = []

    for i in range(1, len(data)):
        high = float(data[i]["Maximo"])
        low = float(data[i]["Minimo"])
        prev_close = float(data[i - 1]["Fechamento"])

        tr = max(
            high - low,
            abs(high - prev_close),
            abs(low - prev_close)
        )
        trs.append(tr)

    # Primeiro ATR = média simples
    atrs = []
    first_atr = sum(trs[:period]) / period
    atrs.append(first_atr)

    # Wilder smoothing
    for i in range(period, len(trs)):
        atr = (atrs[-1] * (period - 1) + trs[i]) / period

        atrs.append(atr)

    cache_snapshot = {
        "data": copy.deepcopy(data),
        "atrs": list(atrs),
        "expires_at": _atr_next_expiration(interval),
    }

    with _ATR_CACHE_LOCK:
        _ATR_CACHE[cache_key] = cache_snapshot
        if len(_ATR_CACHE) > _ATR_CACHE_MAX_SIZE:
            oldest_key = next(iter(_ATR_CACHE))
            del _ATR_CACHE[oldest_key]

    return copy.deepcopy(atrs)



def calculate_atr_wilder_from_data(data, period=14):
    if period is None or period <= 0:
        raise ValueError("period deve ser um número inteiro positivo")

    sorted_data = sorted(data, key=lambda x: x["Tempo"])

    if len(sorted_data) <= period:
        raise ValueError("Dados insuficientes para calcular ATR.")

    trs = []

    for i in range(1, len(sorted_data)):
        high = float(sorted_data[i]["Maximo"])
        low = float(sorted_data[i]["Minimo"])
        prev_close = float(sorted_data[i - 1]["Fechamento"])

        tr = max(
            high - low,
            abs(high - prev_close),
            abs(low - prev_close)
        )
        trs.append(tr)

    atrs = []
    first_atr = sum(trs[:period]) / period
    atrs.append(first_atr)

    for i in range(period, len(trs)):
        atr = (atrs[-1] * (period - 1) + trs[i]) / period
        atrs.append(atr)

    return atrs


# Função para obter o ATR correspondente a um candle específico
def _get_atr_for_candle(atrs, candle_index, period):
    if candle_index < period:
        return atrs[0]

    atr_index = candle_index - period
    if atr_index >= len(atrs):
        return atrs[-1]
    return atrs[atr_index]


