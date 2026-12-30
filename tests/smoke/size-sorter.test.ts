import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { loadSizeModel, chanceBig, sizeFeatures } from '../../src/main/orchestrator/sizeModel'
import { BIG_ALONE } from '../../src/main/orchestrator/sizeSorter'
import weights from '../../src/main/orchestrator/sizeWeights.json'

// The real model on requests that aren't among its examples (scripts/sorter/examples.ts).
const BIG = [
  'build a website for our football club with fixtures, results, player pages and a members area',
  'make a photo app where people can share albums, comment and order prints',
  'add accounts, a shop page and an admin area',
  'rewrite the server in Go and keep everything working'
]
const NOT_BIG = ['make the logo smaller', 'yes please', 'what does this button do?', 'commit and push', 'the date is wrong on the invoice, fix it', 'add a print button to the recipe page', 'is it on the latest version?']

test('the request size model tells big requests from the rest, quickly', async () => {
  const started = Date.now()
  const model = await loadSizeModel(resolve('resources/models/embeddinggemma-300m'))
  console.log(`loaded in ${Date.now() - started} ms`)
  const judge = async (text: string): Promise<number> => chanceBig(await sizeFeatures(model, text), weights)
  await judge('hello')
  const at = Date.now()
  const big = await Promise.all(BIG.map(judge))
  const rest = await Promise.all(NOT_BIG.map(judge))
  const each = (Date.now() - at) / (BIG.length + NOT_BIG.length)
  console.log(`${Math.round(each)} ms each; big: ${big.map((x) => x.toFixed(2))}; not: ${rest.map((x) => x.toFixed(2))}`)
  assert.ok(big.filter((x) => x >= BIG_ALONE).length >= 3, 'at least three of the four big ones')
  assert.ok(rest.every((x) => x < BIG_ALONE), 'none of the others')
  assert.ok(each < 1500)
  await model.close?.()
})
