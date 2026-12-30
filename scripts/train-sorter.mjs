// Works out the request size model's weights from the examples in scripts/sorter/examples.ts:
//   npm run train-sorter
// Run it after changing the examples or the model. Writes src/main/orchestrator/sizeWeights.json.
import { build } from 'esbuild'
import { rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'out', 'main', '_test-train-sorter.cjs')
try {
  await build({
    stdin: { contents: `export * from './src/main/orchestrator/sizeModel'; export * from './scripts/sorter/examples'`, resolveDir: root, loader: 'ts' },
    outfile: out, bundle: true, platform: 'node', format: 'cjs', external: ['onnxruntime-node'], logLevel: 'error'
  })
  const { SIZE_MODEL, loadSizeModel, sizeFeatures, trainSizes, SMALL, MEDIUM, LARGE } = createRequire(import.meta.url)(out)
  const model = await loadSizeModel(join(root, 'resources', 'models', 'embeddinggemma-300m'))
  const texts = [...SMALL, ...MEDIUM, ...LARGE]
  const features = []
  for (const text of texts) features.push(await sizeFeatures(model, text))
  const weights = trainSizes(features, texts.map((_, i) => i >= SMALL.length + MEDIUM.length), SIZE_MODEL)
  writeFileSync(join(root, 'src', 'main', 'orchestrator', 'sizeWeights.json'), JSON.stringify(weights) + '\n')
  console.log(`Learned from ${texts.length} examples (${LARGE.length} big).`)
} finally {
  rmSync(out, { force: true })
}
