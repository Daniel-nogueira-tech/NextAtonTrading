from controllers.price_data_controller import get_price_data
from flask import Blueprint, jsonify, request
from data_service.data_service import data_service
from controllers.symbols_controller import get_stored_symbols


DEFAULT_PRICE_PAGE_SIZE = 10
MAX_PRICE_PAGE_SIZE = 50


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


def _normalize_symbols(symbol):
    if symbol is None or str(symbol).strip() == "":
        return [str(item).strip().upper() for item in get_stored_symbols() if str(item).strip()]
    if isinstance(symbol, str):
        return [item.strip().upper() for item in symbol.split(",") if item.strip()]
    return [str(item).strip().upper() for item in symbol if str(item).strip()]


price_data_bp = Blueprint('price_data', __name__)

@price_data_bp.route('/api/price_data', methods=['GET'])
def get_price_data_route():
    try:
        symbol = request.args.get('symbol', '').upper()
        time = request.args.get('time', '5m').strip()
        mode = request.args.get('mode', 'real').strip()
        page = _parse_positive_int(request.args.get('page'), 1)
        page_size = _parse_positive_int(
            request.args.get('page_size', request.args.get('limit')),
            DEFAULT_PRICE_PAGE_SIZE,
            MAX_PRICE_PAGE_SIZE,
        )

        if not time or not isinstance(time, str) or time[-1] not in ['m', 'h', 'd']:
            raise ValueError("time deve ser um intervalo válido")
        if mode not in ["real", "simulation"]:
            raise ValueError("mode deve ser 'real' ou 'simulation'")

        all_symbols = _normalize_symbols(symbol)
        if not all_symbols:
            raise ValueError("Informe pelo menos um símbolo válido.")

        total_items = len(all_symbols)
        total_pages = max(1, (total_items + page_size - 1) // page_size)
        page = min(page, total_pages)
        offset = (page - 1) * page_size
        page_symbols = all_symbols[offset:offset + page_size]

        price_data = data_service.add_price(
            mode=mode,
            symbol=page_symbols,
            time=time,
        )

        for block_index, block in enumerate(price_data):
            block["index"] = offset + block_index

        return jsonify({
            "status": "success",
            "data": price_data,
            "symbols": page_symbols,
            "time": time,
            "mode": mode,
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
            "message": str(e),
        }), 400