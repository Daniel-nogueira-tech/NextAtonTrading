import pandas as pd
from datetime import datetime
from concurrent.futures import ThreadPoolExecutor
from threading import Lock
import copy
import time as time_module
from controllers.symbols_controller import get_stored_symbols
from controllers.trend_clarifications_controllers import trend_clarifications_atr


_VPPR_CACHE = {}
_VPPR_CACHE_LOCK = Lock()
_VPPR_CACHE_MAX_SIZE = 64


def _vppr_interval_seconds(interval):
    if not interval:
        return 300
    try:
        value = int(interval[:-1])
        unit = interval[-1].lower()
        multipliers = {"m": 60, "h": 3600, "d": 86400}
        return value * multipliers.get(unit, 60)
    except (TypeError, ValueError):
        return 300


def _vppr_next_expiration(interval):
    interval_seconds = _vppr_interval_seconds(interval)
    now = time_module.time()
    return ((int(now) // interval_seconds) + 1) * interval_seconds


def _vppr_movement_signature(klines):
    return tuple(
        (
            str(k.get("closeTime", "")) if isinstance(k, dict) else "",
            _get_movement_close(k) if isinstance(k, dict) and "closePrice" in k else _get_close(k),
            _get_movement_volume(k) if isinstance(k, dict) and "closePrice" in k else _get_volume(k),
        )
        for k in klines
    )


def _get_open(kline):
    if isinstance(kline, dict):
        return float(kline["Abertura"])
    return float(kline[1])


def _get_close(kline):
    if isinstance(kline, dict):
        return float(kline["Fechamento"])
    return float(kline[4])


def _get_volume(kline):
    if isinstance(kline, dict):
        return float(kline["Volume"])
    return float(kline[5])


def _get_time(kline):
    if isinstance(kline, dict):
        if "Tempo" in kline:
            return kline["Tempo"]
        timestamp = int(kline["open_time"])
    else:
        timestamp = int(kline[0])

    return datetime.fromtimestamp(timestamp / 1000).strftime("%Y-%m-%d %H:%M:%S")


def _get_datetime(kline):
    if isinstance(kline, dict):
        value = kline.get("Tempo") or kline.get("time") or kline.get("open_time")
    else:
        value = kline[0]

    if isinstance(value, datetime):
        return value
    if isinstance(value, (int, float)):
        return datetime.fromtimestamp(value / 1000)

    for date_format in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S"):
        try:
            return datetime.strptime(str(value), date_format)
        except ValueError:
            continue

    raise ValueError(f"Formato de tempo inválido para VPPR: {value}")


def _get_accumulation_period_key(kline, accumulation_period):
    candle_datetime = _get_datetime(kline)
    if accumulation_period == "week":
        iso_calendar = candle_datetime.isocalendar()
        return iso_calendar.year, iso_calendar.week
    return candle_datetime.year, candle_datetime.month


# Calcula Vppr
def _get_movement_close(movement):
    return float(movement["closePrice"])


def _get_movement_volume(movement):
    return float(movement.get("volume", 0.0))


def _get_movement_time(movement):
    return str(movement["closeTime"])


def calculate_vppr(klines, accumulation_period="month"):
    if accumulation_period not in ("week", "month", "all"):
        raise ValueError("accumulation_period deve ser 'week', 'month' ou 'all'")

    signature = _vppr_movement_signature(klines)
    cache_key = (accumulation_period, signature)

    with _VPPR_CACHE_LOCK:
        snapshot = _VPPR_CACHE.get(cache_key)
        if snapshot:
            return (
                copy.deepcopy(snapshot["vppr_values"]),
                copy.deepcopy(snapshot["vppr_simple"]),
            )

        incremental_snapshot = None
        for key, candidate in _VPPR_CACHE.items():
            if (
                key[0] == accumulation_period
                and isinstance(key[1], tuple)
                and len(candidate["signature"]) <= len(signature)
                and candidate["signature"] == signature[:len(candidate["signature"])]
            ):
                if incremental_snapshot is None or len(candidate["signature"]) > len(incremental_snapshot["signature"]):
                    incremental_snapshot = candidate

    if incremental_snapshot:
        vppr_values = copy.deepcopy(incremental_snapshot["vppr_values"])
        vppr_simple = copy.deepcopy(incremental_snapshot["vppr_simple"])
        vppr_acumulado = incremental_snapshot["vppr_acumulado"]
        current_period = incremental_snapshot["current_period"]
        previous_close = incremental_snapshot["previous_close"]
        start_index = len(incremental_snapshot["signature"])
    else:
        vppr_values = []
        vppr_simple = []
        vppr_acumulado = 0
        current_period = None
        previous_close = None
        start_index = 0

    for i, k in enumerate(klines[start_index:], start=start_index):
        is_movement = isinstance(k, dict) and "closePrice" in k

        if accumulation_period != "all":
            if is_movement:
                candle_datetime = _get_datetime({
                    "Tempo": _get_movement_time(k),
                })
                if accumulation_period == "week":
                    iso_calendar = candle_datetime.isocalendar()
                    candle_period = iso_calendar.year, iso_calendar.week
                else:
                    candle_period = candle_datetime.year, candle_datetime.month
            else:
                candle_period = _get_accumulation_period_key(k, accumulation_period)
            if candle_period != current_period:
                vppr_acumulado = 0
                current_period = candle_period

        if is_movement:
            close_price = _get_movement_close(k)
            volume = _get_movement_volume(k)

            if previous_close is None:
                vppr_candle = 0.0
            else:
                vppr_candle = volume * previous_close
                if close_price < previous_close:
                    vppr_candle *= -1

            previous_close = close_price
        else:
            open_price = _get_open(k)
            close_price = _get_close(k)
            volume = _get_volume(k)

            delta = close_price - open_price
            vppr_candle = abs(delta) * volume

            if close_price < open_price:
                vppr_candle *= -1

        vppr_acumulado += (vppr_candle / 1000)

        vppr_values.append(vppr_acumulado)
        vppr_simple.append(vppr_candle)

    cache_snapshot = {
        "signature": signature,
        "vppr_values": copy.deepcopy(vppr_values),
        "vppr_simple": copy.deepcopy(vppr_simple),
        "vppr_acumulado": vppr_acumulado,
        "current_period": current_period,
        "previous_close": previous_close,
    }

    with _VPPR_CACHE_LOCK:
        _VPPR_CACHE[(accumulation_period, signature)] = cache_snapshot
        if len(_VPPR_CACHE) > _VPPR_CACHE_MAX_SIZE:
            oldest_key = next(iter(_VPPR_CACHE))
            del _VPPR_CACHE[oldest_key]

    return vppr_values, vppr_simple


def _get_vppr_single(symbol, modo="real", time="5m", total=5000, accumulation_period="month"):
    symbol = str(symbol).strip().upper()
    result_cache_key = (symbol, modo, time, accumulation_period)

    with _VPPR_CACHE_LOCK:
        result_snapshot = _VPPR_CACHE.get(result_cache_key)
        if result_snapshot and "result" in result_snapshot:
            if modo == "simulation" or result_snapshot["expires_at"] > time_module.time():
                return copy.deepcopy(result_snapshot["result"])

    trend_results = trend_clarifications_atr(
        symbols=symbol,
        time=time,
        mode=modo,
    )

    movements = []
    for block in trend_results:
        if str(block.get("symbol", "")).upper() == str(symbol).upper():
            movements = block.get("movements") or []
            break

    if not movements and trend_results:
        movements = trend_results[0].get("movements") or []

    if not movements:
        return []

    vppr_values, vppr_simple = calculate_vppr(
        movements,
        accumulation_period=accumulation_period,
    )

    # transforma em Series
    vppr_series = pd.Series(vppr_values)
    # EMA do VPPR
    vppr_ema = vppr_series.ewm(span=30, adjust=False).mean() # calcula média móvel exponencial com período de 96 (1 dia para gráficos de 15m)

    # formatar datas e price
    result = []
    previous_close = None
    for i, movement in enumerate(movements):
        close_price = _get_movement_close(movement)
        open_price = previous_close if previous_close is not None else close_price
        previous_close = close_price

        result.append(
            {
                "time": _get_movement_time(movement),
                "vppr": round(vppr_values[i], 2),
                "vppr_ema": round(vppr_ema.iloc[i], 2),
                "wave_function":round(vppr_simple[i], 2) if i < len(vppr_simple) else None,
                "open": round(open_price, 2),
                "close": round(close_price, 2),
                "volume": round(_get_movement_volume(movement), 2),
                "type": "buy" if vppr_simple[i] > 0 else "sell",
            }
        )

    with _VPPR_CACHE_LOCK:
        _VPPR_CACHE[result_cache_key] = {
            "result": copy.deepcopy(result),
            "expires_at": _vppr_next_expiration(time) if modo == "real" else 0,
        }
        if len(_VPPR_CACHE) > _VPPR_CACHE_MAX_SIZE:
            oldest_key = next(iter(_VPPR_CACHE))
            del _VPPR_CACHE[oldest_key]

    return copy.deepcopy(result)

def get_vppr(symbols=None, symbol=None, modo="real", time="5m", accumulation_period="month"):
    default_symbols = get_stored_symbols()

    if modo not in ["real", "simulation"]:
        raise ValueError("modo deve ser 'real' ou 'simulation'")
    if accumulation_period not in ("week", "month", "all"):
        raise ValueError("accumulation_period deve ser 'week', 'month' ou 'all'")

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
        raise ValueError("Informe pelo menos um símbolo válido.")

    def calculate_symbol(index_symbol):
        index, current_symbol = index_symbol
        result = _get_vppr_single(
            symbol=current_symbol,
            modo=modo,
            time=time,
            accumulation_period=accumulation_period,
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

   