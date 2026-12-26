import { useContext, useEffect } from 'react';
import { getSymbolInfo } from '../../BinanceInforApi/BinanceInforApi.js'
import { ContextGraphics } from '../../ContextGraphics/ContextGraphics';
import { calculateProbabilityDistribution } from '../ProbabilityDistribution/ProbabilityDistribution.js'
import { parseDecimal } from '../../utils/parseDecimal.js'
import {
    calculateRiskBasedPosition,
    formatByStepSize,
    normalizeNumber,
    roundDecimal,
} from './positionSizing.js'

const calculateQuantityForSignal = (signal, symbolInfo, balanceAndRisk) => {
    const entryPrice = normalizeNumber(
        signal?.entryPrice ?? signal?.avgEntryPrice ?? signal?.expectedPriceBuy ?? signal?.expectedPriceSell
    );
    const stopPrice = normalizeNumber(
        signal?.stop ?? signal?.expectedPriceStop ?? signal?.stopPrice
    );
    const count = Math.max(1, Math.round(normalizeNumber(signal?.count, 1)));
    const totalQuantity = normalizeNumber(signal?.totalQuantity);
    if (totalQuantity > 0) {
        return totalQuantity / count;
    }

    const stepSize = Number(symbolInfo?.stepSize || 0);
    const minQty = Number(symbolInfo?.minQty || 0);
    const maxQty = Number(symbolInfo?.maxQty || 0);

    if (!entryPrice || !stopPrice || !stepSize || !minQty) return 0;

    const stopDistance = Math.abs(entryPrice - stopPrice);
    if (!stopDistance) return 0;

    const riskBudget = balanceAndRisk.balance * balanceAndRisk.risk;
    const quantityPerEntry = riskBudget / count / stopDistance;
    let quantity = formatByStepSize(quantityPerEntry, stepSize);

    if (quantity < minQty) quantity = minQty;
    if (maxQty && quantity > maxQty) quantity = maxQty;

    return quantity;
};
// ==============================|Função principal para calcular o tamanho do lote|============================== //
export const calculatePositionSize = async (lastSignal, signalsBySymbolState, balanceAndRisk) => {
    if (!lastSignal) return null;

    try {
        const balance = Number(balanceAndRisk?.balance);
        const risk = Number(balanceAndRisk?.risk);
        if (!Number.isFinite(balance) || balance <= 0 || !Number.isFinite(risk) || risk <= 0) {
            return null;
        }

        const symbolInfor = await getSymbolInfo(lastSignal);
        const symbol = lastSignal.symbol || symbolInfor?.symbol || 'UNKNOWN';
        const entryPrice = normalizeNumber(lastSignal?.avgEntryPrice ?? lastSignal?.entryPrice);
        const stopPoint = normalizeNumber(lastSignal?.stop);
        const count = normalizeNumber(lastSignal?.count, 1);


        if (!entryPrice || !stopPoint) return null;

        const isLong = lastSignal?.action === 'BUY'
        const isShort = lastSignal?.action === 'SELL';

        // 🔥 Distância do stop em PONTOS (não percentual)
        const stopDistancePoints = Math.abs(entryPrice - stopPoint);

        const stepSize = Number(symbolInfor?.stepSize || 0);
        const minQty = Number(symbolInfor?.minQty || 0);
        const maxQty = Number(symbolInfor?.maxQty || 0);

        if (!stepSize || !minQty) return null;

        const positionSizing = calculateRiskBasedPosition({
            balance,
            risk,
            entryPrice,
            stopPrice: stopPoint,
            count,
            stepSize,
            minQty,
            maxQty,
        });
        if (!positionSizing) return null;

        const adjustedQty = positionSizing.totalQuantity;
        const quantityPerEntry = positionSizing.quantityPerEntry;
        const valuePerEntry = roundDecimal(quantityPerEntry * entryPrice);
        const totalPositionValue = positionSizing.totalPositionValue;

        // 🔥Calcular risco real
        const actualRisk = positionSizing.actualRisk;
        const riskPercentage = positionSizing.riskPercentage;

        //==================================|Calcula resultado das operações|=====================================//
        const operations = [];
        const perSymbol = {};
        const toNumber = (value, fallback = 0) => {
            const n = Number(value ?? fallback);
            return Number.isFinite(n) ? n : fallback;
        };
        const symbolInfoBySymbol = Object.fromEntries(
            await Promise.all(Object.keys(signalsBySymbolState || {}).map(async (signalSymbol) => [
                signalSymbol,
                signalSymbol === symbol ? symbolInfor : await getSymbolInfo({ symbol: signalSymbol }),
            ]))
        );

        Object.entries(signalsBySymbolState || {}).forEach(([signalSymbol, signals]) => {
            if (!Array.isArray(signals)) return;

            let openPosition = null;

            signals.forEach((signal) => {
                const action = String(signal?.action || '').toUpperCase();

                if (action === 'BUY') {
                    const count = Math.max(1, Math.round(toNumber(signal?.count, 1)));
                    const entryPrice = normalizeNumber(signal?.entryPrice ?? signal?.avgEntryPrice ?? signal?.expectedPriceBuy, 0);
                    // 🔥 Usar o stop do sinal, se existir
                    const stopPrice = normalizeNumber(
                        signal?.stop ??
                        signal?.expectedPriceStop ??
                        signal?.stopPrice ??
                        (entryPrice * 0.98),
                        0
                    );
                    const entryQuantityPerEntry = calculateQuantityForSignal(
                        signal,
                        symbolInfoBySymbol[signalSymbol],
                        balanceAndRisk
                    );
                    openPosition = {
                        symbol: signalSymbol,
                        side: 'BUY',
                        count,
                        quantityPerEntry: entryQuantityPerEntry,
                        totalValue: roundDecimal(entryQuantityPerEntry * entryPrice * count),
                        entryPrice,
                        stopPrice,
                        entrySignal: signal,
                        entryTime: signal.time || null,
                    };
                    return;
                }

                if (action === 'SELL') {
                    const count = Math.max(1, Math.round(toNumber(signal?.count, 1)));
                    const entryPrice = normalizeNumber(signal?.entryPrice ?? signal?.avgEntryPrice ?? signal?.expectedPriceSell, 0);
                    // 🔥 Usar o stop do sinal, se existir
                    const stopPrice = normalizeNumber(
                        signal?.stop ??
                        signal?.expectedPriceStop ??
                        signal?.stopPrice ??
                        (entryPrice * 1.02),
                        0
                    );
                    const entryQuantityPerEntry = calculateQuantityForSignal(
                        signal,
                        symbolInfoBySymbol[signalSymbol],
                        balanceAndRisk
                    );
                    openPosition = {
                        symbol: signalSymbol,
                        side: 'SELL',
                        count,
                        quantityPerEntry: entryQuantityPerEntry,
                        totalValue: roundDecimal(entryQuantityPerEntry * entryPrice * count),
                        entryPrice,
                        stopPrice,
                        entrySignal: signal,
                        entryTime: signal.time || null,
                    };
                    return;
                }

                if (!openPosition) return;

                const exitPrice = normalizeNumber(
                    signal?.exitPrice ??
                    signal?.partialPrice ??
                    signal?.avgExitPrice ??
                    signal?.entryPrice ??
                    signal?.expectedPriceExitBuy ??
                    signal?.expectedPriceExitSell,
                    0
                );

                if (action === 'EXIT_BUY' || action === 'STOP_BUY') {
                    if (openPosition.side === 'BUY') {
                        const realizedUnits = action === 'STOP_BUY'
                            ? openPosition.count
                            : Math.min(
                                openPosition.count,
                                Math.max(1, Math.round(toNumber(signal?.count, 1)))
                            );
                        const realizedQty = openPosition.quantityPerEntry * realizedUnits;

                        // 🔥Calcular a distância do stop corretamente
                        const stopDistance = Math.max(openPosition.entryPrice - openPosition.stopPrice, 0);
                        const risk = roundDecimal(stopDistance * realizedQty);

                        const pnl = roundDecimal((exitPrice - openPosition.entryPrice) * realizedQty);
                        const margin = roundDecimal(openPosition.entryPrice * realizedQty);
                        const pnlPercent = margin > 0 ? roundDecimal((pnl / margin) * 100, 4) : 0;
                        const riskPercent = margin > 0 ? roundDecimal((risk / margin) * 100, 4) : 0;

                        operations.push({
                            symbol: signalSymbol,
                            side: 'BUY',
                            count: realizedUnits,
                            quantity: roundDecimal(realizedQty),
                            margin,
                            entryPrice: openPosition.entryPrice,
                            stopPrice: openPosition.stopPrice,
                            stopDistance: roundDecimal(stopDistance),
                            exitPrice,
                            pnl,
                            pnlPercent,
                            risk,
                            riskPercent,
                            rr: risk > 0 ? pnl / risk : 0,
                            action,
                            entryTime: openPosition.entryTime,
                            exitTime: signal.time || null,
                        });
                        openPosition.count -= realizedUnits;
                        if (openPosition.count <= 0) openPosition = null;
                    }
                    return;
                }

                if (action === 'EXIT_SELL' || action === 'STOP_SELL') {
                    if (openPosition.side === 'SELL') {
                        const realizedUnits = action === 'STOP_SELL'
                            ? openPosition.count
                            : Math.min(
                                openPosition.count,
                                Math.max(1, Math.round(toNumber(signal?.count, 1)))
                            );
                        const realizedQty = openPosition.quantityPerEntry * realizedUnits;

                        // 🔥 Calcular a distância do stop corretamente
                        const stopDistance = Math.max(openPosition.stopPrice - openPosition.entryPrice, 0);
                        const risk = roundDecimal(stopDistance * realizedQty);

                        const pnl = roundDecimal((openPosition.entryPrice - exitPrice) * realizedQty);
                        const margin = roundDecimal(openPosition.entryPrice * realizedQty);
                        const pnlPercent = margin > 0 ? roundDecimal((pnl / margin) * 100, 4) : 0;
                        const riskPercent = margin > 0 ? roundDecimal((risk / margin) * 100, 4) : 0;

                        operations.push({
                            symbol: signalSymbol,
                            side: 'SELL',
                            count: realizedUnits,
                            quantity: roundDecimal(realizedQty),
                            margin,
                            entryPrice: openPosition.entryPrice,
                            stopPrice: openPosition.stopPrice,
                            stopDistance: roundDecimal(stopDistance),
                            exitPrice,
                            pnl,
                            pnlPercent,
                            risk,
                            riskPercent,
                            rr: risk > 0 ? pnl / risk : 0,
                            action,
                            entryTime: openPosition.entryTime,
                            exitTime: signal.time || null,
                        });
                        openPosition.count -= realizedUnits;
                        if (openPosition.count <= 0) openPosition = null;
                    }
                    return;
                }
            });

            if (openPosition) {
                perSymbol[signalSymbol] = {
                    symbol: signalSymbol,
                    openPosition,
                    openPnl: null,
                };
            }
        });

        const totalProfit = operations.reduce((sum, item) => sum + (item.pnl > 0 ? item.pnl : 0), 0);
        const totalLoss = operations.reduce((sum, item) => sum + (item.pnl < 0 ? item.pnl : 0), 0);
        const netPnl = totalProfit + totalLoss;
        const totalMargin = operations.reduce((sum, item) => sum + (item.margin || 0), 0);
        const netPnlPercent = totalMargin > 0 ? (netPnl / totalMargin) * 100 : 0;

        // 🔥 Estatísticas detalhadas
        const totalRisk = operations.reduce((sum, item) => sum + item.risk, 0);
        const avgRisk = operations.length > 0 ? totalRisk / operations.length : 0;
        const avgRr = operations.length > 0 ? operations.reduce((sum, item) => sum + item.rr, 0) / operations.length : 0;
        const netRr = totalRisk > 0 ? netPnl / totalRisk : 0;
        const closedPositionResults = operations.reduce((results, operation) => {
            const key = `${operation.symbol}-${operation.side}-${operation.entryTime}`;
            const current = results[key] || {
                symbol: operation.symbol,
                side: operation.side,
                entryPrice: operation.entryPrice,
                entryTime: operation.entryTime,
                quantity: 0,
                exitQuantity: 0,
                totalPnl: 0,
                totalRisk: 0,
                totalMargin: 0,
                exits: 0,
            };

            current.quantity += operation.quantity;
            current.exitQuantity += operation.quantity;
            current.totalPnl += operation.pnl;
            current.totalRisk += operation.risk;
            current.totalMargin += operation.margin || 0;
            current.exits += 1;
            current.exitPrice = operation.exitPrice;
            current.exitTime = operation.exitTime;
            results[key] = current;
            return results;
        }, {});
        const closedPositionResultsArray = Object.values(closedPositionResults).map(result => ({
            ...result,
            quantity: roundDecimal(result.quantity),
            exitQuantity: roundDecimal(result.exitQuantity),
            totalPnl: roundDecimal(result.totalPnl),
            totalRisk: roundDecimal(result.totalRisk),
            totalMargin: roundDecimal(result.totalMargin),
            pnlPercent: result.totalMargin > 0
                ? roundDecimal((result.totalPnl / result.totalMargin) * 100, 4)
                : 0,
            riskPercent: result.totalMargin > 0
                ? roundDecimal((result.totalRisk / result.totalMargin) * 100, 4)
                : 0,
            rr: result.totalRisk > 0 ? roundDecimal(result.totalPnl / result.totalRisk, 4) : 0,
        }));
        const totalOperationResult = roundDecimal(
            closedPositionResultsArray.reduce((sum, result) => sum + result.totalPnl, 0)
        );
        const openPositions = Object.values(perSymbol).map(({ openPosition }) => ({
            ...openPosition,
            quantityPerEntry: roundDecimal(openPosition.quantityPerEntry),
            quantity: roundDecimal(openPosition.quantityPerEntry * openPosition.count),
            totalValue: roundDecimal(openPosition.quantityPerEntry * openPosition.entryPrice * openPosition.count),
            entryPrice: roundDecimal(openPosition.entryPrice),
            stopPrice: roundDecimal(openPosition.stopPrice),
            stopDistance: roundDecimal(Math.abs(openPosition.entryPrice - openPosition.stopPrice)),
            risk: roundDecimal(Math.abs(openPosition.entryPrice - openPosition.stopPrice) * openPosition.quantityPerEntry * openPosition.count),
        }));

        const openRisk = roundDecimal(openPositions.reduce((sum, position) => sum + position.risk, 0));

        const probabilityData = calculateProbabilityDistribution(operations, entryPrice);

        return {
            // === DADOS PRINCIPAIS ===
            symbol,
            side: isLong ? 'LONG' : isShort ? 'SHORT' : 'UNKNOWN',
            count: count || 0,

            // === CONFIGURAÇÃO DA OPERAÇÃO ===  
            config: {
                entryPrice: roundDecimal(entryPrice),
                stop: stopPoint,
                stopDistance: {
                    points: roundDecimal(stopDistancePoints),
                    percent: roundDecimal((stopDistancePoints / entryPrice) * 100, 2),
                }
            },

            // === DISTRIBUIÇÃO DE PROBABILIDADES ===
            probabilityDistribution: {
                distribution: probabilityData.distribution,
                summary: probabilityData.summary,
                rawReturns: probabilityData.rawReturns,
            },
            // === GESTÃO DE CAPITAL ===
            capital: {
                balance,
                riskPerTrade: balanceAndRisk.risk * 100,
                positionSize: roundDecimal(adjustedQty),
                positionValue: totalPositionValue,
                risk: {
                    amount: roundDecimal(actualRisk),
                    percentage: roundDecimal(riskPercentage, 2),
                }
            },

            // === INFORMAÇÕES DO ATIVO ===
            assetInfo: {
                minQty,
                maxQty,
                stepSize,
                tickSize: Number(symbolInfor?.tickSize || 0),
                minNotional: Number(symbolInfor?.minNotional || 0)
            },

            // === HISTÓRICO DE OPERAÇÕES ===
            history: {
                operations: operations.map(operation => ({
                    ...operation,
                    entryPrice: roundDecimal(operation.entryPrice),
                    stopPrice: roundDecimal(operation.stopPrice),
                    exitPrice: roundDecimal(operation.exitPrice),
                    quantity: roundDecimal(operation.quantity),
                    margin: roundDecimal(operation.margin),
                    pnl: roundDecimal(operation.pnl),
                    pnlPercent: roundDecimal(operation.pnlPercent, 4),
                    risk: roundDecimal(operation.risk),
                    riskPercent: roundDecimal(operation.riskPercent, 4),
                    rr: roundDecimal(operation.rr, 4),
                })),
                summary: {
                    totalOperations: operations.length,
                    wins: operations.filter((item) => item.pnl > 0).length,
                    losses: operations.filter((item) => item.pnl < 0).length,
                    winRate: operations.length
                        ? roundDecimal((operations.filter(o => o.pnl > 0).length / operations.length) * 100, 2)
                        : 0
                },
            },

            // === RESULTADOS ===
            results: {
                netPnl: roundDecimal(netPnl),
                totalProfit: roundDecimal(totalProfit),
                totalLoss: roundDecimal(totalLoss),
                avgRisk: roundDecimal(avgRisk),
                totalRisk: roundDecimal(totalRisk),
                avgRr: roundDecimal(avgRr, 4),
                netRr: roundDecimal(netRr, 4),
                netPnlPercent: roundDecimal(netPnlPercent, 4),
                totalMargin: roundDecimal(totalMargin),

            },

            // === POSIÇÕES ATUAIS ===
            positions: {
                open: openPositions,
                openRisk,
                closed: closedPositionResultsArray,
                perSymbol,
                hasOpen: Object.keys(perSymbol).length > 0,
                sizePerEntry: roundDecimal(quantityPerEntry),
                valuePerEntry,
                realizedPnl: roundDecimal(netPnl),
                totalOperationResult,
            },
        };
    } catch (error) {
        console.error('Erro ao calcular tamanho da posição:', error);
        return null;
    }
};

export const useCalculatePositionSize = (lastSignal, signalsBySymbolState) => {
    const { setResultOperations, balanceAndRisk } = useContext(ContextGraphics);

    useEffect(() => {
        let cancelled = false;

        if (!lastSignal) {
            return undefined;
        }
        const balance = parseDecimal(balanceAndRisk.balance);
        const risk = Number(balanceAndRisk.risk) / 100;
        calculatePositionSize(lastSignal, signalsBySymbolState, { balance, risk })
            .then(result => {
                if (!cancelled && result) {
                    setResultOperations(result);

                }

            })
            .catch(error => {
                console.error('Erro ao atualizar resultado das operações:', error);
            });

        return () => {
            cancelled = true;
        };


    }, [lastSignal, signalsBySymbolState, balanceAndRisk, setResultOperations]);

    return null;
};