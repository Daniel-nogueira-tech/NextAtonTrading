// operatingData.js
import { useEffect, useMemo, useRef, useContext, useState } from 'react'
import { ContextGraphics } from '../../ContextGraphics/ContextGraphics'
import { useEngineFeed } from '../../engine/useEngine.js';

// ======================|HELPERS|====================== //
const normalizeTrendGroups = (trend) => {
  if (!trend) return []
  const collection = trend?.data ?? trend
  const groups = Array.isArray(collection) ? collection : [collection]
  return groups.flatMap((group, index) => {
    if (Array.isArray(group)) {
      return [{ symbol: `SYMBOL_${index + 1}`, movements: group }]
    }
    if (Array.isArray(group?.movements)) {
      return [{ symbol: group.symbol || `SYMBOL_${index + 1}`, movements: group.movements }]
    }
    return []
  })
}

const parseTimestamp = (time) => {
  if (typeof time === 'number') return time
  if (!time) return 0
  const parsed = new Date(time).getTime()
  return isNaN(parsed) ? 0 : parsed
}

const buildCandlesBySymbol = (fullPrice) => {
  if (!fullPrice) return {}
  const list = Array.isArray(fullPrice) ? fullPrice : [fullPrice]
  const bySymbol = {}

  list.forEach((entry) => {
    if (!entry) return
    const symbol = entry.symbol
    const candles = entry.result ?? entry.candles ?? entry.data
    if (!symbol || !Array.isArray(candles) || candles.length === 0) return

    const sorted = [...candles].sort(
      (a, b) => parseTimestamp(a.Tempo) - parseTimestamp(b.Tempo)
    )
    bySymbol[symbol] = sorted
  })

  return bySymbol
}

const getMovementDirection = (movement) => {
  const type = String(movement?.tipo || '')
  if (type.includes('Tendência Alta')) return 'ALTA'
  if (type.includes('Tendência Baixa')) return 'BAIXA'
  return null
}

// ======================|CLASSIFICAÇÃO DE PIVÔ|====================== //
// Retorna: { pivotType, structure, type, trend, variation }
const classifyPivot = (pivotType, newPrice, previousPrice) => {
  const isHigher = newPrice > previousPrice
  const isLower = newPrice < previousPrice

  if (pivotType === 'topo') {
    if (isHigher) {
      return {
        pivotType: 'topo',
        structure: 'ascendente',
        type: 'higherHigh',
        trend: 'Tendência Alta',
      }
    }
    if (isLower) {
      return {
        pivotType: 'topo',
        structure: 'descendente',
        type: 'lowerHigh',
        trend: 'Tendência Baixa',
      }
    }
  }

  if (pivotType === 'fundo') {
    if (isHigher) {
      return {
        pivotType: 'fundo',
        structure: 'ascendente',
        type: 'higherLow',
        trend: 'Tendência Alta',
      }
    }
    if (isLower) {
      return {
        pivotType: 'fundo',
        structure: 'descendente',
        type: 'lowerLow',
        trend: 'Tendência Baixa',
      }
    }
  }

  return null // igual → não classifica
}

// ======================|ALGORITMO: TOPOS E FUNDOS|====================== //
export const useOperatingDataPrimary = (trend) => {
  const { retestPointsStatePrimaryRef } = useContext(ContextGraphics)
  const [retestPoints, setRetestPointsState] = useState(
    retestPointsStatePrimaryRef.current
  )
  const fullPriceIndex = useEngineFeed('fullPriceIndex')

  const trendGroups = useMemo(() => normalizeTrendGroups(trend), [trend])

  const symbolStateRef = useRef({})

  useEffect(() => {
    const activeGroups = trendGroups.filter(({ movements }) => movements?.length > 0)
    const activeSymbols = new Set(activeGroups.map(({ symbol }) => symbol))

    Object.keys(symbolStateRef.current).forEach((symbol) => {
      if (!activeSymbols.has(symbol)) delete symbolStateRef.current[symbol]
    })

    if (activeSymbols.size === 0) {
      retestPointsStatePrimaryRef.current = []
      setRetestPointsState(retestPointsStatePrimaryRef.current)
      return
    }

    const candlesBySymbol = buildCandlesBySymbol(fullPriceIndex)
    const nextHistory = {}

    activeGroups.forEach(({ symbol, movements }) => {
      const sortedMovements = [...movements].sort(
        (a, b) => parseTimestamp(a.closeTime) - parseTimestamp(b.closeTime)
      )
      if (sortedMovements.length === 0) return

      if (!symbolStateRef.current[symbol]) {
        symbolStateRef.current[symbol] = {
          lastDirection: null,
          lastTopo: null,
          lastFundo: null,
          lastSignalId: null,
          topoHistory: [],
          fundoHistory: [],
        }
      }
      const state = symbolStateRef.current[symbol]

      sortedMovements.forEach((mov, idx) => {
        const direction = getMovementDirection(mov)
        if (!direction) return

        const closeTime = mov.closeTime
        if (!closeTime) return

        const directionChanged = state.lastDirection !== null && state.lastDirection !== direction

        if (directionChanged) {
          const prevMovement = sortedMovements[idx - 1]
          const prevPrice = Number(prevMovement?.closePrice)
          const prevTime = prevMovement?.closeTime

          if (Number.isFinite(prevPrice) && prevTime) {
            // 🔺 TOPO (mudou de ALTA para BAIXA)
            if (state.lastDirection === 'ALTA') {
              const newTopo = { closePrice: prevPrice, closeTime: prevTime }
              const previousTopo = state.lastTopo
              state.topoHistory.push(newTopo)
              if (state.topoHistory.length > 10) state.topoHistory.shift()

              if (previousTopo) {
                const classification = classifyPivot('topo', newTopo.closePrice, previousTopo.closePrice)

                if (classification) {
                  const signalId = `${symbol}|${classification.type}|${prevTime}|${newTopo.closePrice}`
                  if (state.lastSignalId !== signalId) {
                    state.lastSignalId = signalId

                    const operation = [
                      { name: 'symbol',            value: symbol },
                      { name: 'time',              value: prevTime },
                      { name: 'pivotType',         value: classification.pivotType },   // topo
                      { name: 'structure',         value: classification.structure },   // ascendente | descendente
                      { name: 'type',              value: classification.type },        // higherHigh | lowerHigh
                      { name: 'trend',             value: classification.trend },       // Tendência Alta | Baixa
                      { name: 'closePrice',        value: newTopo.closePrice },
                      { name: 'previousClosePrice',value: previousTopo.closePrice },
                      { name: 'variation',         value: Number((((newTopo.closePrice - previousTopo.closePrice) / previousTopo.closePrice) * 100).toFixed(4)) },
                    ]

                    if (!nextHistory[symbol]) nextHistory[symbol] = []
                    nextHistory[symbol].push({ id: signalId, operation })
                  }
                }
              }

              state.lastTopo = newTopo

            // 🔻 FUNDO (mudou de BAIXA para ALTA)
            } else if (state.lastDirection === 'BAIXA') {
              const newFundo = { closePrice: prevPrice, closeTime: prevTime }
              const previousFundo = state.lastFundo
              state.fundoHistory.push(newFundo)
              if (state.fundoHistory.length > 10) state.fundoHistory.shift()

              if (previousFundo) {
                const classification = classifyPivot('fundo', newFundo.closePrice, previousFundo.closePrice)

                if (classification) {
                  const signalId = `${symbol}|${classification.type}|${prevTime}|${newFundo.closePrice}`
                  if (state.lastSignalId !== signalId) {
                    state.lastSignalId = signalId

                    const operation = [
                      { name: 'symbol',            value: symbol },
                      { name: 'time',              value: prevTime },
                      { name: 'pivotType',         value: classification.pivotType },   // fundo
                      { name: 'structure',         value: classification.structure },   // ascendente | descendente
                      { name: 'type',              value: classification.type },        // higherLow | lowerLow
                      { name: 'trend',             value: classification.trend },       // Tendência Alta | Baixa
                      { name: 'closePrice',        value: newFundo.closePrice },
                      { name: 'previousClosePrice',value: previousFundo.closePrice },
                      { name: 'variation',         value: Number((((newFundo.closePrice - previousFundo.closePrice) / previousFundo.closePrice) * 100).toFixed(4)) },
                    ]

                    if (!nextHistory[symbol]) nextHistory[symbol] = []
                    nextHistory[symbol].push({ id: signalId, operation })
                  }
                }
              }

              state.lastFundo = newFundo
            }
          }
        }

        state.lastDirection = direction
      })

      if (!nextHistory[symbol]) nextHistory[symbol] = []
    })

    // ======================|FORMATAÇÃO DE SAÍDA|====================== //
    const sortOperationsByTime = (operations) =>
      [...operations].sort((a, b) => {
        const ta = a.operation.find(i => i?.name === 'time')?.value
        const tb = b.operation.find(i => i?.name === 'time')?.value
        return parseTimestamp(ta) - parseTimestamp(tb)
      })

    const toOperationsArray = (history) =>
      Object.entries(history)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([sym, list]) => ({
          symbol: sym,
          operations: sortOperationsByTime(list).map(i => i.operation),
        }))

    retestPointsStatePrimaryRef.current = toOperationsArray(nextHistory)
    setRetestPointsState(retestPointsStatePrimaryRef.current)
  }, [trendGroups, fullPriceIndex])

  return { retestPointsStatePrimaryRef, retestPoints }
}