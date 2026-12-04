/**
 * Retrieval evals with drift detection, on top of the `retrieval-eval` library.
 *
 * Every knowledge chunk carries a content-addressed id (`c1:…`, see
 * {@link chunkIdentity}): it is derived from the document, its revision, the
 * chunk's position, its text and the chunker settings. A relevance label
 * ("for this question, this chunk is relevant") stores that id plus a hash of
 * the text a person read. When a collection is re-chunked or a document is
 * edited, ids move while labels stay: {@link checkRetrieval} first classifies
 * every label against the live corpus (VALID, RE_ANCHORABLE, MERGED, SPLIT,
 * ORPHANED), re-anchors the recoverable ones when asked, and only then scores
 * the retriever. A score over drifted labels is never reported as a pass.
 *
 * Judgments are JSONL, one label per line, in the retrieval-eval format:
 * `{ query_id, query, doc_uri, chunk_id, text_sha, chunk_text, relevance, stratum? }`.
 *
 * @module
 */

import { chunkPieces, contentHash } from './ingest.js'
import { buildReport, chunkId, drift, evaluateGates, fix, parseGate, parseJudgments, serializeJudgments, textSha, validate, worseStatus } from 'retrieval-eval'

/**
 * Version of `chunkText` (ingest.js). Bump it when the splitting rules change,
 * so every label made against the old chunker shows up as drift.
 */
export const CHUNKER_VERSION = 'press-md/1'

/** The chunker settings of a collection, as one string: part of every chunk id. */
export const chunkerFingerprint = col => `${CHUNKER_VERSION}/${col.chunkSize}/${col.chunkOverlap}`

/**
 * A document's stable address: its URL when it came from one, else the
 * collection and title (the same key blueprints use to update a document).
 */
export const docUri = ({ url, collectionSlug, title }) => url || `kb:${collectionSlug}/${title}`

/**
 * Identity of one stored chunk.
 * @param {{ docUri: string, revision: string, ordinal: number, text: string, chunker: string }} c
 * @returns {{ chunkId: string, textSha: string }}
 */
export function chunkIdentity({ docUri: uri, revision, ordinal, text, chunker }) {
  return { chunkId: chunkId({ docUri: uri, docRevision: revision, ordinal, text, chunkerFingerprint: chunker }), textSha: textSha(text) }
}

/** A document's revision: its content, not its chunking (that is the chunker fingerprint). */
export const docRevision = (title, text) => contentHash(`${title}\n${text}`)

/**
 * Identity of chunk `ix` of a stored document, exactly as the knowledge store writes it.
 * @param {{ slug: string, chunkSize: number, chunkOverlap: number }} col
 * @param {{ title: string, text: string, url?: string | null }} doc
 */
export function storedChunkIdentity(col, { title, text, url }, ix, body) {
  const uri = docUri({ url, collectionSlug: col.slug, title })
  return { ...chunkIdentity({ docUri: uri, revision: docRevision(title, text), ordinal: ix, text: body, chunker: chunkerFingerprint(col) }), docUri: uri }
}

/** Default chunk settings of a collection (pgvector.js and blueprints.js agree on these). */
export const DEFAULT_CHUNKING = Object.freeze({ chunkSize: 900, chunkOverlap: 120 })

/**
 * Corpus chunks carry `text` = the chunk's body (without the carried heading) for the
 * substring matching of MERGED and SPLIT, and `text_sha` = the hash of the stored text
 * for exact re-anchoring. Labels carry the same pair, so both sides compare alike.
 */

/**
 * The corpus a blueprint's knowledge becomes once imported, computed without a
 * database: the same chunker, the same ids. Lets a repository check its committed
 * labels against its committed knowledge in CI.
 */
export function blueprintCorpus(bp) {
  const cols = new Map([['geral', { slug: 'geral', ...DEFAULT_CHUNKING }]])
  for (const c of bp?.collections ?? []) cols.set(c.slug, { slug: c.slug, chunkSize: c.chunk_size ?? DEFAULT_CHUNKING.chunkSize, chunkOverlap: c.chunk_overlap ?? DEFAULT_CHUNKING.chunkOverlap })
  const chunks = []
  for (const d of bp?.knowledge ?? []) {
    if (!d?.title || !d?.text) continue
    const col = cols.get(typeof d.collection === 'string' && d.collection ? d.collection : 'geral') ?? { slug: d.collection, ...DEFAULT_CHUNKING }
    const doc = { title: String(d.title).trim().slice(0, 300), text: String(d.text), url: d.url ?? null }
    chunkPieces(doc.text, { size: col.chunkSize, overlap: col.chunkOverlap }).forEach((piece, ix) => {
      const id = storedChunkIdentity(col, doc, ix, piece.text)
      chunks.push({ chunk_id: id.chunkId, doc_uri: id.docUri, doc_revision: docRevision(doc.title, doc.text), ordinal: ix, text: piece.body, text_sha: id.textSha })
    })
  }
  const used = [...new Set(chunks.map(c => c.doc_uri.startsWith('kb:') ? c.doc_uri.slice(3).split('/')[0] : null))]
  const fingerprints = [...cols.values()].filter(c => used.includes(c.slug)).map(c => `${c.slug}=${chunkerFingerprint(c)}`).sort()
  return { corpus_fingerprint: fingerprints.join(';') || null, chunks }
}

/** Parse a judgments file. Throws with the line of the first bad record. */
export const readJudgments = content => parseJudgments(String(content ?? ''), 'judgments')

/** JSONL for a judgments array, stable key order. */
export const writeJudgments = judgments => serializeJudgments(judgments)

/**
 * Judgment candidates for people to label: for each query, the top `k` live
 * chunks with their text and ids, `relevance: 0` until someone sets it.
 * @param {{ search: (q: string, k: number) => Promise<any[]> }} retriever
 * @param {{ id?: string, query: string, stratum?: string }[]} queries
 */
export async function labelCandidates(retriever, queries, { k = 5, labeledBy = 'human:reviewer', fingerprint, corpus } = {}) {
  const live = new Map((corpus?.chunks ?? []).map(c => [c.chunk_id, c]))
  const out = []
  let n = 0
  for (const q of queries) {
    const query = String(q.query ?? '').trim()
    if (!query) continue
    const id = String(q.id ?? `q${String(++n).padStart(3, '0')}`)
    for (const hit of await retriever.search(query, k)) {
      if (!hit.chunkId) continue
      out.push({
        query_id: id, query, doc_uri: hit.docUri, chunk_id: hit.chunkId, text_sha: live.get(hit.chunkId)?.text_sha ?? textSha(hit.text), chunk_text: live.get(hit.chunkId)?.text ?? hit.text, relevance: 0,
        ...(fingerprint ? { corpus_fingerprint: fingerprint } : {}), labeled_by: labeledBy, ...(q.stratum ? { stratum: String(q.stratum) } : {}),
      })
    }
  }
  return out
}

/**
 * Run each judged query through the retriever and return a retrieval-eval run.
 * @param {{ search: (q: string, k: number) => Promise<any[]> }} retriever
 */
export async function runQueries(retriever, judgments, { k = 10 } = {}) {
  const queries = new Map()
  for (const j of judgments) if (j.query && !queries.has(j.query_id)) queries.set(j.query_id, j.query)
  const run = []
  for (const [id, query] of queries) {
    const hits = await retriever.search(query, k)
    run.push({ query_id: id, ranking: hits.map(h => h.chunkId ?? h.docUri).filter(Boolean) })
  }
  return run
}

/**
 * After a merge, labels of one query that pointed at neighbouring chunks point
 * at the same bigger chunk. Keep one label per (query, chunk), with the highest
 * relevance: the bigger chunk contains the text someone judged relevant.
 */
function collapse(judgments) {
  const best = new Map()
  for (const j of judgments) {
    const key = `${j.query_id}\u0000${j.chunk_id ?? j.doc_uri}`
    const cur = best.get(key)
    if (!cur || j.relevance > cur.relevance) best.set(key, j)
  }
  return judgments.filter(j => best.get(`${j.query_id}\u0000${j.chunk_id ?? j.doc_uri}`) === j)
}

/**
 * Drift first, then the score.
 *
 * @param {object} o
 * @param {any[]} o.judgments parsed judgments
 * @param {{ corpus_fingerprint?: string, chunks: any[] }} o.corpus the live corpus (`KnowledgeService.corpus`)
 * @param {{ search: (q: string, k: number) => Promise<any[]> }} [o.retriever] omit to check drift only
 * @param {number} [o.k] cutoff for every metric
 * @param {string[]} [o.gates] retrieval-eval gate expressions (`recall@5:0.8`, `worst-stratum:recall@5:0.7`, `recall@5:-0.02`)
 * @param {any} [o.baseline] an earlier report, for delta gates
 * @param {boolean} [o.fix] re-anchor RE_ANCHORABLE and MERGED labels before scoring
 * @param {number} [o.maxDrift] share of labels allowed to be off before the verdict is FAIL (default 0)
 * @returns {Promise<{ status: 'PASS'|'FAIL'|'INDETERMINATE', reasons: string[], drift: any, judgments: any[], reanchored: number, needsReview: any[], report?: any, gates: any[], issues: any[] }>}
 */
export async function checkRetrieval({ judgments, corpus, retriever, k = 5, gates = [], baseline, fix: repair = false, maxDrift = 0 }) {
  const parsedGates = gates.map(g => parseGate(String(g)))
  let labels = judgments
  let result = drift(labels, corpus)
  let reanchored = 0
  let needsReview = result.findings.filter(f => f.status === 'SPLIT' || f.status === 'ORPHANED')
  const before = result.summary
  if (repair) {
    const fixed = fix(labels, result)
    labels = collapse(fixed.judgments)
    reanchored = fixed.reanchored
    needsReview = fixed.needsReview
    result = drift(labels, corpus)
  }
  const issues = validate(labels).issues
  const reasons = []
  let status = 'PASS'
  const off = result.summary.invalid_ratio
  if (off > maxDrift) {
    status = 'FAIL'
    reasons.push(`${Math.round(off * 100)}% dos rótulos não batem com o corpus atual (${result.summary.re_anchorable + result.summary.merged} recuperáveis com --fix, ${result.summary.split + result.summary.orphaned} precisam de revisão)`)
  }
  if (issues.some(i => i.severity === 'error')) { status = 'FAIL'; reasons.push(...issues.filter(i => i.severity === 'error').map(i => i.message)) }
  let report, gateResults = []
  if (retriever) {
    const run = await runQueries(retriever, labels, { k })
    report = buildReport({ judgments: labels, run, corpus, driftResult: result, k })
    if (parsedGates.length) {
      const g = evaluateGates({ report, baseline, gates: parsedGates })
      gateResults = g.results
      report.verdict = { status: worseStatus(report.verdict.status, g.status), reasons: [...report.verdict.reasons, ...g.reasons], gates: g.results }
    }
    // The report's own findings (drift, queries without a run, unsound labels) count too.
    status = worseStatus(status, report.verdict.status)
    for (const r of report.verdict.reasons) if (!reasons.includes(r)) reasons.push(r)
  } else if (parsedGates.length) {
    status = worseStatus(status, 'INDETERMINATE')
    reasons.push('sem busca, nenhum gate foi medido')
  }
  return { status, reasons, drift: { before, after: result.summary, findings: result.findings }, judgments: labels, reanchored, needsReview, report, gates: gateResults, issues }
}
