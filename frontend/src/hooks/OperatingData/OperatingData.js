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
export const useOperatingData = (trend) => {
  const { retestPointsStateRef, pontsPartialRef } = useContext(ContextGraphics)
  const [retestPoints, setRetestPointsState] = useState(retestPointsStateRef.current)
  const [partialPoints, setPartialPointsState] = useState(pontsPartialRef.current)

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
  const partialHistoryRef = useRef({});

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
    Object.keys(partialHistoryRef.current).forEach((symbol) => {
      if (!activeSymbols.has(symbol)) delete partialHistoryRef.current[symbol]
    })
    Object.keys(symbolStateRef.current).forEach((symbol) => {
      if (!activeSymbols.has(symbol)) delete symbolStateRef.current[symbol]
    })

    if (activeGroups.length === 0) {
      retestHistoryRef.current = {}
      partialHistoryRef.current = {}
      symbolStateRef.current = {}
      useRallyRef.current = false
      retestPointsStateRef.current = []
      pontsPartialRef.current = []
      setRetestPointsState(retestPointsStateRef.current)
      setPartialPointsState(pontsPartialRef.current)
      return
    }

    const nextRetestHistory = { ...retestHistoryRef.current };
    const nextPartialHistory = { ...partialHistoryRef.current };

    activeGroups.forEach(({ symbol, movements }) => {

      // ====================== |ESTADO ISOLADO POR SÍMBOLO| ====================== /
      if (!symbolStateRef.current[symbol]) {
        symbolStateRef.current[symbol] = {
          ultimoTopoAnterior: null,
          ultimoFundoAnterior: null,
          ultimoPivoAnterior: null,
          ultimoPivoAnteriorRally: null,
          ultimoPivoAnteriorRallySec: null,
          ultimoPivoSecFound: null,
          trendFound: null,
          rallyFound: null,
          rallySecFound: null,
          rallySec2Found: null,
          enteringTheTrendUpdate: null,
          rallySecExitUpdate: null,
          pivoRallysec: null,

          lastTrendRetestId: null,
          lastTrendExitId: null,
          lastRallyRetestId: null,
          lastRallySecRetestId: null,
          lastRallySecRetest2Id: null,
          lastSecondaryExitId: null,
          lastRallyExitId: null,
          lastRallyReverseRetestId: null,
          lastBreakoutId: null,
          lastBreakoutReturnId: null,
          lastRallyReactSecRetestId: null,
          lastpreviousPivotRallyReactSecRetestId: null,
          lastRallyId: null,
          lastTrendEntryId: null,
          lastReacaoSecundariaId: null,


          penultimoValor: [],
          penultimoValorFundo: [],
          rallyPivot: [],
          rallyPivotSec: [],
          trendPivotToRetest: [],
          rallyPivotToReturn: [],
          rallySecPivotToReturn: [],
          rallyPivotToSec2: [],
          pivoReversion: [],
          penultimopivoRallySec: [],

          currentTrend: "",

          executeTrendRally: false,
          executeEntrieRally: false,
          executeEntrieRallyReverse: false,
          executeEntrieRallySec: false,
          executeEntrieRallySec2: false,
          executeBreakout: false,
          executeBreakoutToRally: false,
          executeEntriePenultimatePivoRallySec: false,
          executeEntrieLastPivoRallySec: false,
          executeEntrieRallySecException: false,
          trendHistory: [],

          lastTrendEntry: null,
          ultimoRallyNatural: null,
          ultimaReacaoNatural: null,
          ultimoRallySecundario: null,
          ultimaReacaoSecundaria: null,
          rallyNaturalHistory: [],
          reacaoNaturalHistory: [],
          rallySecundarioHistory: [],
          reacaoSecundariaHistory: [],
          lastTrendEntryHistory: [],

          executeEntryPartial: false,
        };
      }
      const state = symbolStateRef.current[symbol];

      // Variável locais por símbolo
      let currentTrendLocal = state.currentTrend;

      const setCurrentTrendForSymbol = (value) => {
        currentTrendLocal = value;
        state.currentTrend = value;
      };

      // reseta as travas de execução a cada nova análise
      let canExecuteRally = false
      let canExecuteReaction = false
      let canExecuteReactionSec = false
      let canExecuteRallySec = false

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

      // Collector separado para entradas parciais
      const setPartialPoints = (points) => {
        if (!Array.isArray(points) || points.length === 0) return;

        const operation = points.some(item => item?.name === "symbol")
          ? points
          : [{ name: "symbol", value: symbol }, ...points];

        const normalizeOperationValue = (value) => {
          const n = Number(value);
          return Number.isFinite(n) ? Math.round(n * 10000) / 10000 : String(value || "").trim();
        };

        const typeItem = operation.find(i => i?.name === "type");
        const sideItem = operation.find(i => i?.name === "partialBuy" || i?.name === "partialSell");
        const timeItem = operation.find(i => i?.name === "time");

        const operationId = [
          symbol,
          typeItem?.value,
          sideItem?.name,
          normalizeOperationValue(sideItem?.value),
          timeItem?.value,
        ].join("|");

        const history = nextPartialHistory[symbol] || [];
        if (history.some(item => item.id === operationId)) return;

        nextPartialHistory[symbol] = [...history, { id: operationId, operation }].slice(-10);
      };

      // variaveis e constantes de controle
      let naturalReaction = null;
      let naturalReactionSec = null;
      let rallySecundaria = null;
      let naturalRally = null;

      // ======================|IDENTIFICA O ÚLTIMO PIVÔ EM UMA TENDENCIA QUE DEU ORIGEM A UMA REAÇÃO NATURAL|====================== // 
      const identifyHighTop = (movements) => {
        let ultimoTopoAlta = null;
        let ultimoFundoBaixa = null;
        let foundNaturalReaction = false;
        let foundReactSecondaryUp = false;
        let foundReactSecondaryDown = false;
        let pivoReversaoAlta = null;
        let pivoReversaoBaixa = null;


        // ** ENCONTRA MOVIMENTOS E RESETA FLAGS 
        for (let i = 0; i < movements.length; i++) {
          const movement = movements[i];
          const type = movement.tipo;

          // ===================FLAGS==================//
          // Busca tendência atual.
          if (type.includes('Tendência Alta (compra)')) {
            setCurrentTrendForSymbol("Tendência Alta");
            foundNaturalReaction = false;
            naturalReaction = null;
            naturalRally = null;
          };
          if (type.includes('Tendência Baixa (venda)')) {
            setCurrentTrendForSymbol("Tendência Baixa");
            foundNaturalReaction = false;
            naturalReaction = null;
            naturalRally = null;
          };
          // Busca reações e rally atual
          if (type.includes('Reação Natural')) {
            canExecuteReaction = true;
            canExecuteRally = false
            naturalReactionSec = null;
            naturalRally = null;
            state.executeBreakout = false;
            state.executeEntryPartial = false;

          };
          if (type.includes('Rally Natural')) {
            canExecuteRally = true;
            canExecuteReaction = false;
            foundNaturalReaction = false;
            naturalReaction = null;
          };
          if (type.includes('Rally secundário')) {
            canExecuteReactionSec = false;
            canExecuteRallySec = true;
            naturalReaction = null;
            foundNaturalReaction = false;
            naturalRally = null;
          };
          if (type.includes('Reação secundária')) {
            canExecuteRallySec = false
            canExecuteReactionSec = true
            foundNaturalReaction = false;
            naturalReaction = null;
            naturalRally = null;
            state.executeBreakout = false;
          };

          // Encontra a Reação secundária
          if (type.includes('Reação secundária')) {
            naturalReactionSec = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            }
            continue;
          };

          // Encontra a Rally Natural
          if (type.includes('Rally Natural')) {
            naturalRally = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            }
            continue;
          };
        };

        // ** PIVOT EM RETESTE EM UMA TENDÊNCIA
        for (let i = movements.length - 1; i >= 0; i--) {
          const movement = movements[i];
          const type = movement.tipo;

          // Verificar se é uma Reação Natural (pode ser "Reação Natural (Alta)" ou "Reação Natural (fundo)")
          if (type.includes('Reação Natural') && !foundNaturalReaction) {
            naturalReaction = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            }
            foundNaturalReaction = true;
            continue;
          };

          // Quando já encontrou uma reação natural, procura o último topo de alta
          if (foundNaturalReaction && type.includes('Tendência Alta')) {
            ultimoTopoAlta = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            };

            break;
          };
          // Quando já encontrou uma reação natural, procura o último fundo de baixa
          if (foundNaturalReaction && type.includes('Tendência Baixa')) {
            ultimoFundoBaixa = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            };
            break;
          }
        };

        //---------------------/encontra o pivo depois de uma reversão//---------------------//
        for (let i = movements.length - 1; i >= 0; i--) {
          const movement = movements[i];
          const type = movement.tipo;

          if (type.includes('Reação secundária') || type.includes('Tendência Alta') && !foundReactSecondaryUp) {
            foundReactSecondaryUp = true;
            continue;
          }
          if (type.includes('Reação secundária') || type.includes('Tendência Baixa') && !foundReactSecondaryDown) {
            foundReactSecondaryDown = true;
            continue;
          }

          // -------------------------/alta/-------------------------//
          if (foundReactSecondaryUp && type.includes('Rally Natural')) {
            pivoReversaoAlta = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            };
            break;
          };

          // -------------------------/Baixa/-------------------------//
          if (foundReactSecondaryDown && type.includes('Rally Natural')) {
            pivoReversaoBaixa = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            };
            break;
          };
        };
        return { ultimoTopoAlta, ultimoFundoBaixa, pivoReversaoAlta, pivoReversaoBaixa };
      };

      // ======================|ENCONTRA O PIVÔ DE RETESTE|====================== //
      const identifyRetestRally = (movements) => {
        let encontrouRallyNatural = false;
        let ultimoPivoRally = false;
        let ultimonaturalRally = null;
        let rallySecundarioOrigem = null;
        let encontrouRallySecundaria = false;
        let ultimoPivoRallySec = false;
        let encontrouRallyNaturalParaSec = false;
        let reacaoSecundaria = false;
        let pivotReactionSec = null;

        let pivotRallySec = null;
        let ultimaRallySecundaria = null;
        let pivotRetestRallyNatural = null;


        for (let i = movements.length - 1; i >= 0; i--) {
          const movement = movements[i];
          const type = movement.tipo;

          // Encontra o ultimo rally natural
          if (!encontrouRallyNatural && type.includes('Rally Natural')) {
            ultimonaturalRally = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            }
            encontrouRallyNatural = true;
            continue;
          };
          if (encontrouRallyNatural && type.includes('Reação Natural')) {
            ultimoPivoRally = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            };
            break;
          };
          // encontrar Rally secundário
          if (!encontrouRallySecundaria && type.includes('Rally secundário')) {
            rallySecundaria = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            };
            encontrouRallySecundaria = true;
            continue;
          };
          // depois que encontrar acha o ultimo Reação secundária (que vai ser o pivo)
          if (!encontrouRallyNaturalParaSec && type.includes('Reação secundária')) {
            pivotReactionSec = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            };
            encontrouRallyNaturalParaSec = true;
            continue;
          }
        };

        // Pega último pivo "Reação secundária" que deu origem a um Rally secundário
        for (let i = movements.length - 1; i >= 0; i--) {
          const movement = movements[i];
          const type = movement.tipo;

          // 1️⃣ Primeiro encontra a última Reação secundária
          if (!ultimaRallySecundaria && type.includes("Rally secundário")) {
            ultimaRallySecundaria = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            };
            continue;
          }
          // 2️⃣ Depois, a partir dela, encontra o Rally secundário anterior
          if (ultimaRallySecundaria && type.includes("Reação secundária")) {
            pivotRallySec = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            };
            setRetestPoints([]); // resetar pontos
            break;
          }
        };

        for (let i = movements.length - 1; i >= 0; i--) {
          const movement = movements[i];
          const type = movement.tipo;
          // Verificar se é uma Rally Natural (pode ser "Rally Natural(Alta)" ou "Rally Natural (fundo)")
          if (encontrouRallyNaturalParaSec && type.includes('Rally Natural')) {
            ultimoPivoRallySec = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            };
            setRetestPoints([])
            break;
          };
        };

        for (let i = movements.length - 1; i >= 0; i--) {
          const movement = movements[i];
          const type = movement.tipo;
          // 1️⃣ acha a reação secundária mais recente
          if (!reacaoSecundaria && type.includes('Reação secundária')) {
            reacaoSecundaria = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            };
            continue;
          }
          // 2️⃣ depois disso, acha o primeiro rally secundário anterior
          if (reacaoSecundaria && type.includes('Rally secundário')) {
            rallySecundarioOrigem = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            };
            break;
          }

          if (reacaoSecundaria && type.includes('Rally Natural')) {
            pivotRetestRallyNatural = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            };
            break;

          }
        };

        return { ultimonaturalRally, ultimoPivoRally, ultimoPivoRallySec, rallySecundarioOrigem, pivotRallySec, pivotRetestRallyNatural };
      };

      // ======================|ENCONTRA O ROMPIMENTO DE PIVÔ (BREAKOUT)|====================== //
      const identifyBreakoutTrend = (movements) => {
        let enteringTheTrend = [];
        let enteringTheRallyNatural = [];

        for (let i = 0; i < movements.length; i++) {
          const movement = movements[i];
          const type = movement.tipo;

          // Primeiro ponto da Tendência Alta
          if (type.includes('Tendência Alta (compra)')) {
            enteringTheTrend = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            };
            setRetestPoints([])
            continue;
          }
          // Primeiro ponto da Tendência Baixa
          if (type.includes('Tendência Baixa (venda)')) {
            enteringTheTrend = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            };
            setRetestPoints([])
            continue;
          }
          // Primeiro ponto do retorno de Rally Natural
          if (type.includes('Rally Natural (retorno)')) {
            enteringTheRallyNatural = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            }
            setRetestPoints([])
            continue;
          }
        }
        return { enteringTheTrend, enteringTheRallyNatural };
      };

      // ======================|IDENTIFICA REAÇÃO E RALLY (NATURAL E SECUNDÁRIO)|====================== //
      const identifyRallyAndReaction = (movements) => {
        // ---- Rally Natural ----
        let rallyNatural = null           // último Rally Natural encontrado (mais recente)
        let countRallyNatural = 0

        // ---- Rally Secundário ----
        let rallySecundario = null        // último Rally Secundário encontrado
        let countRallySecundario = 0

        // ---- Tendência ----
        let trendEntry = null
        let countTrendEntry = 0

        // ---- Flags de contexto ----
        let ultimoMovimentoRelevante = null   // "rally" | "rallySec"

        const norm = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

        // ---- Busca para frente: guarda sempre o mais recente ----
        for (let i = 0; i < movements.length; i++) {
          const movement = movements[i]
          if (!movement || typeof movement.tipo !== 'string') continue

          const type = norm(movement.tipo)

          if (type === 'tendencia' || type.startsWith('tendencia')) {
            trendEntry = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            }
            countTrendEntry++
            ultimoMovimentoRelevante = 'trendEntry'
            continue
          }

          // ---- Rally Natural ----
          if (type.includes('rally natural')) {
            rallyNatural = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            }
            countRallyNatural++
            ultimoMovimentoRelevante = 'rally'
            continue
          }

          // ---- Rally Secundário ----
          if (type.includes('rally secundario')) {
            rallySecundario = {
              closePrice: movement.closePrice,
              closeTime: movement.closeTime,
              tipo: movement.tipo,
              limite: movement.limite,
              index: i
            }
            countRallySecundario++
            ultimoMovimentoRelevante = 'rallySec'
            continue
          }
        }

        return {
          trendEntry,
          rallyNatural,            // último Rally Natural (ou null)
          rallySecundario,         // último Rally Secundário (ou null)
          countRallyNatural,
          countRallySecundario,
          ultimoMovimentoRelevante,    // "rally" | "rallySec" | null
        }
      }

      // Passas os objetos encontrados
      const { ultimoTopoAlta, ultimoFundoBaixa, pivoReversaoAlta, pivoReversaoBaixa } = identifyHighTop(movements);
      let { ultimoPivoRally, ultimoPivoRallySec, rallySecundarioOrigem, pivotRallySec, pivotRetestRallyNatural } = identifyRetestRally(movements);
      const { enteringTheTrend, enteringTheRallyNatural } = identifyBreakoutTrend(movements);

      // 🔧  identifica apenas reação e rally (natural e secundário)
      const {
        rallyNatural,
        rallySecundario,
        trendEntry
      } = identifyRallyAndReaction(movements)

      // ======================|VERIFICA SE O VALOR EXISTE E PASSA PARA VARIÁVEL|====================== //
      let ultimoTopo = ultimoTopoAlta || null;
      let ultimoFundo = ultimoFundoBaixa || null;
      let inversion = pivoReversaoAlta || pivoReversaoBaixa || null;
      let rallyPivo = ultimoPivoRally || null;
      let rallySec = ultimoPivoRallySec || null;
      let trend = enteringTheTrend || null;
      let rallyNaturalReturn = enteringTheRallyNatural || null;
      let rallySecExit = rallySecundarioOrigem || null;
      let pivotRallySec2 = pivotRallySec || null;
      let pivotRetestRallyNaturalToReactSec = pivotRetestRallyNatural || null;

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

      if (ultimoFundo) {
        const isNovoFundo = !state.ultimoFundoAnterior ||
          ultimoFundo.closePrice !== state.ultimoFundoAnterior.closePrice &&
          ultimoFundo.index !== state.ultimoFundoAnterior.index
        if (isNovoFundo) {
          pushBounded(state.penultimoValorFundo, ultimoFundo)
          state.ultimoFundoAnterior = ultimoFundo
        }
      }

      // **Último Pivo depois de uma invesão de tendência
      if (inversion) {
        const isNovoPivo = !state.ultimoPivoReversao ||
          inversion.closePrice !== state.ultimoPivoReversao.closePrice &&
          inversion.index !== state.ultimoPivoReversao.index
        if (isNovoPivo) {
          pushBounded(state.pivoReversion, inversion)
          state.ultimoPivoReversao = inversion
        }
      }

      // **Último pivo de uma rally
      if (rallyPivo) {
        const isNovoRally = !state.ultimoPivoAnteriorRally ||
          rallyPivo.closePrice !== state.ultimoPivoAnteriorRally.closePrice &&
          rallyPivo.index !== state.ultimoPivoAnteriorRally.index
        if (isNovoRally) {
          pushBounded(state.rallyPivot, rallyPivo)
          state.ultimoPivoAnteriorRally = rallyPivo
        }
      }

      // **Último pivo de uma rally sec
      if (rallySec) {
        const isNovoRallySec = !state.ultimoPivoAnteriorRallySec ||
          rallySec.closePrice !== state.ultimoPivoAnteriorRallySec.closePrice &&
          rallySec.index !== state.ultimoPivoAnteriorRallySec.index
        if (isNovoRallySec) {
          pushBounded(state.rallyPivotSec, rallySec)
          state.ultimoPivoAnteriorRallySec = rallySec
        }
      }

      // **Último pivo de (Breakout)
      if (trend) {
        const isNewTrend = !state.trendFound ||
          trend.closePrice !== state.trendFound.closePrice &&
          trend.index !== state.trendFound.index
        if (isNewTrend) {
          pushBounded(state.trendPivotToRetest, trend)
          state.trendFound = trend
        }
      }

      // **Primeiro ponto de retorno de um rally natural em um (Breakout)
      if (rallyNaturalReturn) {
        const isNewrallyNaturalReturn = !state.rallyFound ||
          rallyNaturalReturn.closePrice !== state.rallyFound.closePrice &&
          rallyNaturalReturn.index !== state.rallyFound.index
        if (isNewrallyNaturalReturn) {
          pushBounded(state.rallyPivotToReturn, rallyNaturalReturn)
          state.rallyFound = rallyNaturalReturn
        }
      }

      // **Último pivo em um rally sec dentro de uma consolidação
      if (pivotRallySec2) {
        const isNewrallySec = !state.rallySec2Found ||
          pivotRallySec2.closePrice !== state.rallySec2Found.closePrice &&
          pivotRallySec2.index !== state.rallySec2Found.index
        if (isNewrallySec) {
          pushBounded(state.rallyPivotToSec2, pivotRallySec2)
          state.rallySec2Found = pivotRallySec2
        }
      }

      // **Último pivo rally secundário
      if (pivotRetestRallyNaturalToReactSec) {
        const isNewPivoRallySec = !state.ultimoPivoSecFound ||
          pivotRetestRallyNaturalToReactSec.closePrice !== state.ultimoPivoSecFound.closePrice &&
          pivotRetestRallyNaturalToReactSec.index !== state.ultimoPivoSecFound.index
        if (isNewPivoRallySec) {
          pushBounded(state.penultimopivoRallySec, pivotRetestRallyNaturalToReactSec)
          state.ultimoPivoSecFound = pivotRetestRallyNaturalToReactSec
        }
      }

      // **Último Rally Natural
      if (rallyNatural) {
        const isNovoRally = !state.ultimoRallyNatural ||
          rallyNatural.closePrice !== state.ultimoRallyNatural.closePrice &&
          rallyNatural.index !== state.ultimoRallyNatural.index
        if (isNovoRally) {
          pushBounded(state.rallyNaturalHistory, rallyNatural)
          state.ultimoRallyNatural = rallyNatural
        }

        // **Último Rally Secundário
        if (rallySecundario) {
          const isNovoRallySec = !state.ultimoRallySecundario ||
            rallySecundario.closePrice !== state.ultimoRallySecundario.closePrice &&
            rallySecundario.index !== state.ultimoRallySecundario.index
          if (isNovoRallySec) {
            pushBounded(state.rallySecundarioHistory, rallySecundario)
            state.ultimoRallySecundario = rallySecundario
          }
        }
      }

      if (trendEntry) {
        const isNovotrendEntry = !state.lastTrendEntry ||
          trendEntry.closePrice !== state.lastTrendEntry.closePrice &&
          trendEntry.index !== state.lastTrendEntry.index
        if (isNovotrendEntry) {
          pushBounded(state.lastTrendEntryHistory, trendEntry)
          state.lastTrendEntry = trendEntry
        }
      }

      // ======================|PEGA OS PONTOS DE PIVÔ|====================== //
      // **Reteste último Pivo em uma tendência 
      let ct = state.currentTrend == 'Tendência Alta';
      let pivo = ct ?
        state.penultimoValor[state.penultimoValor.length - 2] :
        state.penultimoValorFundo[state.penultimoValorFundo.length - 2];

      // **Reteste de pivo para saída
      let TrendPivot = ct ?
        state.penultimoValor[state.penultimoValor.length - 1] :
        state.penultimoValorFundo[state.penultimoValorFundo.length - 1];

      // **Reteste de pivo de rally sec
      const pivoRallySec2 = state.rallyPivotToSec2[state.rallyPivotToSec2.length - 1];

      // **Reteste de pivo de rally executa normal depois de pivoRally
      const pivoRallyPrimary = state.rallyPivot[state.rallyPivot.length - 1];

      // **Reteste em pivo logo depois de uma reversão
      const pivoRallySecReversion = state.pivoReversion[state.pivoReversion.length - 1];

      // **Reteste de pivo rally secundário para saída
      const pivoRallySecExit = state.rallyPivotSec[state.rallyPivotSec.length - 1];

      // **Rompimento de tendência
      const pivotBreak = state.trendPivotToRetest[state.trendPivotToRetest.length - 1];

      // **Rompimento no rally natural retomada
      const pivotRallyReturn = state.rallyPivotToReturn[state.rallyPivotToReturn.length - 1];

      // **Reteste no penultimo pivô de um rally sec
      const penultimatePivoRallySec = state.penultimopivoRallySec[state.penultimopivoRallySec.length - 2];

      // **Reteste no mais resente pivô de um rally sec
      const lastPivotRallySec = state.penultimopivoRallySec[state.penultimopivoRallySec.length - 1];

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
      if ((pivo || TrendPivot) && naturalReaction && canExecuteReaction && !state.executeTrendRally) {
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

      // ======================|RETEST NO PIVO DE RALLY|====================== //
      if (pivoRallyPrimary && naturalReaction && canExecuteReaction && !state.executeEntrieRally) {
        const limite = pivoRallyPrimary.limite;
        const tolerance = limite / 2.5;
        const high = pivoRallyPrimary.closePrice + tolerance;
        const low = pivoRallyPrimary.closePrice - tolerance;

        const buyPoint = pivoRallyPrimary.closePrice + limite / 2;
        const sellPoint = pivoRallyPrimary.closePrice - limite / 2;

        const eventId = buildEventId(pivoRallyPrimary, naturalReaction);
        if (eventId && state.lastRallyRetestId !== eventId) {
          state.lastRallyRetestId = eventId;
          // 🟢 COMPRAR EM UM RALLY
          if (
            state.currentTrend === "Tendência Alta" &&
            naturalReaction.closePrice >= low &&
            naturalReaction.closePrice <= high
          ) {
            setRetestPoints([
              { name: "pivot", value: pivoRallyPrimary.closePrice },
              { name: "time", value: naturalReaction.closeTime },
              { name: "buy", value: buyPoint },
              { name: "stop", value: sellPoint },
              { name: "type", value: "PIVOT_BUY_RALLY" },
              { name: "limite", value: limite },
              { name: "BandLow", value: low },
              { name: "BandHigh", value: high },
              { name: "pivotExit", value: TrendPivot?.closePrice },
            ]);
            state.executeEntrieRally = true;
            state.executeEntrieRallySec = true;
            state.executeBreakout = false;
            state.executeBreakoutToRally = false;
            state.executeEntryPartial = true;

          };
          // 🔴 VENDA EM UM RALLY
          if (
            state.currentTrend === "Tendência Baixa" &&
            naturalReaction.closePrice >= low &&
            naturalReaction.closePrice <= high
          ) {
            setRetestPoints([
              { name: "pivot", value: pivoRallyPrimary.closePrice },
              { name: "time", value: naturalReaction.closeTime },
              { name: "sell", value: sellPoint },
              { name: "stop", value: buyPoint },
              { name: "type", value: "PIVOT_SELL_RALLY" },
              { name: "limite", value: limite },
              { name: "BandLow", value: low },
              { name: "BandHigh", value: high },
              { name: "pivotExit", value: TrendPivot?.closePrice },
            ]);
            state.executeEntrieRally = true;
            state.executeEntrieRallySec = true;
            state.executeBreakout = false;
            state.executeBreakoutToRally = false;
            state.executeEntryPartial = true;
          };
        };
      };

      // ======================|RETEST NO PIVO DE RALLY secundário|====================== //
      if (pivoRallySecReversion && naturalReaction && canExecuteReaction && !state.executeEntrieRallyReverse) {
        const limite = pivoRallySecReversion.limite;
        const tolerance = limite / 2.5;
        const high = pivoRallySecReversion.closePrice + tolerance;
        const low = pivoRallySecReversion.closePrice - tolerance;

        const buyPoint = pivoRallySecReversion.closePrice + limite / 2;
        const sellPoint = pivoRallySecReversion.closePrice - limite / 2;

        const eventId = buildEventId(pivoRallySecReversion, naturalReaction);
        if (eventId && state.lastRallyReverseRetestId !== eventId) {
          state.lastRallyReverseRetestId = eventId;
          // 🟢 COMPRA EM UM RALLY DEPOIS DE UMA REVERSÃO
          if (
            state.currentTrend === "Tendência Alta" &&
            naturalReaction.closePrice >= low &&
            naturalReaction.closePrice <= high
          ) {
            setRetestPoints([
              { name: "pivot", value: pivoRallySecReversion.closePrice },
              { name: "time", value: naturalReaction.closeTime },
              { name: "buy", value: buyPoint },
              { name: "stop", value: sellPoint },
              { name: "type", value: "PIVOT_BUY_RALLY" },
              { name: "limite", value: limite },
              { name: "BandLow", value: low },
              { name: "BandHigh", value: high },
              { name: "pivotExit", value: TrendPivot?.closePrice },
            ]);
            useRallyRef.current = false;
            state.executeEntrieRallyReverse = true;
            state.executeEntrieRallySec = false;
            state.executeBreakout = false;
            state.executeBreakoutToRally = false;
            state.executeEntrieRallySecException = true;
            state.executeEntrieRallySec = true;
            state.executeEntryPartial = true;
          };
          // 🔴 VENDA EM UM RALLY DEPOIS DE UMA REVERSÃO
          if (
            state.currentTrend === "Tendência Baixa" &&
            naturalReaction.closePrice >= low &&
            naturalReaction.closePrice <= high

          ) {
            setRetestPoints([
              { name: "pivot", value: pivoRallySecReversion.closePrice },
              { name: "time", value: naturalReaction.closeTime },
              { name: "sell", value: sellPoint },
              { name: "stop", value: buyPoint },
              { name: "type", value: "PIVOT_SELL_RALLY" },
              { name: "limite", value: limite },
              { name: "BandLow", value: low },
              { name: "BandHigh", value: high },
              { name: "pivotExit", value: TrendPivot?.closePrice },
            ]);
            useRallyRef.current = false;
            state.executeEntrieRallyReverse = true;
            state.executeEntrieRallySec = false;
            state.executeBreakout = false;
            state.executeBreakoutToRally = false;
            state.executeEntrieRallySecException = true;
            state.executeEntrieRallySec = true;
            state.executeEntryPartial = true;
          };
        };
      };

      // ======================|RETEST NO PIVO DE RALLY EM UMA REAÇÃO SECUNDÁRIA (pullback pós-breakout)|====================== //
      if (pivoRallyPrimary && naturalReactionSec && canExecuteReactionSec && !state.executeEntrieRallySec) {
        const limite = pivoRallyPrimary.limite;
        const tolerance = limite / 2.5;
        const high = pivoRallyPrimary.closePrice + tolerance;
        const low = pivoRallyPrimary.closePrice - tolerance;

        const buyPoint = pivoRallyPrimary.closePrice + limite / 2;
        const sellPoint = pivoRallyPrimary.closePrice - limite / 2;

        const eventId = buildEventId(pivoRallyPrimary, naturalReactionSec);
        if (eventId && state.lastRallySecRetestId !== eventId) {
          state.lastRallySecRetestId = eventId;
          // 🟢 COMPRA RALLY SECUNDÁRIO
          if (
            state.currentTrend === "Tendência Alta" &&
            naturalReactionSec.closePrice <= high &&
            naturalReactionSec.closePrice >= low
          ) {
            setRetestPoints([
              { name: "pivot", value: pivoRallyPrimary.closePrice },
              { name: "time", value: naturalReactionSec.closeTime },
              { name: "buy", value: buyPoint },
              { name: "stop", value: sellPoint },
              { name: "type", value: "PIVOT_BUY_RALLY_SEC" },
              { name: "limite", value: limite },
              { name: "BandLow", value: low },
              { name: "BandHigh", value: high },
              { name: "pivotExit", value: pivoRallySecExit?.closePrice }
            ]);
            state.executeEntrieRallySec = true;
            state.executeBreakout = false;
            state.executeBreakoutToRally = false;
            state.executeEntrieRallySecException = true;
            state.executeEntryPartial = true;
          };
          // 🔴 VENDA RALLY SECUNDÁRIO
          if (
            state.currentTrend === "Tendência Baixa" &&
            naturalReactionSec.closePrice <= high &&
            naturalReactionSec.closePrice >= low
          ) {
            setRetestPoints([
              { name: "pivot", value: pivoRallyPrimary.closePrice },
              { name: "time", value: naturalReactionSec.closeTime },
              { name: "sell", value: sellPoint },
              { name: "stop", value: buyPoint },
              { name: "type", value: "PIVOT_SELL_RALLY_SEC" },
              { name: "limite", value: limite },
              { name: "BandLow", value: low },
              { name: "BandHigh", value: high },
              { name: "pivotExit", value: pivoRallySecExit?.closePrice }
            ]);
            state.executeEntrieRallySec = true;
            state.executeBreakout = false;
            state.executeBreakoutToRally = false;
            state.executeEntrieRallySecException = true;
            state.executeEntryPartial = true;
          };
        };
      };

      // ======================|RETEST NO PIVÔ DE RALLY EM UMA REAÇÃO SECUNDÁRIA EM UMA LATERALIZAÇÃO|====================== //
      if (pivoRallySec2 && naturalReactionSec && canExecuteReactionSec && !state.executeEntrieRallySec2) {
        const naturalReact = naturalReactionSec;
        const limite = pivoRallySec2?.limite;
        const tolerance = limite / 2.5;
        const high = pivoRallySec2?.closePrice + tolerance;
        const low = pivoRallySec2?.closePrice - tolerance;

        const buyPoint = pivoRallySec2?.closePrice + limite / 2;
        const sellPoint = pivoRallySec2?.closePrice - limite / 2;


        // ✅ usar pivoRally em vez de pivoRallyPrimary.closePrice
        const eventId = buildEventId(pivoRallySec2, naturalReactionSec);
        if (eventId && state.lastRallySecRetest2Id !== eventId) {
          state.lastRallySecRetest2Id = eventId;
          // 🟢 Comprar de retest
          if (
            state.currentTrend === "Tendência Alta" &&
            naturalReact?.closePrice <= high &&
            naturalReact?.closePrice >= low
          ) {
            setRetestPoints([
              { name: "pivot", value: pivoRallySec2?.closePrice },
              { name: "time", value: naturalReact?.closeTime },
              { name: "buy", value: buyPoint },
              { name: "stop", value: sellPoint },
              { name: "type", value: "PIVOT_BUY_RALLY_SEC_LATE" },
              { name: "limite", value: limite },
              { name: "BandLow", value: low },
              { name: "BandHigh", value: high },
              { name: "pivotExit", value: rallySecExit?.closePrice }
            ]);
            state.executeEntrieRallySec2 = true;
            state.executeBreakout = false;
            state.executeBreakoutToRally = false;
            state.executeEntrieRallySecException = true;
            state.executeEntrieRallySec = false;
            state.executeEntryPartial = true;
          };
          // 🔴 Venda de retest
          if (
            state.currentTrend === "Tendência Baixa" &&
            naturalReact?.closePrice >= low &&
            naturalReact?.closePrice <= high
          ) {
            setRetestPoints([
              { name: "pivot", value: pivoRallySec2?.closePrice },
              { name: "time", value: naturalReact?.closeTime },
              { name: "sell", value: sellPoint },
              { name: "stop", value: buyPoint },
              { name: "type", value: "PIVOT_SELL_RALLY_SEC_LATE" },
              { name: "limite", value: limite },
              { name: "BandLow", value: low },
              { name: "BandHigh", value: high },
              { name: "pivotExit", value: rallySecExit?.closePrice }
            ]);
            state.executeEntrieRallySec2 = true;
            state.executeBreakout = false;
            state.executeBreakoutToRally = false;
            state.executeEntrieRallySecException = true;
            state.executeEntrieRallySec = false;
            state.executeEntryPartial = true;
          };
        };
      };

      // ======================|RETEST NO PIVÔ DE RALLY EM UMA REAÇÃO SECUNDÁRIA COM UMA REAÇÃO NATURAL|====================== //
      if (pivoRallySec2 && naturalReaction && canExecuteReaction && !state.executeEntrieRally) {
        const naturalReact = naturalReaction;
        const limite = pivoRallySec2?.limite;
        const tolerance = limite / 2.5;
        const high = pivoRallySec2?.closePrice + tolerance;
        const low = pivoRallySec2?.closePrice - tolerance;

        const buyPoint = pivoRallySec2?.closePrice + limite / 2;
        const sellPoint = pivoRallySec2?.closePrice - limite / 2;


        // ✅ usar pivoRally em vez de pivoRallyPrimary.closePrice
        const eventId = buildEventId(pivoRallySec2, naturalReaction);
        if (eventId && state.lastRallySecRetest2Id !== eventId) {
          state.lastRallySecRetest2Id = eventId;
          // 🟢 Comprar de retest
          if (
            state.currentTrend === "Tendência Alta" &&
            naturalReact?.closePrice <= high &&
            naturalReact?.closePrice >= low
          ) {
            setRetestPoints([
              { name: "pivot", value: pivoRallySec2?.closePrice },
              { name: "time", value: naturalReact?.closeTime },
              { name: "buy", value: buyPoint },
              { name: "stop", value: sellPoint },
              { name: "type", value: "PIVOT_BUY_RALLY_SEC_LATE" },
              { name: "limite", value: limite },
              { name: "BandLow", value: low },
              { name: "BandHigh", value: high },
              { name: "pivotExit", value: rallySecExit?.closePrice }
            ]);
            state.executeEntrieRallySec2 = true;
            state.executeBreakout = false;
            state.executeBreakoutToRally = false;
            state.executeEntrieRallySecException = true;
            state.executeEntrieRallySec = false;
            state.executeEntryPartial = true;
          };
          // 🔴 Venda de retest
          if (
            state.currentTrend === "Tendência Baixa" &&
            naturalReact?.closePrice >= low &&
            naturalReact?.closePrice <= high
          ) {
            setRetestPoints([
              { name: "pivot", value: pivoRallySec2?.closePrice },
              { name: "time", value: naturalReact?.closeTime },
              { name: "sell", value: sellPoint },
              { name: "stop", value: buyPoint },
              { name: "type", value: "PIVOT_SELL_RALLY_SEC_LATE" },
              { name: "limite", value: limite },
              { name: "BandLow", value: low },
              { name: "BandHigh", value: high },
              { name: "pivotExit", value: rallySecExit?.closePrice }
            ]);
            state.executeEntrieRallySec2 = true;
            state.executeBreakout = false;
            state.executeBreakoutToRally = false;
            state.executeEntrieRallySecException = true;
            state.executeEntrieRallySec = false;
            state.executeEntryPartial = true;
          };
        };
      };

      // ======================|RETEST NO PIVÔ DE RALLY NATURAL PARA REAÇÃO SECUNDÁRIO (Penultimo pivô)| ====================== //
      if (penultimatePivoRallySec && naturalReactionSec && canExecuteReactionSec && !state.executeEntriePenultimatePivoRallySec) {
        const limite = penultimatePivoRallySec?.limite;
        const tolerance = limite / 2.5;
        const high = penultimatePivoRallySec?.closePrice + tolerance;
        const low = penultimatePivoRallySec?.closePrice - tolerance;

        const buyPoint = penultimatePivoRallySec?.closePrice + limite / 2;
        const sellPoint = penultimatePivoRallySec?.closePrice - limite / 2;

        // ✅ usar pivoRally em vez de pivoRallyPrimary.closePrice
        const eventId = buildEventId(penultimatePivoRallySec, naturalReactionSec);
        if (eventId && state.lastRallyReactSecRetestId !== eventId) {
          state.lastRallyReactSecRetestId = eventId;
          // 🟢 Comprar de retest
          if (
            state.currentTrend === "Tendência Alta" &&
            naturalReactionSec.closePrice <= high &&
            naturalReactionSec.closePrice >= low
          ) {
            setRetestPoints([
              { name: "pivot", value: penultimatePivoRallySec?.closePrice },
              { name: "time", value: naturalReactionSec.closeTime },
              { name: "buy", value: buyPoint },
              { name: "stop", value: sellPoint },
              { name: "type", value: "PIVOT_BUY_RALLY_REACT_SEC" },
              { name: "limite", value: limite },
              { name: "BandLow", value: low },
              { name: "BandHigh", value: high },
              { name: "pivotExit", value: rallySecExit?.closePrice }
            ]);
            state.executeEntriePenultimatePivoRallySec = true;
            state.executeBreakout = false;
            state.executeBreakoutToRally = false;
            state.executeEntrieRallySecException = true;
            state.executeEntrieRallySec = false;
            state.executeEntryPartial = true;
          };
          // 🔴 Venda de retest
          if (
            state.currentTrend === "Tendência Baixa" &&
            naturalReactionSec.closePrice >= low &&
            naturalReactionSec.closePrice <= high
          ) {
            setRetestPoints([
              { name: "pivot", value: penultimatePivoRallySec?.closePrice },
              { name: "time", value: naturalReactionSec.closeTime },
              { name: "sell", value: sellPoint },
              { name: "stop", value: buyPoint },
              { name: "type", value: "PIVOT_SELL_RALLY_REACT_SEC" },
              { name: "limite", value: limite },
              { name: "BandLow", value: low },
              { name: "BandHigh", value: high },
              { name: "pivotExit", value: rallySecExit?.closePrice }
            ]);
            state.executeEntriePenultimatePivoRallySec = true;
            state.executeBreakout = false;
            state.executeBreakoutToRally = false;
            state.executeEntrieRallySecException = true;
            state.executeEntrieRallySec = false;
            state.executeEntryPartial = true;
          };
        };
      };

      // ======================|RETEST NO PIVÔ DE RALLY NATURAL PARA REAÇÃO SECUNDÁRIO (último pivô)| ====================== //
      if (lastPivotRallySec && naturalReaction && canExecuteReaction && !state.executeEntrieLastPivoRallySec) {
        const limite = lastPivotRallySec?.limite;
        const tolerance = limite / 2.5;
        const high = lastPivotRallySec?.closePrice + tolerance;
        const low = lastPivotRallySec?.closePrice - tolerance;

        const buyPoint = lastPivotRallySec?.closePrice + limite / 2;
        const sellPoint = lastPivotRallySec?.closePrice - limite / 2;

        // ✅ usar pivoRally em vez de pivoRallyPrimary.closePrice
        const eventId = buildEventId(lastPivotRallySec, naturalReaction);
        if (eventId && state.lastpreviousPivotRallyReactSecRetestId !== eventId) {
          state.lastpreviousPivotRallyReactSecRetestId = eventId;
          // 🟢 Comprar de retest
          if (
            state.currentTrend === "Tendência Alta" &&
            naturalReaction.closePrice <= high &&
            naturalReaction.closePrice >= low
          ) {
            setRetestPoints([
              { name: "pivot", value: lastPivotRallySec?.closePrice },
              { name: "time", value: naturalReaction.closeTime },
              { name: "buy", value: buyPoint },
              { name: "stop", value: sellPoint },
              { name: "type", value: "PIVOT_BUY_RALLY_REACT_SEC" },
              { name: "limite", value: limite },
              { name: "BandLow", value: low },
              { name: "BandHigh", value: high },
              { name: "pivotExit", value: rallySecExit?.closePrice }
            ]);
            state.executeEntrieLastPivoRallySec = true;
            state.executeBreakout = false;
            state.executeBreakoutToRally = false;
            state.executeEntrieRallySecException = true;
            state.executeEntrieRallySec = false;
            state.executeEntryPartial = true;
          };
          // 🔴 Venda de retest
          if (
            state.currentTrend === "Tendência Baixa" &&
            naturalReaction.closePrice >= low &&
            naturalReaction.closePrice <= high
          ) {
            setRetestPoints([
              { name: "pivot", value: lastPivotRallySec?.closePrice },
              { name: "time", value: naturalReaction.closeTime },
              { name: "sell", value: sellPoint },
              { name: "stop", value: buyPoint },
              { name: "type", value: "PIVOT_SELL_RALLY_REACT_SEC" },
              { name: "limite", value: limite },
              { name: "BandLow", value: low },
              { name: "BandHigh", value: high },
              { name: "pivotExit", value: rallySecExit?.closePrice }
            ]);
            state.executeEntrieLastPivoRallySec = true;
            state.executeBreakout = false;
            state.executeBreakoutToRally = false;
            state.executeEntrieRallySecException = true;
            state.executeEntrieRallySec = false;
            state.executeEntryPartial = true;
          };
        };
      };

      // ======================|SAÍDA DE TENDÊNCIA|====================== //
      if (TrendPivot && naturalRally && (canExecuteRally || state.executeTrendRally || state.executeEntrieRally || state.executeEntrieRallyReverse || state.executeEntrieRallySec || state.executeEntrieRallySec2 || state.executeEntrieRallySecException)) {
        const limite = TrendPivot?.limite;
        const tolerance = limite / 5;
        const high = TrendPivot?.closePrice + tolerance;
        const low = TrendPivot?.closePrice - tolerance;
        const sellExit = TrendPivot?.closePrice - limite / 2;
        const buyExit = TrendPivot?.closePrice + limite / 2;
        const price = TrendPivot?.closePrice;

        const eventId = buildEventId(TrendPivot, naturalRally, price);
        if (eventId && state.lastTrendExitId !== eventId) {
          state.lastTrendExitId = eventId;
          // 🟢 SAÍDA DE COMPRA EM UMA TENDÊNCIA
          if (
            state.currentTrend === "Tendência Alta" &&
            naturalRally.closePrice >= low &&
            naturalRally.closePrice <= high
          ) {
            setRetestPoints([
              { name: "pivot", value: TrendPivot.closePrice },
              { name: "time", value: naturalRally.closeTime },
              { name: "stop-exit", value: sellExit },
              { name: "type", value: "PIVOT_EXIT_BUY_TREND" },
              { name: "BandLow", value: low },
              { name: "BandHigh", value: high }
            ]);
            useRallyRef.current = false;
            state.executeTrendRally = false;
            state.executeEntrieRally = false;
            state.executeEntrieRallyReverse = false;
            state.executeEntrieRallySec = false;
            state.executeEntrieRallySec2 = false;
            state.executeBreakout = false;
            state.executeBreakoutToRally = false;
            state.executeEntriePenultimatePivoRallySec = false;
            state.executeEntrieRallySecException = false;
          };
          // 🔴 SAÍDA DE VENDA EM UMA TENDÊNCIA
          if (
            state.currentTrend === "Tendência Baixa" &&
            naturalRally.closePrice >= low &&
            naturalRally.closePrice <= high
          ) {
            setRetestPoints([
              { name: "pivot", value: TrendPivot.closePrice },
              { name: "time", value: naturalRally.closeTime },
              { name: "stop_exit", value: buyExit },
              { name: "type", value: "PIVOT_EXIT_SELL_TREND" },
              { name: "BandLow", value: low },
              { name: "BandHigh", value: high }
            ]);
            useRallyRef.current = false;
            state.executeTrendRally = false;
            state.executeEntrieRally = false;
            state.executeEntrieRallyReverse = false;
            state.executeEntrieRallySec = false;
            state.executeEntrieRallySec2 = false;
            state.executeBreakout = false;
            state.executeBreakoutToRally = false;
            state.executeEntriePenultimatePivoRallySec = false;
            state.executeEntrieRallySecException = false;
          };
        };
      };

      // ======================|SAÍDA REAÇÃO SECUNDÁRIA|====================== //
      if (pivoRallySecExit && rallySecundaria && canExecuteRallySec && state.executeEntrieRallySec) {
        const limite = pivoRallySecExit.limite;
        const tolerance = limite / 5;
        const high = pivoRallySecExit.closePrice + tolerance;
        const low = pivoRallySecExit.closePrice - tolerance;

        const sellExit = pivoRallySecExit.closePrice - limite / 2;
        const buyExit = pivoRallySecExit.closePrice + limite / 2;

        const eventId = buildEventId(pivoRallySecExit, rallySecundaria);
        if (eventId && state.lastSecondaryExitId !== eventId) {
          state.lastSecondaryExitId = eventId;

          // 🟢 SAÍDA DE COMPRA EM UM RALLY SECUNDÁRIO
          if (
            rallySecundaria &&
            state.currentTrend === "Tendência Alta" &&
            rallySecundaria.closePrice <= high &&
            rallySecundaria.closePrice >= low) {
            setRetestPoints([
              { name: "pivot", value: pivoRallySecExit.closePrice },
              { name: "time", value: rallySecundaria.closeTime },
              { name: "stop_exit", value: sellExit },
              { name: "type", value: "PIVOT_EXIT_BUY_SEC" },
              { name: "BandLow", value: low },
              { name: "BandHigh", value: high }
            ]);
            state.executeTrendRally = false;
            state.executeEntrieRally = false;
            state.executeEntrieRallyReverse = false;
            state.executeEntrieRallySec = false;
            state.executeEntrieRallySec2 = false;
            state.executeBreakout = false;
            state.executeBreakoutToRally = false;
            state.executeEntriePenultimatePivoRallySec = false;
          };
          // 🔴 SAÍDA DE VENDA EM UM RALLY SECUNDÁRIO
          if (rallySecundaria &&
            state.currentTrend === "Tendência Baixa" &&
            rallySecundaria.closePrice >= low &&
            rallySecundaria.closePrice <= high) {
            setRetestPoints([
              { name: "pivot", value: pivoRallySecExit.closePrice },
              { name: "time", value: rallySecundaria.closeTime },
              { name: "stop_exit", value: buyExit },
              { name: "type", value: "PIVOT_EXIT_SELL_SEC" },
              { name: "BandLow", value: low },
              { name: "BandHigh", value: high }
            ]);
            state.executeTrendRally = false;
            state.executeEntrieRally = false;
            state.executeEntrieRallyReverse = false;
            state.executeEntrieRallySec = false;
            state.executeEntrieRallySec2 = false;
            state.executeBreakout = false;
            state.executeBreakoutToRally = false;
            state.executeEntriePenultimatePivoRallySec = false;
          };
        };
      };

      // ======================|SAÍDA REAÇÃO SECUNDÁRIA COM UM RALLY NATURAL|====================== //
      if (pivoRallySecExit && naturalRally && canExecuteRally && state.executeEntrieRallySec) {
        const limite = pivoRallySecExit?.limite;
        const tolerance = limite / 5;
        const high = pivoRallySecExit.closePrice + tolerance;
        const low = pivoRallySecExit.closePrice - tolerance;

        const sellExit = pivoRallySecExit.closePrice - limite / 2;
        const buyExit = pivoRallySecExit.closePrice + limite / 2;

        const eventId = buildEventId(pivoRallySecExit, naturalRally);
        if (eventId && state.lastSecondaryExitId !== eventId) {
          state.lastSecondaryExitId = eventId;

          // 🟢 SAÍDA DE COMPRA EM UM RALLY SECUNDÁRIO
          if (
            naturalRally &&
            state.currentTrend === "Tendência Alta" &&
            naturalRally?.closePrice <= high &&
            naturalRally?.closePrice >= low) {
            setRetestPoints([
              { name: "pivot", value: pivoRallySecExit.closePrice },
              { name: "time", value: naturalRally?.closeTime },
              { name: "stop_exit", value: sellExit },
              { name: "type", value: "PIVOT_EXIT_BUY_SEC" },
              { name: "BandLow", value: low },
              { name: "BandHigh", value: high }
            ]);
            state.executeTrendRally = false;
            state.executeEntrieRally = false;
            state.executeEntrieRallyReverse = false;
            state.executeEntrieRallySec = false;
            state.executeEntrieRallySec2 = false;
            state.executeBreakout = false;
            state.executeBreakoutToRally = false;
            state.executeEntriePenultimatePivoRallySec = false;
          };
          // 🔴 SAÍDA DE VENDA EM UM RALLY SECUNDÁRIO
          if (naturalRally &&
            state.currentTrend === "Tendência Baixa" &&
            naturalRally?.closePrice >= low &&
            naturalRally?.closePrice <= high) {
            setRetestPoints([
              { name: "pivot", value: pivoRallySecExit.closePrice },
              { name: "time", value: naturalRally?.closeTime },
              { name: "stop_exit", value: buyExit },
              { name: "type", value: "PIVOT_EXIT_SELL_SEC" },
              { name: "BandLow", value: low },
              { name: "BandHigh", value: high }
            ]);
            state.executeTrendRally = false;
            state.executeEntrieRally = false;
            state.executeEntrieRallyReverse = false;
            state.executeEntrieRallySec = false;
            state.executeEntrieRallySec2 = false;
            state.executeBreakout = false;
            state.executeBreakoutToRally = false;
            state.executeEntriePenultimatePivoRallySec = false;
          };
        };
      };

      // ======================|SAÍDA REAÇÃO SECUNDÁRIA 2 EM UMA LATERALIZAÇÃO| ====================== //
      if (rallySecExit && rallySecundaria && canExecuteRallySec && state.executeEntrieRallySec2) {
        const limite = rallySecExit?.limite;
        const tolerance = limite / 5;
        const high = rallySecExit?.closePrice + tolerance;
        const low = rallySecExit?.closePrice - tolerance;
        const sellExit = rallySecExit?.closePrice - limite / 2;
        const buyExit = rallySecExit?.closePrice + limite / 2;

        const eventId = buildEventId(rallySecExit, rallySecundaria);
        if (eventId && state.lastRallyExitId !== eventId) {
          state.lastRallyExitId = eventId;
          // 🟢 Saída de compra de retest
          if (
            rallySecundaria &&
            state.currentTrend === "Tendência Alta" &&
            rallySecundaria.closePrice <= high &&
            rallySecundaria.closePrice >= low) {
            setRetestPoints([
              { name: "pivot", value: rallySecExit?.closePrice },
              { name: "time", value: rallySecundaria?.closeTime },
              { name: "stop_exit", value: sellExit },
              { name: "type", value: "PIVOT_EXIT_BUY_SEC" },
              { name: "BandLow", value: low },
              { name: "BandHigh", value: high }
            ]);
            state.executeTrendRally = false;
            state.executeEntrieRally = false;
            state.executeEntrieRallyReverse = false;
            state.executeEntrieRallySec = false;
            state.executeEntrieRallySec2 = false;
            state.executeBreakout = false;
            state.executeBreakoutToRally = false;
            state.executeEntriePenultimatePivoRallySec = false;
          };
          // 🔴 Saída de venda de retest
          if (rallySecundaria &&
            state.currentTrend === "Tendência Baixa" &&
            rallySecundaria.closePrice >= low &&
            rallySecundaria.closePrice <= high) {
            setRetestPoints([
              { name: "pivot", value: rallySecExit.closePrice },
              { name: "time", value: rallySecundaria.closeTime },
              { name: "stop_exit", value: buyExit },
              { name: "type", value: "PIVOT_EXIT_SELL_SEC" },
              { name: "BandLow", value: low },
              { name: "BandHigh", value: high }
            ]);
            state.executeTrendRally = false;
            state.executeEntrieRally = false;
            state.executeEntrieRallyReverse = false;
            state.executeEntrieRallySec = false;
            state.executeEntrieRallySec2 = false;
            state.executeBreakout = false;
            state.executeBreakoutToRally = false;
            state.executeEntriePenultimatePivoRallySec = false;
          };
        };
      };

      // ======================|ROMPIMENTO|====================== //
      if (pivotBreak && !state.executeBreakout) {
        const limite = pivotBreak.limite;
        const pivotId = pivotBreak.closeTime;
        const type = pivotBreak.tipo;

        const pivoBuy = pivotBreak?.closePrice
        const pivoSell = pivotBreak?.closePrice;

        const stopBuy = pivoBuy - limite;
        const stopSell = pivoSell + limite;


        if (state.lastBreakoutId !== pivotId) {
          state.lastBreakoutId = pivotId;
          // 🟢 ROMPIMENTO DE PIVÔ DE COMPRA
          if (
            state.currentTrend === "Tendência Alta" &&
            type === "Tendência Alta (compra)") {
            setRetestPoints([
              { name: "time", value: pivotBreak.closeTime },
              { name: "type", value: "PIVOT_BREAK_BUY" },
              { name: "limite", value: limite },
              { name: "stop", value: stopBuy },
              { name: "buy", value: pivoBuy },
            ]);
            state.executeBreakout = true;
            state.executeTrendRally = false;
            state.executeEntrieRally = false;
            state.executeEntrieRallyReverse = false;
            state.executeEntrieRallySec = false;
            state.executeEntrieRallySec2 = false;
            state.executeBreakoutToRally = false;
            state.executeEntriePenultimatePivoRallySec = false;
            state.executeEntrieRallySecException = false;
          };
          // 🔴 ROMPIMENTO DE PIVÔ DE COMPRA
          if (
            state.currentTrend === "Tendência Baixa" &&
            type === "Tendência Baixa (venda)") {
            setRetestPoints([
              { name: "time", value: pivotBreak.closeTime },
              { name: "type", value: "PIVOT_BREAK_SELL" },
              { name: "limite", value: limite },
              { name: "stop", value: stopSell },
              { name: "sell", value: pivoSell }
            ]);
            state.executeBreakout = true;
            state.executeTrendRally = false;
            state.executeEntrieRally = false;
            state.executeEntrieRallyReverse = false;
            state.executeEntrieRallySec = false;
            state.executeEntrieRallySec2 = false;
            state.executeBreakoutToRally = false;
            state.executeEntriePenultimatePivoRallySec = false;
            state.executeEntrieRallySecException = false;
          };
        };
      };

      // ======================|ROMPIMENTO DE PIVO EM UMA RETOMADA RALLY NATURAL|======================//
      if (pivotRallyReturn && !state.executeBreakoutToRally) {
        const limite = pivotRallyReturn?.limite;
        const pivotId = pivotRallyReturn?.closeTime;
        const type = pivotRallyReturn?.tipo;

        const pivoBuy = pivotRallyReturn?.closePrice;
        const pivoSell = pivotRallyReturn?.closePrice;

        const stopBuy = pivoBuy - limite;
        const stopSell = pivoSell + limite;

        if (state.lastBreakoutReturnId !== pivotId) {
          state.lastBreakoutReturnId = pivotId;
          // 🟢 ROMPIMENTO DE PIVÔ EM UMA COMPRA EM UMA RETOMA DE RALLY NATURAL
          if (
            state.currentTrend === "Tendência Alta" &&
            type === "Rally Natural (retorno)") {
            setRetestPoints([
              { name: "time", value: pivotRallyReturn.closeTime },
              { name: "type", value: "PIVOT_BREAK_RALLY_BUY" },
              { name: "limite", value: limite },
              { name: "stop", value: stopBuy },
              { name: "buy", value: pivoBuy },
            ]);
            state.executeBreakoutToRally = true;

          };
          // 🔴 ROMPIMENTO DE PIVÔ EM UMA VENDA EM UMA RETOMA DE RALLY NATURAL
          if (
            state.currentTrend === "Tendência Baixa" &&
            type === "Rally Natural (retorno)") {
            setRetestPoints([
              { name: "time", value: pivotRallyReturn.closeTime },
              { name: "type", value: "PIVOT_BREAK_RALLY-SELL" },
              { name: "limite", value: limite },
              { name: "stop", value: stopSell },
              { name: "sell", value: pivoSell }
            ]);
            state.executeBreakoutToRally = true;
          };
        };
      };

      // ======================|Entrada em uma Rally parcial|======================//
      if (rallyNatural) {
        const timeId = rallyNatural?.closeTime;
        const price = rallyNatural?.closePrice;
        const limit = rallyNatural?.limite;

        const stopBuy = price - limit
        const stopSell = price + limit

        if (state.lastRallyId !== timeId) {
          state.lastRallyId = timeId;
          // 🟢 ROMPIMENTO DE PIVÔ EM UMA COMPRA EM UMA RETOMA DE RALLY NATURAL
          if (
            state.currentTrend === "Tendência Alta") {
            setPartialPoints([
              { name: "time", value: timeId },
              { name: "type", value: "PARTIAL_BUY" },
              { name: "limite", value: limit },
              { name: "partialBuy", value: price },
              { name: "stop", value: stopBuy },
            ]);
          };
          // 🔴 ROMPIMENTO DE PIVÔ EM UMA VENDA EM UMA RETOMA DE RALLY NATURAL
          if (
            state.currentTrend === "Tendência Baixa") {
            setPartialPoints([
              { name: "time", value: timeId },
              { name: "type", value: "PARTIAL_SELL" },
              { name: "limite", value: limit },
              { name: "partialSell", value: price },
              { name: "stop", value: stopSell },
            ]);
          };
        };
      };

      // ======================|Entrada em uma RALLY sec parcial|======================//
      if (rallySecundario) {
        const timeId = rallySecundario?.closeTime;
        const price = rallySecundario?.closePrice;
        const limit = rallySecundario?.limite;

        const stopBuy = price - limit
        const stopSell = price + limit

        if (state.lastReacaoSecundariaId !== timeId) {
          state.lastReacaoSecundariaId = timeId;
          // 🟢 ROMPIMENTO DE PIVÔ EM UMA COMPRA EM UMA RETOMA DE RALLY SEC
          if (
            state.currentTrend === "Tendência Alta") {
            setPartialPoints([
              { name: "time", value: timeId },
              { name: "type", value: "PARTIAL_BUY" },
              { name: "limite", value: limit },
              { name: "partialBuy", value: price },
              { name: "stop", value: stopBuy },
            ]);
          };
          // 🔴 ROMPIMENTO DE PIVÔ EM UMA VENDA EM UMA RETOMA DE RALLY SEC
          if (
            state.currentTrend === "Tendência Baixa") {
            setPartialPoints([
              { name: "time", value: timeId },
              { name: "type", value: "PARTIAL_SELL" },
              { name: "limite", value: limit },
              { name: "partialSell", value: price },
              { name: "stop", value: stopSell },
            ]);
          };

        };
      };

      // ======================|Entrada em uma tendência parcial|======================//
      if (trendEntry) {
        const timeId = trendEntry?.closeTime;
        const price = trendEntry?.closePrice;
        const limit = trendEntry?.limite;

        const stopBuy = price - limit
        const stopSell = price + limit

        if (state.lastTrendEntryId !== timeId) {
          state.lastTrendEntryId = timeId;
          // 🟢 ROMPIMENTO DE PIVÔ EM UMA COMPRA EM UMA RETOMA DE RALLY NATURAL
          if (
            state.currentTrend === "Tendência Alta") {
            setPartialPoints([
              { name: "time", value: timeId },
              { name: "type", value: "TREND_PARTIAL_BUY" },
              { name: "limite", value: limit },
              { name: "partialBuy", value: price },
              { name: "stop", value: stopBuy },
            ]);
          };
          // 🔴 ROMPIMENTO DE PIVÔ EM UMA VENDA EM UMA RETOMA DE RALLY NATURAL
          if (
            state.currentTrend === "Tendência Baixa") {
            setPartialPoints([
              { name: "time", value: timeId },
              { name: "type", value: "TREND_PARTIAL_SELL" },
              { name: "limite", value: limit },
              { name: "partialSell", value: price },
              { name: "stop", value: stopSell },
            ]);
          };
        };
      };

    });

    retestHistoryRef.current = nextRetestHistory;
    partialHistoryRef.current = nextPartialHistory;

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
    retestPointsStateRef.current = toOperationsArray(nextRetestHistory);

    // Fluxo de parciais 
    pontsPartialRef.current = toOperationsArray(nextPartialHistory);
    setRetestPointsState(retestPointsStateRef.current)
    setPartialPointsState(pontsPartialRef.current)

  }, [trendGroups]);

  return { retestPointsStateRef, pontsPartialRef, retestPoints, partialPoints };
}




















