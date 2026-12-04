/**
 * Dense embeddings over any OpenAI-compatible `/embeddings` API, the same
 * contract as web-rag-folio: NVIDIA, OpenAI, Gemini (OpenAI-compatible
 * endpoint), Voyage, Ollama, vLLM, a LiteLLM gateway…
 *
 *   EMBED_BASE_URL   e.g. https://api.openai.com/v1
 *   EMBED_API_KEY    the key (Ollama accepts any non-empty value)
 *   EMBED_MODEL      e.g. text-embedding-3-small
 *   EMBED_DIM        optional; sent as `dimensions` when set
 *   EMBED_INPUT_TYPE true for asymmetric models (NVIDIA): sends input_type=query|passage
 *
 * Without EMBED_API_KEY the BUILT-IN embedder is used: a small multilingual
 * model (multilingual-e5-small, 384 dims, Portuguese included) that runs inside
 * this process on the CPU. No key, no extra service: it is downloaded once
 * (~130 MB) into PRESS_DATA_DIR/models on first start and cached.
 *
 *   EMBED_PROVIDER     auto (default: api if EMBED_API_KEY, else local) | local | api | off
 *   EMBED_LOCAL_MODEL  Hugging Face ONNX model id (default Xenova/multilingual-e5-small)
 *   EMBED_MODELS_DIR   where models are cached (default PRESS_DATA_DIR/models)
 *
 * Changing the model or the dimension needs a reindex (Studio → Conhecimento).
 *
 * @module
 */

const BATCH = 64
const RETRIES = 3
const RETRY_STATUS = new Set([429, 500, 502, 503, 504])
const QUERY_CACHE = 512

export class ApiEmbedder {
  /**
   * @param {{ baseURL: string, apiKey: string, model: string, dim?: number, inputType?: boolean, fetch?: typeof fetch, sleep?: (ms: number) => Promise<void> }} o
   */
  constructor(o) {
    this.url = String(o.baseURL).replace(/\/+$/, '') + '/embeddings'
    this.apiKey = o.apiKey
    this.model = o.model
    this.dim = o.dim || undefined
    this.inputType = !!o.inputType
    this.fetch = o.fetch ?? fetch
    this.sleep = o.sleep ?? (ms => new Promise(r => setTimeout(r, ms)))
    /** @type {Map<string, number[]>} */
    this.queries = new Map()
  }

  /** Stable id stored next to every vector: a different id means "re-embed". */
  get id() { return `${this.model}${this.dim ? `@${this.dim}` : ''}` }

  async #embed(texts, kind) {
    const out = []
    for (let i = 0; i < texts.length; i += BATCH) {
      const body = { model: this.model, input: texts.slice(i, i + BATCH) }
      if (this.dim) body.dimensions = this.dim
      if (this.inputType) body.input_type = kind
      let res
      for (let attempt = 0; ; attempt++) {
        res = await this.fetch(this.url, {
          method: 'POST',
          headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(30_000),
        })
        if (!RETRY_STATUS.has(res.status) || attempt >= RETRIES) break
        const after = Number(res.headers?.get?.('retry-after'))
        await this.sleep(Math.min(20_000, Number.isFinite(after) && after > 0 ? after * 1000 : 2000 * 2 ** attempt))
      }
      if (!res.ok) throw new Error(`embeddings HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
      const data = (await res.json()).data ?? []
      out.push(...data.sort((a, b) => a.index - b.index).map(d => d.embedding.map(Number)))
    }
    return out
  }

  embedDocuments(texts) { return texts.length ? this.#embed(texts, 'passage') : Promise.resolve([]) }

  /** Query vectors are memoised: a repeated question costs nothing. */
  async embedQuery(text) {
    const hit = this.queries.get(text)
    if (hit) { this.queries.delete(text); this.queries.set(text, hit); return hit }
    const [v] = await this.#embed([text], 'query')
    this.queries.set(text, v)
    if (this.queries.size > QUERY_CACHE) this.queries.delete(this.queries.keys().next().value)
    return v
  }
}

export const LOCAL_MODEL = 'Xenova/multilingual-e5-small'

/**
 * In-process embeddings with transformers.js (ONNX runtime, CPU). The model is
 * loaded lazily and shared; `warm()` starts the download at boot so the first
 * document saved does not wait for it. E5 models expect `query: ` / `passage: `
 * prefixes, which are added here.
 */
export class LocalEmbedder {
  /** @param {{ model?: string, cacheDir?: string, logger?: any, load?: (model: string, cacheDir?: string) => Promise<(texts: string[]) => Promise<number[][]>> }} [o] */
  constructor(o = {}) {
    this.model = o.model || LOCAL_MODEL
    this.cacheDir = o.cacheDir
    this.logger = o.logger
    this.load = o.load ?? loadTransformers
    this.prefix = /e5/i.test(this.model)
    /** @type {Promise<(texts: string[]) => Promise<number[][]>> | undefined} */
    this.ready = undefined
    /** @type {Map<string, number[]>} */
    this.queries = new Map()
    /** @type {'idle' | 'loading' | 'ready' | 'error'} */
    this.state = 'idle'
    this.error = undefined
  }

  get id() { return `local:${this.model}` }
  get builtIn() { return true }

  warm() {
    if (!this.ready) {
      const t0 = Date.now()
      this.state = 'loading'
      this.ready = this.load(this.model, this.cacheDir).then(fn => {
        this.state = 'ready'; this.error = undefined
        this.logger?.info?.('press: built-in embeddings ready (%s, %d ms)', this.model, Date.now() - t0)
        return fn
      }, e => { this.ready = undefined; this.state = 'error'; this.error = String(e?.message ?? e).slice(0, 200); throw e })
    }
    return this.ready
  }

  async #embed(texts, kind) {
    const fn = await this.warm()
    const out = []
    for (let i = 0; i < texts.length; i += 16) {
      out.push(...await fn(texts.slice(i, i + 16).map(t => (this.prefix ? `${kind}: ${t}` : t))))
    }
    return out
  }

  embedDocuments(texts) { return texts.length ? this.#embed(texts, 'passage') : Promise.resolve([]) }

  async embedQuery(text) {
    const hit = this.queries.get(text)
    if (hit) { this.queries.delete(text); this.queries.set(text, hit); return hit }
    const [v] = await this.#embed([text], 'query')
    this.queries.set(text, v)
    if (this.queries.size > QUERY_CACHE) this.queries.delete(this.queries.keys().next().value)
    return v
  }
}

async function loadTransformers(model, cacheDir) {
  const { pipeline, env } = await import('@huggingface/transformers')
  if (cacheDir) env.cacheDir = cacheDir
  const fe = await pipeline('feature-extraction', model, { dtype: 'q8' })
  return async texts => (await fe(texts, { pooling: 'mean', normalize: true })).tolist()
}

/** @returns {ApiEmbedder | LocalEmbedder | undefined} */
export function embedderFromEnv(env = process.env, { logger } = {}) {
  const mode = String(env.EMBED_PROVIDER || 'auto').toLowerCase()
  if (/^(off|none|false|0)$/.test(mode)) return undefined
  const apiKey = env.EMBED_API_KEY
  if (mode === 'local' || (mode === 'auto' && !apiKey)) {
    return new LocalEmbedder({
      model: env.EMBED_LOCAL_MODEL || undefined,
      cacheDir: env.EMBED_MODELS_DIR || `${env.PRESS_DATA_DIR || 'data'}/models`,
      logger,
    })
  }
  if (!apiKey) return undefined
  return new ApiEmbedder({
    baseURL: env.EMBED_BASE_URL || 'https://api.openai.com/v1',
    apiKey,
    model: env.EMBED_MODEL || 'text-embedding-3-small',
    dim: Number(env.EMBED_DIM) || undefined,
    inputType: /^(1|true|yes)$/i.test(env.EMBED_INPUT_TYPE ?? ''),
  })
}

export function cosine(a, b) {
  let dot = 0, na = 0, nb = 0
  for (let i = 0; i < Math.min(a.length, b.length); i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i] }
  return na && nb ? dot / Math.sqrt(na * nb) : 0
}
