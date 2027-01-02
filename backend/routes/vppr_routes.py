from flask import Blueprint, jsonify, request
from data_service.data_service import data_service
from controllers.symbols_controller import get_stored_symbols


DEFAULT_VPPR_PAGE_SIZE = 10
MAX_VPPR_PAGE_SIZE = 50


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


vppr_bp = Blueprint("vppr", __name__)

@vppr_bp.route("/api/vppr", methods=["GET", "POST"])
def get_vppr_route():
    try:
        symbols = request.args.getlist("symbols")
        if len(symbols) == 1 and "," in symbols[0]:
            symbols = symbols[0]
        elif not symbols:
            symbols = request.args.get("symbol")

        time = request.args.get("time", "5m").strip()
        modo = request.args.get("modo") or request.args.get("mode", "real")
        accumulation_period = request.args.get("accumulation_period", "all") # "week", "month", "all"
        page = _parse_positive_int(request.args.get("page"), 1)
        page_size = _parse_positive_int(
            request.args.get("page_size", request.args.get("limit")),
            DEFAULT_VPPR_PAGE_SIZE,
            MAX_VPPR_PAGE_SIZE,
        )

        if symbols is not None and not isinstance(symbols, (str, list)):
            raise ValueError("symbols deve ser uma string ou uma lista válida")
        if not time or not isinstance(time, str) or time[-1] not in ["m", "h", "d"]:
            raise ValueError("time deve ser um intervalo válido")
        if modo not in ["real", "simulation"]:
            raise ValueError("modo deve ser 'real' ou 'simulation'")
        if accumulation_period not in ["week", "month", "all"]:
            raise ValueError("accumulation_period deve ser 'week', 'month' ou 'all'")

        all_symbols = _normalize_symbols(symbols)
        if not all_symbols:
            raise ValueError("Informe pelo menos um símbolo válido.")

        total_items = len(all_symbols)
        total_pages = max(1, (total_items + page_size - 1) // page_size)
        page = min(page, total_pages)
        offset = (page - 1) * page_size
        page_symbols = all_symbols[offset:offset + page_size]

        vppr_data = data_service.add_vppr(
            symbols=page_symbols,
            time=time,
            modo=modo,
            accumulation_period=accumulation_period,
        )

        for block_index, block in enumerate(vppr_data):
            block["index"] = offset + block_index

        return jsonify({
            "status": "success",
            "data": vppr_data,
            "symbols": page_symbols,
            "time": time,
            "modo": modo,
            "accumulation_period": accumulation_period,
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
