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

// Normaliza o fullPrice em um mapa { symbol: candlesOrdenados }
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

// Extrai o 5º fechamento anterior a partir dos movements do trendGroups
const getFifthCloseFromMovements = (movements) => {
  if (!Array.isArray(movements) || movements.length === 0) return null

  // Ordena cronologicamente para garantir consistência
  const sorted = [...movements].sort(
    (a, b) => parseTimestamp(a.closeTime) - parseTimestamp(b.closeTime)
  )

  // Precisa de pelo menos 5 candles para pegar o 5º a partir do fim
  if (sorted.length < 5) return null

  // 5º fechamento anterior ao último => índice length - 5
  // (se quiser "5 candles atrás contando o atual", use length - 4)
  const reference = sorted[sorted.length - 5]
  const close = Number(reference?.closePrice)

  return Number.isFinite(close) ? { closePrice: close, closeTime: reference.closeTime } : null
}

// ======================|ALGORITMO SIMPLIFICADO|====================== //
export const useOperatingDataPrimary = (trend) => {
  const { retestPointsStatePrimaryRef } = useContext(ContextGraphics)
  const [retestPoints, setRetestPointsState] = useState(
    retestPointsStatePrimaryRef.current
  )
  const fullPriceIndex = useEngineFeed('fullPriceIndex')

  // Guarda o último sinal emitido por símbolo (evita duplicar a cada render)
  const lastSignalRef = useRef({})

  const trendGroups = useMemo(() => normalizeTrendGroups(trend), [trend])

  useEffect(() => {
    // Símbolos ativos = símbolos presentes no feed de trend
    const activeGroups = trendGroups.filter(({ movements }) => movements?.length > 0)
    const activeSymbols = new Set(activeGroups.map(({ symbol }) => symbol))

    // Limpa símbolos que desapareceram
    Object.keys(lastSignalRef.current).forEach((symbol) => {
      if (!activeSymbols.has(symbol)) delete lastSignalRef.current[symbol]
    })

    if (activeSymbols.size === 0) {
      retestPointsStatePrimaryRef.current = []
      setRetestPointsState(retestPointsStatePrimaryRef.current)
      return
    }

    const candlesBySymbol = buildCandlesBySymbol(fullPriceIndex)
    const nextHistory = {}

    activeGroups.forEach(({ symbol, movements }) => {
      // 🔎 Referência: 5º fechamento vindo do trendGroups
      const reference = getFifthCloseFromMovements(movements)
      if (!reference) return

      // 🔎 Último fechamento ao vivo vindo do fullPrice
      const candles = candlesBySymbol[symbol]
      if (!candles || candles.length === 0) return
      const lastCandle = candles[candles.length - 1]
      const lastClose = Number(lastCandle?.Fechamento)
      if (!Number.isFinite(lastClose)) return

      const referenceClose = reference.closePrice
      console.log('referenceClose',referenceClose)
      if (!Number.isFinite(referenceClose)) return

      // 🔎 Comparação com o 5º fechamento anterior (referência do trend)
      const isAbove = lastClose > referenceClose
      const isBelow = lastClose < referenceClose
      // Se for igual, não gera sinal (evita ruído)
      if (!isAbove && !isBelow) return

      // ✅ type: aboveClose (subindo) | belowClose (caindo)
      const type = isAbove ? 'aboveClose' : 'belowClose'
      // ✅ trend: alta/baixa coerente com a comparação
      const direction = isAbove ? 'Tendência Alta' : 'Tendência Baixa'

      // ID único por (símbolo + tempo do último candle + type)
      const signalId = `${symbol}|${parseTimestamp(lastCandle.Tempo)}|${type}`
      if (lastSignalRef.current[symbol] === signalId) return
      lastSignalRef.current[symbol] = signalId

      const operation = [
        { name: 'symbol', value: symbol },
        { name: 'time', value: lastCandle.Tempo },
        { name: 'type', value: type },            // aboveClose | belowClose
        { name: 'trend', value: direction },       // Tendência Alta | Tendência Baixa
      ]

      nextHistory[symbol] = [{ id: signalId, operation }]
    })

    // ======================|FORMATAÇÃO DE SAÍDA (preservada)|====================== //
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