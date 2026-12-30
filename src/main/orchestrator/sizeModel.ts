import { loadEmbedder, type Embedder } from '../memory/embedder'

// How a request's text becomes a chance that it's big. No Electron imports: the training
// script (scripts/train-sorter.mjs) uses it as is, so both read a text the same way.

export const SIZE_MODEL = 'embeddinggemma-300m-q4@5090578'
/** The start of a request says how big it is; the rest only takes time. */
const MAX_CHARS = 2000
/** The vectors are scaled up before the weights, which trained better than length 1. */
const SCALE = 8

export interface SizeWeights {
  model: string
  bias: number
  weights: number[]
}

export function loadSizeModel(folder: string): Promise<Embedder> {
  return loadEmbedder(folder, { model: SIZE_MODEL, file: 'model_q4.onnx', prefix: 'task: classification | query: ' })
}

export async function sizeFeatures(model: Embedder, text: string): Promise<number[]> {
  return Array.from(await model.embed(text.slice(0, MAX_CHARS)), (x) => x * SCALE)
}

/** The chance (0 to 1) that a request is big, from its features. */
export function chanceBig(features: number[], { weights, bias }: SizeWeights): number {
  let z = bias
  for (let i = 0; i < weights.length; i++) z += features[i] * weights[i]
  return 1 / (1 + Math.exp(-z))
}

/** Logistic regression, with the big and the other examples counting equally in total. */
export function trainSizes(features: number[][], big: boolean[], model: string): SizeWeights {
  const n = features.length
  const width = features[0].length
  const bigs = big.filter(Boolean).length
  const weights = new Array<number>(width).fill(0)
  let bias = 0
  for (let step = 0; step < 400; step++) {
    const slope = new Array<number>(width).fill(0)
    let biasSlope = 0
    for (let i = 0; i < n; i++) {
      const error = (chanceBig(features[i], { model, weights, bias }) - Number(big[i])) * (big[i] ? n / 2 / bigs : n / 2 / (n - bigs))
      for (let j = 0; j < width; j++) slope[j] += error * features[i][j]
      biasSlope += error
    }
    for (let j = 0; j < width; j++) weights[j] -= 0.5 * (slope[j] / n + weights[j] / n)
    bias -= (0.5 * biasSlope) / n
  }
  return { model, bias: round(bias), weights: weights.map(round) }
}

const round = (x: number): number => Math.round(x * 1e5) / 1e5
