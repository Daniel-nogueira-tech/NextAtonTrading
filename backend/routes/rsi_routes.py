from flask import Blueprint, jsonify, request
from data_service.data_service import data_service
from controllers.symbols_controller import get_stored_symbols


DEFAULT_RSI_PAGE_SIZE = 10
MAX_RSI_PAGE_SIZE = 50


def _parse_positive_int(value, default, maximum=None):
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        parsed = default

    if parsed < 1:
        parsed = default
    if maximum is not None:
        parsed = min(parsed, maximum)
    return parsed


def _normalize_symbols(symbols):
    if symbols is None or symbols == "":
        return [str(symbol).strip().upper() for symbol in get_stored_symbols() if str(symbol).strip()]
    if isinstance(symbols, str):
        return [symbol.strip().upper() for symbol in symbols.split(",") if symbol.strip()]
    return [str(symbol).strip().upper() for symbol in symbols if str(symbol).strip()]

rsi_bp = Blueprint('rsi', __name__)

@rsi_bp.route('/api/rsi', methods=['GET', 'POST'])
def rsi_route():
    try:
        symbols = request.args.getlist('symbols')
        if len(symbols) == 1 and ',' in symbols[0]:
            symbols = symbols[0]
        elif not symbols:
            symbols = request.args.get('symbol')

        period = int(request.args.get('period', 20)) # 16
        media_period = int(request.args.get('media_period', 4)) #16
        mode = request.args.get('mode', '')
        page = _parse_positive_int(request.args.get('page'), 1)
        page_size = _parse_positive_int(
            request.args.get('page_size', request.args.get('limit')),
            DEFAULT_RSI_PAGE_SIZE,
            MAX_RSI_PAGE_SIZE,
        )

        # verificações básicas dos parâmetros
        if symbols is not None and not isinstance(symbols, (str, list)):
            raise ValueError("symbols deve ser uma string ou uma lista válida")
        if not isinstance(period, int) or period <= 0:
            raise ValueError("period deve ser um inteiro positivo")
        if not isinstance(media_period, int) or media_period <= 0:
            raise ValueError("media_period deve ser um inteiro positivo")
        if mode not in ["real", "simulation"]:
            raise ValueError("mode deve ser 'real' ou 'simulation'")    

        all_symbols = _normalize_symbols(symbols)
        if not all_symbols:
            raise ValueError("Informe pelo menos um símbolo válido.")

        total_items = len(all_symbols)
        total_pages = max(1, (total_items + page_size - 1) // page_size)
        page = min(page, total_pages)
        offset = (page - 1) * page_size
        page_symbols = all_symbols[offset:offset + page_size]

        rsi_data = data_service.add_rsi(
            symbols=page_symbols,
            period=period,
            media_period=media_period,
            mode=mode,
        )

        for block_index, block in enumerate(rsi_data):
            block["index"] = offset + block_index

        return jsonify({
            "status": "success",
            "data": rsi_data,
            "symbols": page_symbols,
            "period": period,
            "media_period": media_period,
            "pagination": {
                "page": page,
                "page_size": page_size,
                "total_items": total_items,
                "total_pages": total_pages,
                "has_next": page < total_pages,
                "has_previous": page > 1,
            },
        })

    except Exception as e:
        return jsonify({
            "status": "error",
            "message": str(e)
        }), 400
