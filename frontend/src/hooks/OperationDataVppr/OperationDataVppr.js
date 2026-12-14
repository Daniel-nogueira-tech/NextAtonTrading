import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ContextGraphics } from '../../ContextGraphics/ContextGraphics';

const normalizeVpprData = (vppr) => {
    if (!vppr) return [];
    const collection = vppr?.data ?? vppr;
    const groups = Array.isArray(collection) ? collection : [collection];

    return groups.flatMap((group, index) => {
        if (Array.isArray(group)) {
            return [{
                symbol: `SYMBOL_${index + 1}`,
                result: group
            }];
        }
        if (Array.isArray(group?.result)) {
            return [{
                symbol: group.symbol || `SYMBOL_${index + 1}`,
                result: group.result,
            }];
        }
        return [];
    });
};

export const useVpprData = (vppr) => {
    const VPPR_HISTORY_WINDOW = 144;
    const { vpprDataRef } = useContext(ContextGraphics)
    const [vpprSignals, setVpprSignals] = useState(vpprDataRef.current)

    const vpprHistoryRef = useRef({});
    const symbolsStateRef = useRef({});
    const lastTimestampRef = useRef({});

    const vpprGroups = useMemo(() => normalizeVpprData(vppr), [vppr]);

    useEffect(() => {
        const activeGroups = vpprGroups.filter(({ result }) => result?.length > 0);
        const activeSymbols = new Set(activeGroups.map(({ symbol }) => symbol));

        [vpprHistoryRef.current, symbolsStateRef.current, lastTimestampRef.current]
            .forEach((stateBySymbol) => {
                Object.keys(stateBySymbol).forEach((symbol) => {
                    if (!activeSymbols.has(symbol)) delete stateBySymbol[symbol];
                });
            });

        if (activeGroups.length === 0) {
            vpprHistoryRef.current = {};
            symbolsStateRef.current = {};
            lastTimestampRef.current = {};
            vpprDataRef.current = [];
            setVpprSignals(vpprDataRef.current);
            return;
        }

        const nextVpprHistory = { ...vpprHistoryRef.current };

        // ================================================================
        // ANÁLISE DE Volume VPPR
        // ================================================================
        const analyzeVolumeTrend = (history, windowSize = VPPR_HISTORY_WINDOW) => {
            // Usa vpprEma diretamente (valor pré-calculado) em vez de recalcular a EMA
            if (!history || history.length < windowSize) {
                return {
                    signal: 'Insufficient Data',
                    direction: 'neutral',
                    strength: 0,
                    emaChange: 0,
                    slopePercent: 0
                };
            }

            const recent = history.slice(-windowSize);
            const values = recent.map(x => Number(x.vpprEma ?? x.vppr ?? 0));
            const valuesMacdVppr = recent.map(x => Number(x.vpprMacd ?? 0));

            if (values.length < 2 || valuesMacdVppr.length < 2) {
                return {
                    signal: 'Insufficient Data',
                    direction: 'neutral',
                    strength: 0,
                    emaChange: 0,
                    slopePercent: 0
                };
            }

            const firstVal = values[0];
            const lastVal = values[values.length - 1];

            // Proteção contra divisão por zero
            const emaChange = firstVal === 0 ? 0 : ((lastVal - firstVal) / Math.abs(firstVal)) * 100;

            // Calcula slope (regressão linear simples) sobre a série de vpprEma
            const n = values.length;
            const xValues = Array.from({ length: n }, (_, i) => i);
            const sumX = xValues.reduce((a, b) => a + b, 0);
            const sumY = values.reduce((a, b) => a + b, 0);
            const sumXY = xValues.reduce((a, b, i) => a + b * values[i], 0);
            const sumX2 = xValues.reduce((a, b) => a + b * b, 0);
            const denom = (n * sumX2 - sumX * sumX) || 1;
            const slope = (n * sumXY - sumX * sumY) / denom;
            const slopePercent = firstVal === 0 ? 0 : (slope / Math.abs(firstVal)) * 100;

            // Consistência usando últimos 3 valores de vpprEma
            const lastThree = values.slice(-3);
            const isConsistentlyIncreasing = lastThree.length < 2 ? false : lastThree.every((val, idx, arr) => idx === 0 || val > arr[idx - 1]);
            const isConsistentlyDecreasing = lastThree.length < 2 ? false : lastThree.every((val, idx, arr) => idx === 0 || val < arr[idx - 1]);

            //============================================//============================================//

            // Decisão de sinal 
            const MIN_CHANGE = 0.03; // 0.3% mínima
            const MIN_SLOPE = 0.0009; // 0.005% mínima / 0.0008

            let signal = 'Volume Stable';
            let direction = 'neutral';
            let strength = 0;

            if (Math.abs(emaChange) >= MIN_CHANGE && Math.abs(slopePercent) >= MIN_SLOPE) {
                if (emaChange > 0 && slopePercent > 0 && isConsistentlyIncreasing) {
                    signal = 'Volume BUY Increasing';
                    direction = 'up';
                    strength = Math.min(Math.abs(emaChange) / 5, 100);
                } else if (emaChange < 0 && slopePercent < 0 && isConsistentlyDecreasing) {
                    signal = 'Volume SELL Increasing';
                    direction = 'down';
                    strength = Math.min(Math.abs(emaChange) / 5, 100);
                } else if (emaChange > 0) {
                    signal = 'Volume BUY Weakly Increasing';
                    direction = 'up_weak';
                    strength = Math.min(Math.abs(emaChange) / 10, 50);
                } else if (emaChange < 0) {
                    signal = 'Volume SELL Weakly Increasing';
                    direction = 'down_weak';
                    strength = Math.min(Math.abs(emaChange) / 10, 50);
                }
            }

            return {
                signal,
                direction,
                strength,
                emaChange,
                slopePercent,
                lastEma: lastVal,
                firstEma: firstVal,
                isConsistent: isConsistentlyIncreasing || isConsistentlyDecreasing
            };
        };

        // ================================================================
        // ANÁLISE DE DIVERGÊNCIA VPPR 12H
        // Compara o VPPR atual com o VPPR de 12h atrás para saber o contexto
        // de médio prazo (evita confundir pico pontual com tendência real).
        // ================================================================
        const analyzeVpprDivergence12h = (history, currentTime, windowHours = 12) => {
            const empty = {
                vpprDivergence12h: 'neutral',
                vpprPast12h: null,
                vpprNow: null,
                vpprDelta12h: 0,
                vpprChangePercent12h: 0,
                pastItemTime: null,
                usedFallback: false,
            };

            if (!Array.isArray(history) || history.length < 2) return empty;

            const currentMs = new Date(currentTime).getTime();
            if (!Number.isFinite(currentMs)) return empty;

            const windowMs = windowHours * 60 * 60 * 1000; // 12h em ms
            const targetMs = currentMs - windowMs;

            // Ordenação defensiva (não assume que o histórico veio ordenado)
            const sorted = [...history].sort(
                (a, b) => new Date(a.time).getTime() - new Date(b.time).getTime()
            );

            // Procura o item mais recente cujo time <= 12h atrás
            let pastItem = null;
            for (let i = 0; i < sorted.length; i++) {
                const t = new Date(sorted[i].time).getTime();
                if (!Number.isFinite(t)) continue;
                if (t <= targetMs) {
                    pastItem = sorted[i];
                } else {
                    break; // ordenado → passou do alvo
                }
            }

            // Fallback: usa o mais antigo se cobrir >= 6h (metade da janela)
            let usedFallback = false;
            if (!pastItem) {
                const oldest = sorted[0];
                const oldestMs = new Date(oldest?.time).getTime();
                if (!Number.isFinite(oldestMs)) return empty;
                if (currentMs - oldestMs < windowMs / 2) return empty;
                pastItem = oldest;
                usedFallback = true;
            }

            const vpprPast12h = Number(pastItem?.vppr);
            const vpprNow = Number(sorted[sorted.length - 1]?.vppr);
            if (!Number.isFinite(vpprPast12h) || !Number.isFinite(vpprNow)) return empty;

            const vpprDelta12h = vpprNow - vpprPast12h;
            const vpprChangePercent12h =
                vpprPast12h === 0 ? 0 : (vpprDelta12h / Math.abs(vpprPast12h)) * 100;

            const vpprDivergence12h =
                vpprDelta12h > 0 ? 'up12h' : vpprDelta12h < 0 ? 'down12h' : 'neutral';

            return {
                vpprDivergence12h,
                vpprPast12h,
                vpprNow,
                vpprDelta12h,
                vpprChangePercent12h,
                pastItemTime: pastItem?.time, // debug: confirma que pegou 12h atrás
                usedFallback,                  // debug: true se não achou 12h exato
            };
        };

        activeGroups.forEach(({ symbol, result }) => {
            const lastTime = lastTimestampRef.current[symbol] || 0;
            const newItems = result.filter(item => new Date(item.time).getTime() > lastTime);

            if (newItems.length === 0) return;

            const latestTime = Math.max(...newItems.map(item => new Date(item.time).getTime()));
            lastTimestampRef.current[symbol] = latestTime;

            if (!symbolsStateRef.current[symbol]) {
                symbolsStateRef.current[symbol] = {
                    lastSignalState: null,
                    lastVppr: null,
                    currentTrend: null,
                    currentMajorityTrend: null,
                    previousVppr: 0,
                    majortrendUp: false,
                    majortrendDown: false,
                    trendVpprUp: false,
                    trendVpprDown: false,
                    vpprHistory: [],
                    lastCrossTime: null,
                    majorTrendInitialized: false,
                };
            }
            const state = symbolsStateRef.current[symbol];

            newItems.forEach((item) => {
                if (!item?.time || typeof item.vppr === 'undefined' || typeof item.vppr_ema === 'undefined') return;

                const vppr = Number(item.vppr);
                const vpprEma = Number(item.vppr_ema);

                if (!Number.isFinite(vppr) || !Number.isFinite(vpprEma)) return;

                // Atualiza histórico
                state.vpprHistory.push({ vppr, time: item.time, vpprEma });
                if (state.vpprHistory.length > VPPR_HISTORY_WINDOW) state.vpprHistory.shift();

                // ====================== BANDAS DE TENDÊNCIA ======================
                const percentage = Math.abs(vpprEma) * 0.001; // Bandas acima ou abaixo do ema vppr
                const bandTop = vpprEma + percentage;
                const bandBottom = vpprEma - percentage;

                let currentTrend = null;
                let currentMajorityTrend = null;
                let trendChanged = false;
                let majorityTrendChanged = false;

                // ================================================================
                // LÓGICA DA STATE MACHINE PARA TREND (BANDAS)
                // ================================================================

                if (state.currentTrend === null) {
                    if (vppr > bandTop) {
                        currentTrend = 'TREND_BUY';
                        state.trendVpprUp = true;
                        state.trendVpprDown = false;
                        trendChanged = true;
                    } else if (vppr < bandBottom) {
                        currentTrend = 'TREND_SELL';
                        state.trendVpprDown = true;
                        state.trendVpprUp = false;
                        trendChanged = true;
                    } else {
                        currentTrend = null;
                    }
                } else if (state.currentTrend === 'TREND_BUY') {
                    if (vppr < bandBottom) {
                        currentTrend = 'TREND_SELL';
                        state.trendVpprUp = false;
                        state.trendVpprDown = true;
                        trendChanged = true;
                    } else {
                        currentTrend = 'TREND_BUY';
                    }
                } else if (state.currentTrend === 'TREND_SELL') {
                    if (vppr > bandTop) {
                        currentTrend = 'TREND_BUY';
                        state.trendVpprDown = false;
                        state.trendVpprUp = true;
                        trendChanged = true;
                    } else {
                        currentTrend = 'TREND_SELL';
                    }
                }

                // ================================================================
                // LÓGICA DA TENDÊNCIA MAJORITÁRIA
                // ================================================================

                // 1: Inicialização do Major Trend
                if (!state.majorTrendInitialized && vppr !== 0) {
                    currentMajorityTrend = vppr > 0 ? 'MAJOR_BUY' : 'MAJOR_SELL';
                    state.majortrendUp = vppr > 0;
                    state.majortrendDown = vppr < 0;
                    state.majorTrendInitialized = true;
                    majorityTrendChanged = true;
                }
                // 2: Verifica cruzamento do zero (só se já foi inicializado)
                else if (state.majorTrendInitialized) {
                    const wasPositive = state.previousVppr > 0;
                    const isPositive = vppr > 0;
                    const wasNegative = state.previousVppr < 0;
                    const isNegative = vppr < 0;

                    // Detecta cruzamento do zero (positivo → negativo OU negativo → positivo)
                    const crossedFromPositiveToNegative = wasPositive && isNegative;
                    const crossedFromNegativeToPositive = wasNegative && isPositive;
                    const crossedZero = crossedFromPositiveToNegative || crossedFromNegativeToPositive;

                    if (crossedZero) {
                        if (vppr > 0) {
                            currentMajorityTrend = 'MAJOR_BUY';
                            state.majortrendUp = true;
                            state.majortrendDown = false;
                            majorityTrendChanged = true;
                        } else if (vppr < 0) {
                            currentMajorityTrend = 'MAJOR_SELL';
                            state.majortrendUp = false;
                            state.majortrendDown = true;
                            majorityTrendChanged = true;
                        }
                    } else {
                        // 3: Mantém a tendência majoritária atual
                        currentMajorityTrend = state.currentMajorityTrend;
                    }
                }

                // 4: Se ainda não foi inicializado e vppr = 0, mantém null
                if (!state.majorTrendInitialized && vppr === 0) {
                    currentMajorityTrend = null;
                }

                // Atualiza o estado
                state.currentTrend = currentTrend;
                state.currentMajorityTrend = currentMajorityTrend;
                state.previousVppr = vppr;

                // ================================================================
                // ANÁLISE DE TENDÊNCIA DO VOLUME - VERSÃO OTIMIZADA
                // ================================================================
                let volumeEmaSignal = null;
                const volumeTrend = analyzeVolumeTrend(state.vpprHistory);
                // Atualiza o estado
                volumeEmaSignal = volumeTrend.signal;

                const vpprDivergence = analyzeVpprDivergence12h(state.vpprHistory, item.time, 12);
                // ================================================================
                // Detecta divergência entre o sinal atual (volume/trend) e o contexto de 12h
                // Ex.: EMA diz BUY, mas VPPR 12h está caindo -> possível falso rompimento
                // ================================================================
                const signalDirection = volumeTrend?.direction; // 'up' | 'down' | 'up_weak' | 'down_weak' | 'neutral'
                let divergenceWithSignal = null;
                if (
                    (signalDirection === 'up' || signalDirection === 'up_weak') &&
                    vpprDivergence.vpprDivergence12h === 'down12h'
                ) {
                    divergenceWithSignal = 'bullishSignal_bearishContext';
                } else if (
                    (signalDirection === 'down' || signalDirection === 'down_weak') &&
                    vpprDivergence.vpprDivergence12h === 'up12h'
                ) {
                    divergenceWithSignal = 'bearishSignal_bullishContext';
                } else if (
                    (signalDirection === 'up' || signalDirection === 'up_weak') &&
                    vpprDivergence.vpprDivergence12h === 'up12h'
                ) {
                    divergenceWithSignal = 'aligned_bullish';
                } else if (
                    (signalDirection === 'down' || signalDirection === 'down_weak') &&
                    vpprDivergence.vpprDivergence12h === 'down12h'
                ) {
                    divergenceWithSignal = 'aligned_bearish';
                }

                state.vpprDivergence = {
                    ...vpprDivergence,
                    divergenceWithSignal,
                };

                // ================================================================
                // GERAÇÃO DE SINAIS
                // ================================================================
                const signalsToAdd = [];

                // 5: Determina o valor do major corretamente
                const getMajorValue = () => {
                    if (state.currentMajorityTrend === 'MAJOR_BUY') return 'MajorBuy';
                    if (state.currentMajorityTrend === 'MAJOR_SELL') return 'MajorSell';
                    return 'Neutral';
                };

                // Sinal de Tendência (bandas)
                if (currentTrend && trendChanged) {
                    const signalType = currentTrend === 'TREND_BUY' ? 'Trend Buy' : 'Trend Sell';
                    const side = currentTrend === 'TREND_BUY' ? 'buy' : 'sell';
                    const majorValue = getMajorValue();

                    const signalId = `${symbol}|${signalType}|${item.time}`;
                    const alreadyExists = nextVpprHistory[symbol]?.some(s => s.id === signalId);

                    if (!alreadyExists) {
                        signalsToAdd.push({
                            major: majorValue,
                            type: signalType,
                            side: side,
                            vpprTrend: currentTrend === 'TREND_BUY' ? 'buy' : 'sell',
                            value: vppr,
                            bandTop: bandTop,
                            bandBottom: bandBottom
                        });
                    }
                }

                // 6: Sinal de Major Trend (quando muda)
                if (currentMajorityTrend && majorityTrendChanged) {
                    const signalType = currentMajorityTrend === 'MAJOR_BUY' ? 'Major Buy' : 'Major Sell';
                    const side = currentMajorityTrend === 'MAJOR_BUY' ? 'buy' : 'sell';
                    const majorValue = getMajorValue();

                    const signalId = `${symbol}|${signalType}|${item.time}`;
                    const alreadyExists = nextVpprHistory[symbol]?.some(s => s.id === signalId);

                    if (!alreadyExists) {
                        signalsToAdd.push({
                            major: majorValue,
                            type: signalType,
                            side: side,
                            vpprTrend: currentTrend === 'TREND_BUY' ? 'buy' : 'sell',
                            value: vppr,
                            isMajorSignal: true,
                        });

                    }
                }
                // Sinal de Volume EMA
                if (volumeEmaSignal && volumeEmaSignal !== state.lastSignalState) {
                    const majorValue = getMajorValue();
                    signalsToAdd.push({
                        major: majorValue,
                        type: volumeEmaSignal,
                        volumeEmaSignal: volumeEmaSignal,
                        side: volumeEmaSignal.includes('Increasing') ? 'PURCHASE_VOLUME' : 'SALES_VOLUME',
                        vpprTrend: currentTrend === 'TREND_BUY' ? 'buy' : 'sell',
                        value: vppr,
                    });
                };


                // Adiciona os sinais ao histórico
                signalsToAdd.forEach(({ major, type, side, vpprTrend, bandTop, bandBottom, isMajorSignal, volumeEmaSignal }) => {
                    const signalId = `${symbol}|${type}|${item.time}`;
                    if (!nextVpprHistory[symbol]) nextVpprHistory[symbol] = [];

                    if (!nextVpprHistory[symbol].some(s => s.id === signalId)) {
                        const signalData = {
                            id: signalId,
                            signals: [
                                { name: "major", value: major || 'Neutral' },
                                { name: "type", value: type },
                                { name: "vpprTrend", value: vpprTrend },
                                { name: "side", value: side },
                                { name: "time", value: item.time },
                                { name: "vppr", value: vppr },
                                { name: "vppr_ema", value: vpprEma },
                                { name: "volumeEmaSignal", value: volumeEmaSignal },

                                { name: "vpprDivergence12h", value: vpprDivergence.vpprDivergence12h },
                                { name: "vpprPast12h", value: vpprDivergence.vpprPast12h },
                                { name: "vpprChangePercent12h", value: vpprDivergence.vpprChangePercent12h },
                                { name: "vpprDelta12h", value: (vpprDivergence.vpprDelta12h).toFixed(2) },
                                { name: "divergenceWithSignal", value: divergenceWithSignal },
                            ]
                        };

                        if (isMajorSignal) {
                            signalData.signals.push({ name: "is_major", value: true });
                        }

                        if (bandTop !== undefined) {
                            signalData.signals.push(
                                { name: "band_top", value: bandTop },
                                { name: "band_bottom", value: bandBottom }
                            );
                        }

                        nextVpprHistory[symbol].push(signalData);

                        if (nextVpprHistory[symbol].length > 5) {
                            nextVpprHistory[symbol] = nextVpprHistory[symbol].slice(-5);
                        }
                    }

                    state.lastSignalState = type;
                });

                // tendência ou volume é criado. Mantém o último snapshot atual.
                const lastSignal = nextVpprHistory[symbol]?.at(-1);
                if (lastSignal?.signals) {
                    const currentValues = {
                        time: item.time,
                        vppr,
                        vppr_ema: vpprEma,
                        volumeEmaSignal,
                        vpprDivergence12h: vpprDivergence.vpprDivergence12h,
                        vpprPast12h: vpprDivergence.vpprPast12h,
                        vpprChangePercent12h: vpprDivergence.vpprChangePercent12h,
                        vpprDelta12h: (vpprDivergence.vpprDelta12h).toFixed(2),
                        divergenceWithSignal,
                    };

                    const signalNames = new Set(lastSignal.signals.map(signal => signal.name));
                    const updatedSignals = lastSignal.signals.map(signal => (
                        Object.prototype.hasOwnProperty.call(currentValues, signal.name)
                            ? { ...signal, value: currentValues[signal.name] }
                            : signal
                    ));

                    Object.entries(currentValues).forEach(([name, value]) => {
                        if (!signalNames.has(name)) {
                            updatedSignals.push({ name, value });
                        }
                    });

                    lastSignal.signals = updatedSignals;
                }

                state.lastVppr = vppr;
            });
        });

        vpprHistoryRef.current = nextVpprHistory;

        const signalsArray = Object.entries(nextVpprHistory).map(([symbol, signals]) => ({
            symbol,
            signals: signals.map(item => item.signals)
        }));

        vpprDataRef.current = signalsArray;
        setVpprSignals(signalsArray);
    }, [vpprGroups]);

    console.log('vpprSignals:', vpprSignals)

    return { vpprDataRef, vpprSignals };
};

