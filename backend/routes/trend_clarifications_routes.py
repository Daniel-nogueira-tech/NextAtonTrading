from flask import Blueprint, jsonify, request
from data_service.data_service import data_service
from controllers.symbols_controller import get_stored_symbols


DEFAULT_TREND_PAGE_SIZE = 10
MAX_TREND_PAGE_SIZE = 50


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

trend_bp = Blueprint('trend', __name__)

@trend_bp.route('/api/trend', methods=['GET','POST'])
def get_trend():

    try:
        symbols = request.args.getlist('symbols')

        if len(symbols) == 1 and ',' in symbols[0]:
            symbols = symbols[0]
        elif not symbols:
            symbols = request.args.get('symbol')

        time = request.args.get('time', '5m').strip()
        mode = request.args.get('mode', 'real').strip()
        page = _parse_positive_int(request.args.get('page'), 1)
        page_size = _parse_positive_int(
            request.args.get('page_size', request.args.get('limit')),
            DEFAULT_TREND_PAGE_SIZE,
            MAX_TREND_PAGE_SIZE,
        )

        # Validações básicas dos parâmetros
        if symbols is not None and not isinstance(symbols, (str, list)):
           return jsonify({"error": "symbols deve ser uma string ou uma lista válida"}), 400
        if not time or not isinstance(time, str) or time[-1] not in ['m', 'h', 'd']:
           return jsonify({"error": "time deve ser um intervalo válido (ex: '1h', '15m', etc.)"}), 400
        if mode not in ["real", "simulation"]:
          return jsonify({"error": "mode deve ser 'real' ou 'simulation'"}), 400

        all_symbols = _normalize_symbols(symbols)
        if not all_symbols:
            return jsonify({"error": "Informe pelo menos um símbolo válido."}), 400

        total_items = len(all_symbols)
        total_pages = max(1, (total_items + page_size - 1) // page_size)
        page = min(page, total_pages)
        offset = (page - 1) * page_size
        page_symbols = all_symbols[offset:offset + page_size]

        result = data_service.add_trend(page_symbols, time, mode)
        for block_index, block in enumerate(result):
            block["index"] = offset + block_index

        return jsonify({
            "status": "success",
            "data": result,
            "pagination": {
                "page": page,
                "page_size": page_size,
                "total_items": total_items,
                "total_pages": total_pages,
                "has_next": page < total_pages,
                "has_previous": page > 1,
            }
        })

    except Exception as e:
        return jsonify({"error": str(e)}), 500
