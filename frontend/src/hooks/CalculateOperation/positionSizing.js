export const formatByStepSize = (value, stepSize) => {
    if (!stepSize || stepSize === 0) return value;

    const precision = stepSize.toString().includes('.')
        ? stepSize.toString().split('.')[1].length
        : 0;

    const stepped = Math.floor(value / stepSize) * stepSize;
    return parseFloat(stepped.toFixed(precision));
};

export const roundDecimal = (value, decimals = 8) => {
    const numberValue = Number(value);
    return Number.isFinite(numberValue) ? Number(numberValue.toFixed(decimals)) : 0;
};

export const normalizeNumber = (value, fallback = 0) => {
    const numberValue = Number(value);
    return Number.isFinite(numberValue) ? numberValue : fallback;
};

export const calculateRiskBasedPosition = ({
    balance,
    risk,
    entryPrice,
    stopPrice,
    count = 1,
    stepSize,
    minQty,
    maxQty,
}) => {
    const normalizedBalance = normalizeNumber(balance);
    const normalizedRisk = normalizeNumber(risk);
    const normalizedEntry = normalizeNumber(entryPrice);
    const normalizedStop = normalizeNumber(stopPrice);
    const normalizedCount = Math.max(1, Math.round(normalizeNumber(count, 1)));
    const normalizedStep = normalizeNumber(stepSize);
    const normalizedMin = normalizeNumber(minQty);
    const normalizedMax = normalizeNumber(maxQty);

    if (
        normalizedBalance <= 0 ||
        normalizedRisk <= 0 ||
        normalizedEntry <= 0 ||
        normalizedStop <= 0 ||
        normalizedStep <= 0 ||
        normalizedMin <= 0
    ) {
        return null;
    }

    const stopDistance = Math.abs(normalizedEntry - normalizedStop);
    if (stopDistance <= 0) return null;

    const riskBudget = normalizedBalance * normalizedRisk;
    const quantityPerEntry = riskBudget / normalizedCount / stopDistance;
    let totalQuantity = formatByStepSize(quantityPerEntry * normalizedCount, normalizedStep);

    if (totalQuantity < normalizedMin) totalQuantity = normalizedMin;
    if (normalizedMax > 0 && totalQuantity > normalizedMax) totalQuantity = normalizedMax;

    const totalPositionValue = roundDecimal(totalQuantity * normalizedEntry);
    const actualRisk = roundDecimal(totalQuantity * stopDistance);

    return {
        quantityPerEntry: roundDecimal(totalQuantity / normalizedCount),
        totalQuantity: roundDecimal(totalQuantity),
        totalPositionValue,
        actualRisk,
        riskPercentage: roundDecimal((actualRisk / normalizedBalance) * 100, 2),
        stopDistance: roundDecimal(stopDistance),
    };
};
