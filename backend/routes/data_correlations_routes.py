from flask import Blueprint, jsonify, request
from controllers.data_correlations_controller import index_correlated, get_correlated_index
from controllers.symbols_controller import get_stored_symbols


DEFAULT_INDEX_PAGE_SIZE = 10
MAX_INDEX_PAGE_SIZE = 50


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

data_correlations_bp = Blueprint('correlations', __name__)

@data_correlations_bp.route('/api/data_correlations', methods=['POST','GET'])
def get_data_correlations():
    time = request.args.get('time','5m')
    mode = request.args.get('mode', 'real')
    start = request.args.get('start','2021-01')
    end = request.args.get('end','2021-12')

    correlated_indices = index_correlated(
        time=time,
        mode=mode,
        total=5000,
        start=start,
        end=end,
    )

    return jsonify(correlated_indices)


@data_correlations_bp.route('/api/get_correlated_index', methods=['POST','GET'])
def get_index():
    try:
        symbols = request.args.getlist("symbols")
        if len(symbols) == 1 and "," in symbols[0]:
            symbols = symbols[0]
        elif not symbols:
            symbols = request.args.get("symbol")

        time = request.args.get("time", "5m").strip()
        mode = request.args.get("mode", "real").strip()
        start = request.args.get("start", "2021-01")
        end = request.args.get("end", "2021-12")
        page = _parse_positive_int(request.args.get("page"), 1)
        page_size = _parse_positive_int(
            request.args.get("page_size", request.args.get("limit")),
            DEFAULT_INDEX_PAGE_SIZE,
            MAX_INDEX_PAGE_SIZE,
        )

        if symbols is not None and not isinstance(symbols, (str, list)):
            raise ValueError("symbols deve ser uma string ou uma lista válida")
        if not time or not isinstance(time, str) or time[-1] not in ["m", "h", "d"]:
            raise ValueError("time deve ser um intervalo válido")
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

        index_correlated(
            time=time,
            mode=mode,
            total=5000,
            start=start,
            end=end,
        )

        index_data = []
        for block_index, current_symbol in enumerate(page_symbols):
            result = get_correlated_index(current_symbol)
            if result is not None:
                index_data.append({
                    "index": offset + block_index,
                    "symbol": current_symbol,
                    "result": result,
                })

        return jsonify({
            "status": "success",
            "data": index_data,
            "symbols": page_symbols,
            "time": time,
            "mode": mode,
            "start": start,
            "end": end,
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