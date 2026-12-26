import assert from 'node:assert/strict'
import test from 'node:test'

import { calculateRiskBasedPosition } from './positionSizing.js'

test('position sizing does not multiply partial entries twice', () => {
    const result = calculateRiskBasedPosition({
        balance: 10_000,
        risk: 0.02,
        entryPrice: 100,
        stopPrice: 90,
        count: 3,
        stepSize: 0.01,
        minQty: 0.01,
    })

    assert.equal(result.totalQuantity, 20)
    assert.equal(result.quantityPerEntry, 6.66666667)
    assert.equal(result.actualRisk, 200)
    assert.equal(result.riskPercentage, 2)
})

test('position sizing respects the minimum and maximum quantity', () => {
    const minimum = calculateRiskBasedPosition({
        balance: 100,
        risk: 0.01,
        entryPrice: 100,
        stopPrice: 99,
        count: 1,
        stepSize: 0.1,
        minQty: 1,
    })
    assert.equal(minimum.totalQuantity, 1)

    const maximum = calculateRiskBasedPosition({
        balance: 1_000_000,
        risk: 0.2,
        entryPrice: 100,
        stopPrice: 50,
        count: 1,
        stepSize: 0.1,
        minQty: 0.1,
        maxQty: 10,
    })
    assert.equal(maximum.totalQuantity, 10)
})
