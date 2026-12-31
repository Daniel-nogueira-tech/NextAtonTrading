from flask import Blueprint, jsonify, request
from controllers.data_correlations_controller import index_correlated, get_correlated_index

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
    symbol = request.args.get("symbol")
    time = request.args.get("time", "5m")
    mode = request.args.get("mode", "real")
    start = request.args.get("start", "2021-01")
    end = request.args.get("end", "2021-12")

    index_correlated(
        time=time,
        mode=mode,
        total=5000,
        start=start,
        end=end,
    )
    index = get_correlated_index(symbol)

    return jsonify(index)