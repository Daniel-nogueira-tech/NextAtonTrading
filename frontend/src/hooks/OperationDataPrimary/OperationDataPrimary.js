// operatingData.js
import { useEffect, useMemo, useRef, useContext, useState } from 'react'
import { ContextGraphics } from '../../ContextGraphics/ContextGraphics'

// ======================|FUNÇÃO PARA NORMALIZAR OS DADOS DE TENDÊNCIA|====================== //
const normalizeTrendGroups = (trend) => {
  if (!trend) return []

  const collection = trend?.data ?? trend
  const groups = Array.isArray(collection) ? collection : [collection]

  return groups.flatMap((group, index) => {
    if (Array.isArray(group)) {
      return [{
        symbol: `SYMBOL_${index + 1}`,
        movements: group,
      }]
    }

    if (Array.isArray(group?.movements)) {
      return [{
        symbol: group.symbol || `SYMBOL_${index + 1}`,
        movements: group.movements,
      }]
    }

    return []
  })
}

// limita o tamanho dos arrays de estado para evitar crescimento indefinido
const MAX_HISTORY = 10
const pushBounded = (arr, item) => {
  arr.push(item)
  if (arr.length > MAX_HISTORY) arr.splice(0, arr.length - MAX_HISTORY)
}

// ======================|ALGORITIMO DE OPERAÇÕES|====================== //
export const useOperatingDataPrimary = (trend) => {
  const { retestPointsStatePrimaryRef } = useContext(ContextGraphics)
  const [retestPoints, setRetestPointsState] = useState(retestPointsStatePrimaryRef.current)


  // Função auxiliar para converter timestamp em número para comparação
  const parseTimestamp = (time) => {
    if (typeof time === 'number') return time;
    if (!time) return 0;
    // Se for ISO 8601 ou formato de data válido
    const parsed = new Date(time).getTime();
    return isNaN(parsed) ? 0 : parsed;
  };


  // capitura mudança de tendencia para primeiro pivot
  const useRallyRef = useRef(false);

  const retestHistoryRef = useRef({});

  // estado isolado por símbolo
  const symbolStateRef = useRef({});

  // Normaliza os dados de tendência para garantir um formato consistente
  const trendGroups = useMemo(() => normalizeTrendGroups(trend), [trend]);


  useEffect(() => {
    const activeGroups = trendGroups.filter(({ movements }) => movements?.length > 0)
    const activeSymbols = new Set(activeGroups.map(({ symbol }) => symbol))

    Object.keys(retestHistoryRef.current).forEach((symbol) => {
      if (!activeSymbols.has(symbol)) delete retestHistoryRef.current[symbol]
    })
    Object.keys(symbolStateRef.current).forEach((symbol) => {
      if (!activeSymbols.has(symbol)) delete symbolStateRef.current[symbol]
    })

    if (activeGroups.length === 0) {
      retestHistoryRef.current = {}
      symbolStateRef.current = {}
      useRallyRef.current = false
      retestPointsStatePrimaryRef.current = []
      setRetestPointsState(retestPointsStatePrimaryRef.current)
      return
    }

    const nextRetestHistory = { ...retestHistoryRef.current };

    activeGroups.forEach(({ symbol, movements }) => {

      // ====================== |ESTADO ISOLADO POR SÍMBOLO| ====================== /
      if (!symbolStateRef.current[symbol]) {
        symbolStateRef.current[symbol] = {
          higherValue: null,
          lowerValue: null,

          currentTrend: "",

          penultimoValorFundo: {},
          penultimoValor: {}

        };
      }
      const state = symbolStateRef.current[symbol];

      // função para setar os pontos de reteste
      const setRetestPoints = (points) => {
        if (!Array.isArray(points) || points.length === 0) return;

        const operation = points.some(item => item?.name === "symbol")
          ? points
          : [{ name: "symbol", value: symbol }, ...points];

        // Função de normalização com arredondamento a 4 casas decimais
        const normalizeOperationValue = (value) => {
          const numberValue = Number(value);
          if (Number.isFinite(numberValue)) {
            // Arredondar para 4 casas decimais para evitar variações mínimas
            return Math.round(numberValue * 10000) / 10000;
          }
          return String(value || "").trim();
        };

        // Gerar um ID único com mais informações para evitar duplicatas
        const operationType = operation.find(item => item?.name === "type");
        const operationSide = operation.find(item => item?.name === "buy" || item?.name === "sell");
        const operationStop = operation.find(item => item?.name === "stop");
        const operationTime = operation.find(item => item?.name === "time");

        // ID inclui: símbolo + tipo + lado + preço de entrada + preço de stop + tempo
        // Evita operação duplicada
        const operationId = [
          symbol,
          operationType?.value,
          operationSide?.name,
          normalizeOperationValue(operationSide?.value),
          normalizeOperationValue(operationStop?.value),
          operationTime?.value, // Incluir tempo para garantir unicidade
        ].join("|");

        const symbolHistory = nextRetestHistory[symbol] || [];

        // Checa se já existe uma operação praticamente idêntica
        const alreadyExists = symbolHistory.some(item => {
          // Comparar IDs exatos para evitar duplicatas perfeitas
          if (item.id === operationId) return true;

          // Comparação secundária: mesmo tipo, lado, valores aproximados E tempo
          const existingOp = item.operation;
          const existingType = existingOp.find(i => i?.name === "type");
          const existingSide = existingOp.find(i => i?.name === "buy" || i?.name === "sell");
          const existingEntry = existingOp.find(i => i?.name === "buy" || i?.name === "sell");
          const existingStop = existingOp.find(i => i?.name === "stop");
          const existingTime = existingOp.find(i => i?.name === "time");

          const isSameType = existingType?.value === operationType?.value;
          const isSameSide = existingSide?.name === operationSide?.name;
          const isSameEntry = normalizeOperationValue(existingEntry?.value) === normalizeOperationValue(operationSide?.value);
          const isSameStop = normalizeOperationValue(existingStop?.value) === normalizeOperationValue(operationStop?.value);
          // ✅Validar que o tempo também é igual
          const isSameTime = parseTimestamp(existingTime?.value) === parseTimestamp(operationTime?.value);

          return isSameType && isSameSide && isSameEntry && isSameStop && isSameTime;
        });

        if (!alreadyExists) {
          nextRetestHistory[symbol] = [
            ...symbolHistory,
            {
              id: operationId,
              operation,
            },
          ];
        }
      };


      // variaveis e constantes de controle
      let naturalReaction = null;

      // ======================|IDENTIFICA O ÚLTIMO PIVÔ EM UMA TENDENCIA QUE DEU ORIGEM A UMA REAÇÃO NATURAL|====================== // 
      const identifyTopAndBottom = (movements) => {
        let lastPeak = null;

        let foundNaturalReaction = false;
        let foundReactSecondary = false;
        let foundRallyNatural = false
        let foundRallySecundary = false


      // higherValue: null,
        // lowerValue: null,

        // ** PIVOT EM RETESTE EM UMA TENDÊNCIA
       /* for (let i = movements.length - 1; i >= 0; i--) {
          const movement = movements[i];
          const type = movement.tipo;

          // Quando já encontrou uma reação natural, procura o último fundo de baixa
          if (!foundNaturalReaction && type.includes('Reação natural')) {
            lastPeak = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            };
            break;
          }
          if (!foundReactSecondary && type.includes('Reação secundária')) {
            lastPeak = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            };
            break;
          }
          if (!foundRallyNatural && type.includes('Rally natural')) {
            lastPeak = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            };
            break;
          }
          if (!foundRallySecundary && type.includes('Rally secundário')) {
            lastPeak = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            };
            break;
          }


        };*/


        return { lastPeak };
      };


      // Passas os objetos encontrados
      const { lastPeak } = identifyTopAndBottom(movements);



      // ======================|VERIFICA SE O VALOR EXISTE E PASSA PARA VARIÁVEL|====================== //
      let ultimoTopo = lastPeak || null;


      // ======================|VERIFICA SE É UM NOVO TOPO (DIFERENTE DO ANTERIOR)|====================== //
      // **Último topo em uma Alta
      if (ultimoTopo) {
        const isNovoTopo = !state.ultimoTopoAnterior ||
          ultimoTopo.closePrice !== state.ultimoTopoAnterior.closePrice &&
          ultimoTopo.index !== state.ultimoTopoAnterior.index

        if (isNovoTopo) {
          pushBounded(state.penultimoValor, ultimoTopo)
          state.ultimoTopoAnterior = ultimoTopo
        }
      }



      // =====================|PEGA OS PONTOS DE PIVÔ|====================== //
      // **Reteste último Pivo em uma tendência 
      let ct = state.currentTrend == 'Tendência Alta';
      let pivo = ct ?
        state.penultimoValor[state.penultimoValor.length - 2] :
        state.penultimoValorFundo[state.penultimoValorFundo.length - 2];

      // **Reteste de pivo para saída
      let TrendPivot = ct ?
        state.penultimoValor[state.penultimoValor.length - 1] :
        state.penultimoValorFundo[state.penultimoValorFundo.length - 1];


      // Histórico de tendência e flag de rally agora são POR SÍMBOLO
      if (state.currentTrend) {
        pushBounded(state.trendHistory, state.currentTrend)
        if (state.trendHistory.length > 2) {
          state.trendHistory.shift()
        }
        const changed = state.trendHistory.length === 2 &&
          state.trendHistory[0] !== state.trendHistory[1]
        if (changed) {
          state.useRally = true
        }
      }

      // **Função auxiliar para gerar id para unica execução 
      function buildEventId(pivo, reaction, price = null) {
        if (!pivo || !reaction) return null;

        let id = `${symbol}-${pivo.closeTime}-${reaction.closeTime}`;

        // Adiciona informações de preço se disponível
        if (price) {
          id += `-price-${price.toFixed(2)}`;
        }
        return id;
      }

      // ======================|RETESTE DE TENDÊNCIA|====================== //
      if ((pivo || TrendPivot)) {
        const limite = pivo?.limite;
        const tolerance = limite / 2.5;
        const high = pivo?.closePrice + tolerance;
        const low = pivo?.closePrice - tolerance;

        const buyPoint = pivo?.closePrice + limite / 2;
        const sellPoint = pivo?.closePrice - limite / 2;

        const eventId = buildEventId(pivo, naturalReaction);
        if (eventId && state.lastTrendRetestId !== eventId) {
          state.lastTrendRetestId = eventId;
          // 🟢 RETESTE DE COMPRA
          if (
            state.currentTrend === "Tendência Alta" &&
            naturalReaction.closePrice >= low &&
            naturalReaction.closePrice <= high
          ) {
            setRetestPoints([
              { name: "pivot", value: pivo.closePrice },
              { name: "time", value: naturalReaction.closeTime },
              { name: "buy", value: buyPoint },
              { name: "stop", value: sellPoint },
              { name: "type", value: "PIVOT_BUY_TREND" },
              { name: "limite", value: limite },
              { name: "BandLow", value: low },
              { name: "BandHigh", value: high },
              { name: "pivotExit", value: TrendPivot?.closePrice },
            ]);
            state.executeTrendRally = true;
            state.executeEntrieRallySec = false;
            state.executeBreakout = false;
            state.executeBreakoutToRally = false;
            state.executeEntryPartial = true;
          };

          // 🔴 RETESTE DE VENDA
          if (
            state.currentTrend === "Tendência Baixa" &&
            naturalReaction.closePrice >= low &&
            naturalReaction.closePrice <= high
          ) {
            setRetestPoints([
              { name: "pivot", value: pivo.closePrice },
              { name: "time", value: naturalReaction.closeTime },
              { name: "sell", value: sellPoint },
              { name: "stop", value: buyPoint },
              { name: "type", value: "PIVOT_SELL_TREND" },
              { name: "limite", value: limite },
              { name: "BandLow", value: low },
              { name: "BandHigh", value: high },
              { name: "pivotExit", value: TrendPivot?.closePrice },
            ]);
            state.executeTrendRally = true;
            state.executeEntrieRallySec = false;
            state.executeBreakout = false;
            state.executeBreakoutToRally = false;
            state.executeEntryPartial = true;
          };
        };
      };

    });

    retestHistoryRef.current = nextRetestHistory;

    const sortOperationsByTime = (operations) => {
      return [...operations].sort((a, b) => {
        const ta = a.operation.find(i => i?.name === "time")?.value;
        const tb = b.operation.find(i => i?.name === "time")?.value;
        return parseTimestamp(ta) - parseTimestamp(tb);
      });
    };

    const toOperationsArray = (history) =>
      Object.entries(history)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([sym, list]) => ({
          symbol: sym,
          operations: sortOperationsByTime(list).map(i => i.operation),
        }));

    // Fluxo de retestes
    retestPointsStatePrimaryRef.current = toOperationsArray(nextRetestHistory);

    setRetestPointsState(retestPointsStatePrimaryRef.current)

  }, [trendGroups]);

  return { retestPointsStatePrimaryRef, retestPoints };
}




















