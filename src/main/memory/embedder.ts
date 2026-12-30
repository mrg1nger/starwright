import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { Tokenizer } from '@huggingface/tokenizers'

// Turns a text into a vector that stands for what it means, so "how do I put it
// online" lands next to a fact about deploying. A small language model (gte-small,
// 34 MB, fetched by scripts/fetch-model.mjs) does it on this computer through the
// ONNX runtime: nothing is sent anywhere. No Electron imports, so the tests use it as is.

/** Saved with every vector. Another model or revision gets another name, and every vector is made again. */
export const EMBEDDING_MODEL = 'gte-small-q8@5927d17'

export interface Embedder {
  /** Names what makes the vectors (EMBEDDING_MODEL for the real one). */
  model: string
  /** The text's vector, of length 1. */
  embed(text: string): Promise<Float32Array>
  /** Gives its memory back (it can't be used after). */
  close?(): Promise<void>
}

/** The model reads this many word pieces at most (about 2,000 letters); the rest of a long text is left out. */
const MAX_TOKENS = 512
const MAX_CHARS = 6000

/** A model other than the search model (the request size model): its name, its file and the words it wants in front of a text. */
export interface EmbedderFiles {
  model: string
  file: string
  prefix: string
}

const SEARCH_MODEL: EmbedderFiles = { model: EMBEDDING_MODEL, file: 'model_quantized.onnx', prefix: '' }

/** Scaled to length 1. */
function unit(v: Float32Array): Float32Array {
  let length = 0
  for (const x of v) length += x * x
  length = Math.sqrt(length) || 1
  return v.map((x) => x / length)
}

export async function loadEmbedder(folder: string, files: EmbedderFiles = SEARCH_MODEL): Promise<Embedder> {
  const modelFile = join(folder, 'onnx', files.file)
  if (!existsSync(modelFile)) throw new Error(`the model is not in ${folder}`)
  const json = (name: string): object => JSON.parse(readFileSync(join(folder, name), 'utf8')) as object
  const tokenizer = new Tokenizer(json('tokenizer.json'), json('tokenizer_config.json'))
  // Loaded here and not at the top of the file: on a computer the runtime can't run on,
  // only search by meaning is lost.
  const loaded = await import('onnxruntime-node')
  const ort = ((loaded as { default?: unknown }).default ?? loaded) as typeof import('onnxruntime-node')
  // Two threads: making vectors in the background must not slow the rest of the computer.
  // A model with its weights in a second file has to be opened by its path, so it finds them.
  const source = existsSync(`${modelFile}_data`) ? modelFile : readFileSync(modelFile)
  const options = { intraOpNumThreads: 2, interOpNumThreads: 1 }
  const session = await (typeof source === 'string' ? ort.InferenceSession.create(source, options) : ort.InferenceSession.create(source, options))
  const int64 = (values: number[]): InstanceType<typeof ort.Tensor> =>
    new ort.Tensor('int64', BigInt64Array.from(values.map(BigInt)), [1, values.length])

  async function one(text: string): Promise<Float32Array> {
    let ids = tokenizer.encode(files.prefix + text.slice(0, MAX_CHARS)).ids
    // Too long: keep the start, and the closing mark the model expects.
    if (ids.length > MAX_TOKENS) ids = [...ids.slice(0, MAX_TOKENS - 1), ids[ids.length - 1]]
    const feeds: Record<string, InstanceType<typeof ort.Tensor>> = { input_ids: int64(ids), attention_mask: int64(ids.map(() => 1)) }
    if (session.inputNames.includes('token_type_ids')) feeds.token_type_ids = int64(ids.map(() => 0))
    const all = await session.run(feeds)
    if (all.sentence_embedding) return unit(all.sentence_embedding.data as Float32Array)
    const out = all[session.outputNames[0]]
    const [, tokens, width] = out.dims
    const data = out.data as Float32Array
    // The text's vector is the average of its word pieces' vectors, scaled to length 1.
    const v = new Float32Array(width)
    for (let t = 0; t < tokens; t++) for (let i = 0; i < width; i++) v[i] += data[t * width + i] / tokens
    return unit(v)
  }

  // One text at a time, in the order asked.
  let last: Promise<unknown> = Promise.resolve()
  return {
    model: files.model,
    embed(text) {
      const next = last.then(() => one(text))
      last = next.catch(() => undefined)
      return next
    },
    async close() {
      await last
      await session.release()
    }
  }
}
