// Fetches the language models Starwright runs on this computer into resources/models/:
// gte-small (34 MB) for the memory search, and EmbeddingGemma (218 MB) for judging how big a
// request is when Haiku doesn't. They are too big for the repository, so they are downloaded
// once, from a fixed revision, and checked against known checksums: the files can never
// silently become something else.
//
//   node scripts/fetch-model.mjs              fails if the model can't be fetched (packaging)
//   node scripts/fetch-model.mjs --optional   only warns (npm install: the app does without)

import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const optional = process.argv.includes('--optional')

const MODELS = [
  {
    // Xenova/gte-small: the ONNX conversion of thenlper/gte-small. The original's model card gives
    // its licence as MIT; the conversion's page names the original and states no licence of its own.
    what: 'memory search model',
    without: 'The app will search memory by keyword',
    repo: 'Xenova/gte-small',
    revision: '5927d1727bb12db490052a1b33265ad78058de08',
    folder: 'gte-small',
    files: [
      { path: 'onnx/model_quantized.onnx', bytes: 34014426, sha256: '18dec105109b6004369799ca4761fb8fb413c64172c02147bcfac186b5c5f6cb' },
      { path: 'tokenizer.json', bytes: 711661, sha256: 'da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0' },
      { path: 'tokenizer_config.json', bytes: 557, sha256: '73687f47b47aedc8bfa8712f7e6616450058f1f1bb3d5e5861f8a92964d6467a' }
    ],
    notice: (m) => `gte-small (General Text Embeddings, small)

The files in this folder are the 8-bit ONNX conversion published at
https://huggingface.co/${m.repo} (revision ${m.revision})
of the model https://huggingface.co/thenlper/gte-small, trained by Alibaba DAMO Academy.
The original's model card gives its licence as MIT (https://opensource.org/license/mit).
VibeApp runs the model on this computer to search memory by meaning. Nothing is sent anywhere.
`
  },
  {
    // Google's terms (scripts/licences) let it be passed on with: a copy of the terms, this exact
    // notice, word that the use restrictions apply, and word that the files were modified.
    what: 'request size model',
    without: 'Without Haiku, the app will go by the length of a request',
    repo: 'onnx-community/embeddinggemma-300m-ONNX',
    revision: '5090578d9565bb06545b4552f76e6bc2c93e4a66',
    folder: 'embeddinggemma-300m',
    files: [
      { path: 'onnx/model_q4.onnx', bytes: 519322, sha256: 'ad1dfee81a70f7944b9b9d1cc6e48075b832881cf33fab2f2b248be78f3f0043' },
      { path: 'onnx/model_q4.onnx_data', bytes: 196725760, sha256: '599962c3143b040de2dd05e5975be3e9091dd067cacc6a8f7186e3203bab9e02' },
      { path: 'tokenizer.json', bytes: 20323312, sha256: '4dda02faaf32bc91031dc8c88457ac272b00c1016cc679757d1c441b248b9c47' },
      { path: 'tokenizer_config.json', bytes: 1156830, sha256: '3ca953eea6c3c9fcda9cf3df22949ff18b216f7c74bd6459230f3f1013953f3a' }
    ],
    licences: ['gemma-terms.txt', 'gemma-prohibited_use_policy.txt'],
    notice: (m) => `EmbeddingGemma 300M

Gemma is provided under and subject to the Gemma Terms of Use found at gemma.ai/resources/terms

A copy of those terms is in this folder (gemma-terms.txt), with the Prohibited Use Policy they
refer to (gemma-prohibited_use_policy.txt). By using or passing on the files in this folder you
agree to the terms, including the use restrictions in Section 3.2. They apply to this model only,
not to Starwright's own code.

These are modified files: a 4-bit ONNX conversion of Google's
https://huggingface.co/google/embeddinggemma-300m, published at
https://huggingface.co/${m.repo} (revision ${m.revision}).
Starwright runs the model on this computer to judge how big a request is. Nothing is sent anywhere.
`
  }
]

const sha256 = (data) => createHash('sha256').update(data).digest('hex')

async function fetchFile(model, file) {
  const target = join(root, 'resources', 'models', model.folder, file.path)
  if (existsSync(target) && sha256(readFileSync(target)) === file.sha256) return false
  const url = `https://huggingface.co/${model.repo}/resolve/${model.revision}/${file.path}`
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  const data = Buffer.from(await response.arrayBuffer())
  if (data.length !== file.bytes || sha256(data) !== file.sha256) {
    throw new Error(`${file.path} is not the expected file (${data.length} bytes, sha256 ${sha256(data)})`)
  }
  mkdirSync(dirname(target), { recursive: true })
  // Written under another name first, so a download cut short never leaves a broken model behind.
  const partial = `${target}.partial`
  writeFileSync(partial, data)
  rmSync(target, { force: true })
  renameSync(partial, target)
  return true
}

for (const model of MODELS) {
  const folder = join(root, 'resources', 'models', model.folder)
  try {
    let fetched = 0
    for (const file of model.files) if (await fetchFile(model, file)) fetched++
    writeFileSync(join(folder, 'NOTICE.txt'), model.notice(model))
    for (const name of model.licences ?? []) copyFileSync(join(root, 'scripts', 'licences', name), join(folder, name))
    if (fetched) console.log(`Fetched the ${model.what} (${fetched} file${fetched === 1 ? '' : 's'}) into resources/models/${model.folder}.`)
  } catch (err) {
    const message = `The ${model.what} could not be fetched: ${err.message}`
    if (!optional) {
      console.error(message)
      process.exit(1)
    }
    console.warn(`${message}\n${model.without} until "node scripts/fetch-model.mjs" succeeds.`)
  }
}
