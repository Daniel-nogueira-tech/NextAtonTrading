from utils.klines import get_klines, format_raw_data
from datetime import datetime
from concurrent.futures import ThreadPoolExecutor
from controllers.symbols_controller import get_stored_symbols
from controllers.data_to_simulation_controllers import get_klines_data_simulation
from controllers.pivot_controller import pivots_classification
from controllers.macd_trend_controller import calculate_macd_ema
from controllers.atr_controller import _get_atr_for_candle, calculate_atr_wilder_from_data
from threading import Lock
import copy
import time as time_module


_TREND_STATE_CACHE = {}
_TREND_STATE_CACHE_LOCK = Lock()
_TREND_STATE_CACHE_MAX_SIZE = 16


def _trend_interval_seconds(interval):
    if not interval:
        return 300
    try:
        value = int(interval[:-1])
        unit = interval[-1].lower()
        multipliers = {"m": 60, "h": 3600, "d": 86400}
        return value * multipliers.get(unit, 60)
    except (TypeError, ValueError):
        return 300


def _trend_data_signature(data):
    return tuple(
        (
            item["Tempo"],
            item["Abertura"],
            item["Maximo"],
            item["Minimo"],
            item["Fechamento"],
            item["Volume"],
        )
        for item in data
    )


def _trend_snapshot_matches(previous_signature, data_signature):
    if len(previous_signature) > len(data_signature):
        return False
    return previous_signature == data_signature[:len(previous_signature)]


def _merge_trend_data(previous_data, latest_data):
    if not previous_data:
        return latest_data

    merged = {item["Tempo"]: item for item in previous_data}
    for item in latest_data:
        merged[item["Tempo"]] = item
    return [merged[key] for key in sorted(merged, key=lambda value: value)]


def _trend_next_expiration(interval):
    interval_seconds = _trend_interval_seconds(interval)
    now = time_module.time()
    return ((int(now) // interval_seconds) + 1) * interval_seconds


def _extend_cached_atrs(atrs, data, previous_length, period):
    if not atrs:
        return calculate_atr_wilder_from_data(data, period=period)

    if previous_length < period and len(data) >= period + 1:
        return calculate_atr_wilder_from_data(data, period=period)

    if len(data) <= period:
        return atrs

    for candle_index in range(previous_length, len(data)):
        if candle_index < period + 1:
            continue

        high = float(data[candle_index]["Maximo"])
        low = float(data[candle_index]["Minimo"])
        prev_close = float(data[candle_index - 1]["Fechamento"])
        tr = max(
            high - low,
            abs(high - prev_close),
            abs(low - prev_close),
        )
        atrs.append((atrs[-1] * (period - 1) + tr) / period)

    return atrs


# Helpers para normalizar retorno dos dados de simulação e tempo real
def _format_candle_for_response(kline):
    if isinstance(kline, dict):
        return {
            "tempo": kline["Tempo"],
            "open": kline["Abertura"],
            "high": kline["Maximo"],
            "low": kline["Minimo"],
            "close": kline["Fechamento"],
            "volume": kline["Volume"],
        }

    return {
        "tempo": datetime.fromtimestamp(kline[0] / 1000).strftime("%Y-%m-%d %H:%M:%S"),
        "open": kline[1],
        "high": kline[2],
        "low": kline[3],
        "close": kline[4],
        "volume": kline[5],
    }

# Função principal para obter as clarificações de tendência usando ATR
def _trend_clarifications_atr_single(symbol, time, mode , total = 10000):
    print(f"Calculating trend clarifications for {symbol} with time {time} and mode {mode}")
    cache_key = (symbol, time, mode, total)

    # Resposta em memória antes de qualquer chamada de rede ou acesso ao banco.
    # Em tempo real, os dados sao considerados frescos ate fechar o proximo candle.
    with _TREND_STATE_CACHE_LOCK:
        early_snapshot = _TREND_STATE_CACHE.get(cache_key)
        if (
            early_snapshot
            and mode == "real"
            and early_snapshot.get("expires_at", 0) > time_module.time()
        ):
            return early_snapshot["movements"]

    #  Busca os klines na Binance
    try:
        if mode == "simulation":
            # 🔁 Pega os dados do banco
            try:
                raw_data = get_klines_data_simulation(symbol)
                print(f"✅ Dados baixados com sucesso: {len(raw_data) if raw_data else 0} registros")
            except Exception as download_e:
                raise ValueError(f"Não foi possível baixar dados: {str(download_e)}")
            
            if not raw_data:
                raise ValueError(f"Nenhum dado encontrado para {symbol} {time}")
            
            data = raw_data
            print(f"✅ dados formatados: {len(data)} candles")

        else:
            # 🔁 Pega os dados em tempo real da Binance
            with _TREND_STATE_CACHE_LOCK:
                stale_snapshot = _TREND_STATE_CACHE.get(cache_key)

            if stale_snapshot and stale_snapshot.get("data"):
                raw_data = get_klines(symbol, time, 1000)
                latest_data = format_raw_data(raw_data)
                data = _merge_trend_data(stale_snapshot["data"], latest_data)
                data = data[-total:]
            else:
                raw_data = get_klines(symbol, time, total)
                data = format_raw_data(raw_data)
            print(f"✅ dados formatados: {len(data)} candles")

        # Garante que a sequência de candles esteja ordenada pelo tempo para manter ATR e classificação sincronizados
        data = sorted(data, key=lambda x: x["Tempo"])

    except ValueError as e:
        print(f"❌ Erro ao buscar klines de {symbol}: {str(e)}")
        raise
    except Exception as e:
        print(f"❌ Erro ao buscar klines de {symbol}: {str(e)}")
        raise Exception(f"Erro ao buscar klines de {symbol}: {str(e)}")

    cache_key = (symbol, time, mode, total)
    data_signature = _trend_data_signature(data)
    snapshot = None

    with _TREND_STATE_CACHE_LOCK:
        cached_snapshot = _TREND_STATE_CACHE.get(cache_key)
        if cached_snapshot and _trend_snapshot_matches(
            cached_snapshot["data_signature"], data_signature
        ):
            snapshot = copy.deepcopy(cached_snapshot)

        if snapshot is not None:
            previous_length = len(snapshot["data_signature"])
            if len(data) == previous_length:
                return copy.deepcopy(snapshot["movements"])

    # Extrai preços de fechamento e tempos
    closes = [item["Fechamento"] for item in data]
    timestamps = [item["Tempo"] for item in data]
    
    print(f"✅ closes: {len(closes)}, timestamps: {len(timestamps)}")

    atr_period = 182
    if snapshot is not None:
        atrs = _extend_cached_atrs(
            snapshot["atrs"],
            data,
            previous_length,
            atr_period,
        )
    else:
        atrs = calculate_atr_wilder_from_data(data, period=atr_period)
    print(f"✅ ATRs calculados: {len(atrs) if atrs else 0}")
    
    if not atrs:
        raise ValueError("ATR não pôde ser calculado.")

    verify_time_multiply =  18 # 18

    # Sincroniza o ATR com cada candle para manter a classificação alinhada à volatilidade
    # A cada iteração, limit e confirmar são recalculados com base no ATR do candle atual.
    base_atr = atrs[0]
    atr = base_atr * verify_time_multiply
    confir = atr / 2
    confir_round = confir
    print(f"✅ ATR inicial: {base_atr}, limite inicial: {atr}, confirmação inicial: {confir_round}")
    
    limit = atr

    # Inicializa variáveis de controle
    cont = 0
    movements = []
    candles = []
    state = "inicio"
    top = closes[0]
    bottom = closes[0]
    reference_point = closes[0]
    starting_point = closes[0]
    current_trend = None

    # pivos de tendencia
    last_pivot_high = None
    last_pivot_down = None

    # pivos de reação natural secundária
    last_pivot_reaction_sec_high = None
    last_pivot_reaction_sec_low = None
    last_pivot_reaction_sec_high_temp = None
    last_pivot_reaction_sec_low_temp = None

    # pivos de rally natural
    last_pivot_rally_high = None
    last_pivot_rally_low = None
    last_pivot_rally_high_temp = None
    last_pivot_rally_low_temp = None
    
    # pivos de reação secundária dentro do rally natural
    last_pivot_rally_sec_low = None
    last_pivot_rally_sec_low_temp = None
    last_pivot_rally_sec_high = None
    last_pivot_rally_sec_high_temp = None

    if snapshot is not None:
        state = snapshot["state"]
        top = snapshot["top"]
        bottom = snapshot["bottom"]
        reference_point = snapshot["reference_point"]
        starting_point = snapshot["starting_point"]
        current_trend = snapshot["current_trend"]
        cont = snapshot["cont"]
        movements = copy.deepcopy(snapshot["movements"])
        candles = copy.deepcopy(snapshot["candles"])
        accumulated_volume = snapshot["accumulated_volume"]

        last_pivot_high = snapshot["last_pivot_high"]
        last_pivot_down = snapshot["last_pivot_down"]
        last_pivot_reaction_sec_high = snapshot["last_pivot_reaction_sec_high"]
        last_pivot_reaction_sec_low = snapshot["last_pivot_reaction_sec_low"]
        last_pivot_reaction_sec_high_temp = snapshot["last_pivot_reaction_sec_high_temp"]
        last_pivot_reaction_sec_low_temp = snapshot["last_pivot_reaction_sec_low_temp"]
        last_pivot_rally_high = snapshot["last_pivot_rally_high"]
        last_pivot_rally_low = snapshot["last_pivot_rally_low"]
        last_pivot_rally_high_temp = snapshot["last_pivot_rally_high_temp"]
        last_pivot_rally_low_temp = snapshot["last_pivot_rally_low_temp"]
        last_pivot_rally_sec_low = snapshot["last_pivot_rally_sec_low"]
        last_pivot_rally_sec_low_temp = snapshot["last_pivot_rally_sec_low_temp"]
        last_pivot_rally_sec_high = snapshot["last_pivot_rally_sec_high"]
        last_pivot_rally_sec_high_temp = snapshot["last_pivot_rally_sec_high_temp"]

    if snapshot is None:
        # Primeiro ponto é sempre um Rally Natural Inicial
        movements.append(
            {
                "closeTime": timestamps[0],
                "closePrice": reference_point,
                "tipo": "Rally Natural (inicial)",
                "limite": limit,
            }
        )

        # Salvar dados completos antes da classificação
        for r in data:
            candles.append(_format_candle_for_response(r))

        accumulated_volume = candles[0]["volume"]
        start_index = 1
    else:
        start_index = previous_length
        for r in data[start_index:]:
            candles.append(_format_candle_for_response(r))
    
    # Salva os dados completos em outra tabela antes de classificar

    for i in range(start_index, len(closes)):
        current_atr = _get_atr_for_candle(atrs, i, atr_period)
        limit = current_atr * verify_time_multiply
        confirmar = limit / 2

        price = closes[i]
        tempo = timestamps[i]
        added_movement = False  # Controle para evitar duplicação
        cont += 1
        price = price
        accumulated_volume += candles[i]["volume"]
        # === ESTADO INICIAL ===
        # Detecta início de tendência
        if state == "inicio":
            if not added_movement and price >= reference_point + limit:
                # Inicia tendência de alta
                state = "tendencia_alta"
                current_trend = "Alta"
                last_pivot_high = price
                top = price
                reference_point = price
                movements.append(
                    {
                        "closeTime": tempo,
                        "closePrice": price,
                        "tipo": "Tendência Alta (compra)",
                        "limite": limit,
                    }
                )
                added_movement = True

            elif not added_movement and price <= reference_point - limit:
                # Inicia tendência de baixa
                state = "tendencia_baixa"
                current_trend = "Baixa"
                last_pivot_down = price
                bottom = price
                reference_point = price
                movements.append(
                    {
                        "closeTime": tempo,
                        "closePrice": price,
                        "tipo": "Tendência Baixa (venda)",
                        "limite": limit,
                    }
                )
                added_movement = True

        # === TENDÊNCIA DE ALTA ===
        elif not added_movement and state == "tendencia_alta":
            if price > top:
                # Continua tendência de alta
                top = price
                last_pivot_high = price
                reference_point = price
                movements.append(
                    {
                        "closeTime": tempo,
                        "closePrice": price,
                        "tipo": "Tendência Alta (topo)",
                        "limite": limit,
                    }
                )
                added_movement = True
            elif not added_movement and price <= top - limit:
                # Transição para reação natural (correção)
                state = "reacao_natural"
                last_pivot_rally_high_temp = price
                bottom = price
                reference_point = price
                movements.append(
                    {
                        "closeTime": tempo,
                        "closePrice": price,
                        "tipo": "Reação Natural (Alta)",
                        "limite": limit,
                    }
                )
                added_movement = True

        # === TENDÊNCIA DE BAIXA ===
        elif not added_movement and state == "tendencia_baixa":
            if price < bottom:
                # Continua tendência de baixa
                bottom = price
                last_pivot_down = price
                reference_point = price
                movements.append(
                    {
                        "closeTime": tempo,
                        "closePrice": price,
                        "tipo": "Tendência Baixa (fundo)",
                        "limite": limit,
                    }
                )
                added_movement = True
            elif not added_movement and price >= bottom + limit:
                # Transição para reação natural (correção)
                state = "reacao_natural"
                top = price
                last_pivot_rally_low_temp = price
                reference_point = price
                movements.append(
                    {
                        "closeTime": tempo,
                        "closePrice": price,
                        "tipo": "Reação Natural (Baixa)",
                        "limite": limit,
                    }
                )
                added_movement = True

        # === REAÇÃO NATURAL ===
        elif state == "reacao_natural":
            if current_trend == "Alta":
                # Vindo de tendência de alta
                if not added_movement and price < bottom:
                    # Continuação da reação
                    bottom = price
                    last_pivot_rally_high_temp = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Reação Natural (fundo)",
                            "limite": limit,
                        }
                    )
                    added_movement = True
                elif (
                    not added_movement
                    and last_pivot_high is not None
                    and price >= bottom + limit
                    and price <= last_pivot_high
                ):
                    # Rally Natural (recuperacao)
                    state = "rally_natural"
                    top = price
                    last_pivot_rally_high = last_pivot_rally_high_temp
                    last_pivot_reaction_sec_high_temp = price
                    last_pivot_rally_low = None
                    starting_point = None
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Rally Natural (Alta)",
                            "limite": limit,
                        }
                    )
                    added_movement = True

                elif (
                    not added_movement
                    and last_pivot_high is not None
                    and price >= last_pivot_high + (confirmar * 1.2)
                ):
                    state = "tendencia_alta"
                    current_trend = "Alta"
                    last_pivot_high = price
                    top = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Alta (compra)",
                            "limite": limit,
                        }
                    )
                    added_movement = True

                elif (
                    not added_movement
                    and starting_point is not None
                    and price <= starting_point - (confirmar * 1.2)
                ):
                    # Reversão para tendência de baixa
                    state = "tendencia_baixa"
                    current_trend = "Baixa"
                    bottom = price
                    last_pivot_down = price
                    starting_point = None
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Baixa (venda)",
                            "limite": limit,
                        }
                    )
                    added_movement = True

                elif (
                    not added_movement
                    and last_pivot_rally_high is not None
                    and price <= last_pivot_rally_high - (confirmar * 1.2)
                ):
                    # Reversão para tendência de baixa
                    state = "tendencia_baixa"
                    current_trend = "Baixa"
                    bottom = price
                    last_pivot_down = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Baixa (venda)",
                            "limite": limit,
                        }
                    )
                    added_movement = True
                elif (
                    not added_movement
                    and last_pivot_down is not None
                    and price <= last_pivot_down - (confirmar * 1.2)
                ):
                    # Reversão para tendência de baixa
                    state = "tendencia_baixa"
                    current_trend = "Baixa"
                    bottom = price
                    last_pivot_down = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Baixa (venda)",
                            "limite": limit,
                        }
                    )
                    added_movement = True
                elif (
                    not added_movement
                    and last_pivot_reaction_sec_low is not None
                    and price <= last_pivot_reaction_sec_low - (confirmar * 1.2)
                ):
                    # Reversão para tendência de baixa
                    state = "tendencia_baixa"
                    current_trend = "Baixa"
                    bottom = price
                    last_pivot_reaction_sec_low = None
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Baixa (venda)",
                            "limite": limit,
                        }
                    )
                    added_movement = True

            elif current_trend == "Baixa":
                # Vindo de tendência baixa
                if not added_movement and price > top:
                    # Continuação da reação
                    top = price
                    last_pivot_rally_low_temp = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Reação Natural (topo)",
                            "limite": limit,
                        }
                    )
                    added_movement = True
                elif (
                    not added_movement
                    and last_pivot_down is not None
                    and price <= top - limit
                    and price >= last_pivot_down
                ):
                    # Rally Natural (respiro de baixa)
                    state = "rally_natural"
                    bottom = price
                    last_pivot_rally_low = last_pivot_rally_low_temp
                    last_pivot_reaction_sec_low_temp = price
                    last_pivot_rally_high = None
                    starting_point = None
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Rally Natural (Baixa)",
                            "limite": limit,
                        }
                    )
                    added_movement = True

                elif (
                    not added_movement
                    and last_pivot_down is not None
                    and price <= last_pivot_down - (confirmar * 1.2)
                ):
                    # Reversão para tendência de baixa
                    state = "tendencia_baixa"
                    current_trend = "Baixa"
                    bottom = price
                    last_pivot_down = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Baixa (venda)",
                            "limite": limit,
                        }
                    )
                    added_movement = True

                elif (
                    not added_movement
                    and starting_point is not None
                    and price >= starting_point + (confirmar * 1.2)
                ):
                    # Reversão para tendência de alta
                    state = "tendencia_alta"
                    current_trend = "Alta"
                    top = price
                    last_pivot_high = price
                    starting_point = None
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Alta (compra)",
                            "limite": limit,
                        }
                    )
                    added_movement = True

                elif (
                    not added_movement
                    and last_pivot_rally_low is not None
                    and price >= last_pivot_rally_low + (confirmar * 1.2)
                ):
                    state = "tendencia_alta"
                    current_trend = "Alta"
                    top = price
                    last_pivot_high = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Alta (compra)",
                            "limite": limit,
                        }
                    )
                    added_movement = True

                elif (
                    not added_movement
                    and last_pivot_high is not None
                    and price >= last_pivot_high + (confirmar * 1.2)
                ):
                    state = "tendencia_alta"
                    current_trend = "Alta"
                    top = price
                    last_pivot_high = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Alta (compra)",
                            "limite": limit,
                        }
                    )
                    added_movement = True

                elif (
                    not added_movement
                    and last_pivot_reaction_sec_high is not None
                    and price >= last_pivot_reaction_sec_high + (confirmar * 1.2)
                ):
                    state = "tendencia_alta"
                    current_trend = "Alta"
                    top = price
                    last_pivot_reaction_sec_high = None
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Alta (compra)",
                            "limite": limit,
                        }
                    )
                    added_movement = True

        # === RALLY NATURAL ===
        elif state == "rally_natural":
            if current_trend == "Alta":
                # Vindo de tendência alta
                if (
                    not added_movement
                    and price > top
                    and price < last_pivot_high
                ):
                    # Continuação do rally
                    top = price
                    last_pivot_reaction_sec_high_temp = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Rally Natural (topo)",
                            "limite": limit,
                        }
                    )
                    added_movement = True
                elif (
                    not added_movement
                    and last_pivot_high is not None
                    and price >= last_pivot_high + (confirmar * 1.2)
                ):
                    # Retomada da tendência de alta
                    state = "tendencia_alta"
                    last_pivot_high = price
                    current_trend = "Alta"
                    top = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Alta (compra)",
                            "limite": limit,
                        }
                    )
                    added_movement = True
                elif (
                    not added_movement
                    and last_pivot_rally_high is not None
                    and price <= top - limit
                    and price >= last_pivot_rally_high
                ):
                    state = "reacao_secundaria"
                    bottom = price
                    last_pivot_reaction_sec_high = last_pivot_reaction_sec_high_temp
                    last_pivot_rally_sec_high_temp = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Reação secundária",
                            "limite": limit,
                        }
                    )
                    added_movement = True
                elif (
                    not added_movement
                    and last_pivot_rally_high is not None
                    and price <= last_pivot_rally_high - (confirmar * 1.2)
                ):
                    state = "tendencia_baixa"
                    bottom = price
                    current_trend = "Baixa"
                    last_pivot_down = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Baixa (venda)",
                            "limite": limit,
                        }
                    )
                    added_movement = True

            elif current_trend == "Baixa":
                # Vindo de tendência baixa
                if (
                    not added_movement
                    and price < bottom
                    and price > last_pivot_down
                ):
                    # Continuação do rally
                    bottom = price
                    reference_point = price
                    last_pivot_reaction_sec_low_temp = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Rally Natural (fundo)",
                            "limite": limit,
                        }
                    )
                    added_movement = True
                elif (
                    not added_movement and price <= last_pivot_down - (confirmar * 1.2)
                ):
                    # Retomada da tendência de baixa
                    bottom = price
                    last_pivot_down = price
                    reference_point = price
                    state = "tendencia_baixa"
                    current_trend = "Baixa"
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Baixa (venda)",
                            "limite": limit,
                        }
                    )
                    added_movement = True
                elif (
                    not added_movement
                    and last_pivot_rally_low is not None
                    and price >= bottom + limit
                    and price <= last_pivot_rally_low
                ):
                    state = "reacao_secundaria"
                    top = price
                    last_pivot_reaction_sec_low = last_pivot_reaction_sec_low_temp
                    last_pivot_rally_sec_low_temp = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Reação secundária",
                            "limite": limit,
                        }
                    )
                    added_movement = True
                elif (
                    not added_movement
                    and last_pivot_rally_low is not None
                    and price >= last_pivot_rally_low + (confirmar * 1.2)
                ):
                    state = "tendencia_alta"
                    top = price
                    current_trend = "Alta"
                    last_pivot_high = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Alta (compra)",
                            "limite": limit,
                        }
                    )
                    added_movement = True


        # ======== Reação secundária ===========
        elif state == "reacao_secundaria":
            if current_trend == "Alta":
                if not added_movement and price < bottom:
                    last_pivot_rally_sec_high_temp = price
                    bottom = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Reação secundária (Fundo)",
                            "limite": limit,
                        }
                    )
                    added_movement = True

                elif (
                    not added_movement
                    and last_pivot_reaction_sec_high is not None
                    and price >= bottom + limit
                    and price <= last_pivot_reaction_sec_high
                ):
                    # rally secundário
                    state = "rally_secundario"
                    top = price
                    last_pivot_rally_sec_high = last_pivot_rally_sec_high_temp
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Rally secundário (Alta)",
                            "limite": limit,
                        }
                    )
                    added_movement = True
                # Rompimento depois de uma reação sec
                elif (
                    not added_movement
                    and last_pivot_reaction_sec_high is not None
                    and price >= last_pivot_reaction_sec_high +  (confirmar * 1.2)
                ):
                    state = "tendencia_alta"
                    current_trend = "Alta"
                    last_pivot_high = price
                    top = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Alta (compra)",
                            "limite": limit,
                        }
                    )
                    added_movement = True

                elif (
                    not added_movement
                    and last_pivot_high is not None
                    and price >= last_pivot_high + (confirmar * 1.2)
                ):
                    state = "tendencia_alta"
                    current_trend = "Alta"
                    last_pivot_high = price
                    top = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Alta (compra)",
                            "limite": limit,
                        }
                    )
                    added_movement = True
                elif (
                    not added_movement
                    and last_pivot_rally_high is not None
                    and price <= last_pivot_rally_high - (confirmar * 1.2)
                ):
                    state = "tendencia_baixa"
                    current_trend = "Baixa"
                    last_pivot_down = price
                    last_pivot_rally_high = None
                    bottom = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Baixa (venda)",
                            "limite": limit,
                        }
                    )
                    added_movement = True

            elif current_trend == "Baixa":
                # vindo de tendência de baixa
                if not added_movement and price > top:
                    top = price
                    last_pivot_rally_sec_low_temp = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Reação secundária (topo)",
                            "limite": limit,
                        }
                    )
                    added_movement = True
                elif (
                    not added_movement
                    and last_pivot_reaction_sec_low is not None
                    and price <= top - limit
                    and price >= last_pivot_reaction_sec_low
                ):
                    state = "rally_secundario"
                    bottom = price
                    last_pivot_rally_sec_low = last_pivot_rally_sec_low_temp
                    current_trend = "Baixa"
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Rally secundário (Baixa)",
                            "limite": limit,
                        }
                    )
                    added_movement = True
                # Rompimento depois de uma reação sec
                elif (
                    not added_movement
                    and last_pivot_reaction_sec_low is not None
                    and price <= last_pivot_reaction_sec_low - (confirmar * 1.2)
                ):
                    state = "tendencia_baixa"
                    bottom = price
                    last_pivot_down = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Baixa (venda)",
                            "limite": limit,
                        }
                    )
                    added_movement = True

                elif (
                    not added_movement
                    and last_pivot_down is not None
                    and last_pivot_down
                    and price <= last_pivot_down - (confirmar * 1.2)
                ):
                    state = "tendencia_baixa"
                    current_trend = "Baixa"
                    last_pivot_down = price
                    bottom = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Baixa (venda)",
                            "limite": limit,
                        }
                    )
                    added_movement = True

                elif (
                    not added_movement
                    and last_pivot_rally_low is not None
                    and price >= last_pivot_rally_low + (confirmar * 1.2)
                ):
                    state = "tendencia_alta"
                    current_trend = "Alta"
                    last_pivot_high = price
                    top = price
                    last_pivot_rally_low = None
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Alta (compra)",
                            "limite": limit,
                        }
                    )
                    added_movement = True


                    

            # ======== Rally secundária ===========
        elif state == "rally_secundario":
            if current_trend == "Alta":
                if not added_movement and price > top:
                    top = price
                    reference_point = price
                    last_pivot_rally_sec_high = None
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Rally secundário (Topo)",
                            "limite": limit,
                        }
                    )
                    added_movement = True
                elif (
                    not added_movement
                    and last_pivot_reaction_sec_low is not None
                    and price <= top - limit
                    and price >= last_pivot_reaction_sec_high
                ):
                    state = "reacao_secundaria"
                    bottom = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Reação secundária",
                            "limite": limit,
                        }
                    )
                    added_movement = True
                elif (
                    not added_movement
                    and last_pivot_rally_high is not None
                    and price <= top - limit
                    and price >= last_pivot_rally_high
                ):
                    state = "reacao_secundaria"
                    bottom = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Reação secundária",
                            "limite": limit,
                        }
                    )
                    added_movement = True

                elif (
                    not added_movement
                    and last_pivot_rally_high is not None
                    and price <= last_pivot_rally_high - (confirmar * 1.2)
                ):
                    state = "tendencia_baixa"
                    current_trend = "Baixa"
                    bottom = price
                    last_pivot_down = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Baixa (venda)",
                            "limite": limit,
                        }
                    )
                    added_movement = True

                elif (
                    not added_movement
                    and last_pivot_reaction_sec_high is not None
                    and price >= last_pivot_reaction_sec_high + (confirmar * 1.2)
                ):
                    state = "tendencia_alta"
                    current_trend = "Alta"
                    last_pivot_high = price
                    top = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Alta (compra)",
                            "limite": limit,
                        }
                    )
                    added_movement = True   

                elif (
                    not added_movement
                    and last_pivot_high is not None
                    and price >= last_pivot_high + (confirmar * 1.2)
                ):
                    state = "tendencia_alta"
                    current_trend = "Alta"
                    last_pivot_high = price
                    top = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Alta (compra)",
                            "limite": limit,
                        }
                    )
                    added_movement = True


            elif current_trend == "Baixa":
                # vindo de tendência de baixa
                if not added_movement and price < bottom:
                    bottom = price
                    reference_point = price
                    last_pivot_rally_sec_low = None
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Rally secundário (Fundo)",
                            "limite": limit,
                        }
                    )
                    added_movement = True
                elif (
                    not added_movement
                    and last_pivot_reaction_sec_low is not None
                    and price >= bottom + limit
                    and price <= last_pivot_reaction_sec_low
                ):
                    state = "reacao_secundaria"
                    top = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Reação secundária (Baixa)",
                            "limite": limit,
                        }
                    )
                    added_movement = True

                elif (
                    not added_movement
                    and last_pivot_reaction_sec_low is not None
                    and price >= bottom + limit
                    and price <= last_pivot_rally_low
                ):
                    state = "reacao_secundaria"
                    top = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Reação secundária",
                            "limite": limit,
                        }
                    )
                    added_movement = True
                elif (
                    not added_movement
                    and last_pivot_rally_low is not None
                    and price >= last_pivot_rally_low + (confirmar * 1.2)
                ):
                    state = "tendencia_alta"
                    current_trend = "Alta"
                    top = price
                    last_pivot_high = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Alta (compra)",
                            "limite": limit,
                        }
                    )
                    added_movement = True

                elif (
                    not added_movement
                    and last_pivot_reaction_sec_low is not None
                    and price <= last_pivot_reaction_sec_low - (confirmar * 1.2)
                ):
                    state = "tendencia_baixa"
                    current_trend = "Baixa"
                    bottom = price
                    last_pivot_down = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Baixa (venda)",
                            "limite": limit,
                        }
                    )
                    added_movement = True 
                     
                elif (
                    not added_movement
                    and last_pivot_down is not None
                    and price <= last_pivot_down - (confirmar * 1.2)
                ):
                    state = "tendencia_baixa"
                    current_trend = "Baixa"
                    bottom = price
                    last_pivot_down = price
                    reference_point = price
                    movements.append(
                        {
                            "closeTime": tempo,
                            "closePrice": price,
                            "tipo": "Tendência Baixa (venda)",
                            "limite": limit,
                        }
                    )
                    added_movement = True

        if added_movement:
            movements[-1]["volume"] = accumulated_volume
            accumulated_volume = 0


    point_pivot = pivots_classification(movements)

    pivot_by_position = {
        (p["pivot_closeTime"], p["pivot_closePrice"]): p
        for p in point_pivot
    }

    # Cria lista de tuplas para bulk insert
    movements_to_save = []
    for m in movements:
        date = m["closeTime"]
        price = m["closePrice"]
        type = m["tipo"]
        atr = m["limite"]

        pivot = pivot_by_position.get((date, price))
        if pivot is not None:
            m["pivot"] = pivot

        movements_to_save.append((date, price, type, atr))

    cache_snapshot = {
        "data_signature": data_signature,
        "data": copy.deepcopy(data),
        "expires_at": _trend_next_expiration(time) if mode == "real" else 0,
        "atrs": list(atrs),
        "movements": copy.deepcopy(movements),
        "candles": copy.deepcopy(candles),
        "accumulated_volume": accumulated_volume,
        "cont": cont,
        "state": state,
        "top": top,
        "bottom": bottom,
        "reference_point": reference_point,
        "starting_point": starting_point,
        "current_trend": current_trend,
        "last_pivot_high": last_pivot_high,
        "last_pivot_down": last_pivot_down,
        "last_pivot_reaction_sec_high": last_pivot_reaction_sec_high,
        "last_pivot_reaction_sec_low": last_pivot_reaction_sec_low,
        "last_pivot_reaction_sec_high_temp": last_pivot_reaction_sec_high_temp,
        "last_pivot_reaction_sec_low_temp": last_pivot_reaction_sec_low_temp,
        "last_pivot_rally_high": last_pivot_rally_high,
        "last_pivot_rally_low": last_pivot_rally_low,
        "last_pivot_rally_high_temp": last_pivot_rally_high_temp,
        "last_pivot_rally_low_temp": last_pivot_rally_low_temp,
        "last_pivot_rally_sec_low": last_pivot_rally_sec_low,
        "last_pivot_rally_sec_low_temp": last_pivot_rally_sec_low_temp,
        "last_pivot_rally_sec_high": last_pivot_rally_sec_high,
        "last_pivot_rally_sec_high_temp": last_pivot_rally_sec_high_temp,
    }

    with _TREND_STATE_CACHE_LOCK:
        _TREND_STATE_CACHE[cache_key] = cache_snapshot
        if len(_TREND_STATE_CACHE) > _TREND_STATE_CACHE_MAX_SIZE:
            oldest_key = next(iter(_TREND_STATE_CACHE))
            del _TREND_STATE_CACHE[oldest_key]

    # Mantém o formato original e adiciona a classificação de cada movimento.
    return copy.deepcopy(movements)

def trend_clarifications_atr(symbols, time="5m", mode="real"):
    default_symbols = get_stored_symbols()

    if symbols is None or symbols == "":
        symbols_to_process = default_symbols
    elif isinstance(symbols, str):
        symbols_to_process = [
            symbol.strip().upper()
            for symbol in symbols.split(",")
            if symbol.strip()
        ]
    else:
        symbols_to_process = [
            str(symbol).strip().upper()
            for symbol in symbols
            if str(symbol).strip()
        ]

    if not symbols_to_process:
        raise ValueError("Informe pelo menos um símbolo válido.")

    def classify_symbol(index_symbol):
        index, symbol = index_symbol
        movements = _trend_clarifications_atr_single(symbol, time, mode)
        return {
            "index": index,
            "symbol": symbol,
            "movements": movements,
        }

    max_workers = min(len(symbols_to_process), 4)

    if max_workers == 1:
        results = [classify_symbol((0, symbols_to_process[0]))]
    else:
        with ThreadPoolExecutor(max_workers=max_workers) as executor:
            results = list(executor.map(classify_symbol, enumerate(symbols_to_process)))


    return results






