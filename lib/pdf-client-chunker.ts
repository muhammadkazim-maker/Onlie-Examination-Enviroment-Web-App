"use client";

import {
  enforceStrictQuestionType,
  makeStableOptionId,
  resolveCorrectOptionId,
  sanitizeOptionTexts,
} from "@/lib/exam-grading";
import { generateId } from "@/lib/utils";
import { sanitizeDbString, sanitizeForPostgres } from "@/lib/utils/sanitize-db-text";
import {
  applyDeterministicScenarioRanges,
  findTrailingActiveScenario,
  formatContinuedScenarioHeader,
  normalizeSharedContextFields,
  reconstructPdfPageText,
  type PdfPositionedTextItem,
} from "@/lib/utils/shared-context";
import type { ExamQuestion } from "@/types/exam";

export interface PdfChunkJob {
  id: string;
  mode: "text" | "vision";
  chunkIndex: number;
  chunkText?: string;
  chunkImages?: string[];
}

export interface ChunkParsedItem {
  number?: number;
  type?: "mcq" | "written";
  question: string;
  options: string[];
  correctIndex: number; // -1 when unresolved or written
  correctOptionLetter?: string;
  correctAnswerText?: string;
  answerSource?: "pdf_key" | "ai_solved";
  hasExplicitAnswer?: boolean;
  marks?: number;
  section?: string;
  markingRubric?: string;
  expectedAnswer?: string;
  needsReview?: boolean;
  reviewNotes?: string;
  explanation?: string;
  sharedContext?: string;
  contextTitle?: string;
  contextGroupId?: string;
}

export interface PdfExtractionProgress {
  percent: number; // 0..100
  stageLabel: string;
  extractedCount: number;
  completedChunks: number;
  totalChunks: number;
  pagesRead: number;
  totalPages: number;
}

const MIN_DIGITAL_PAGE_CHARS = 60;
const TARGET_CHUNK_MIN_CHARS = 5500;
const TARGET_CHUNK_MAX_CHARS = 6800;
const VISION_PAGES_PER_CHUNK = 2;
const PARALLEL_WORKER_CONCURRENCY = 4;
const MAX_CHUNK_RETRIES = 3;

const LETTER_TO_INDEX: Record<string, number> = {
  a: 0,
  b: 1,
  c: 2,
  d: 3,
  e: 4,
  f: 5,
};

/**
 * Parses trailing Answer Key sections (e.g., "Answer Key", "Answers", "Solutions",
 * or dense "1. A  2. C  3. B" tables) into a Map<questionNumber, correctOptionIndex>.
 */
export function parseTrailingAnswerKey(fullText: string): Map<number, number> {
  const answerMap = new Map<number, number>();
  if (!fullText) return answerMap;

  // Locate explicit "Answer Key" / "Answers" header in the latter half of the document,
  // or inspect the trailing 30% of the document for dense key tables.
  const headerRegex =
    /(?:^|\n)\s*(?:answer\s*key|answers\s*key|correct\s*answers|solutions?\s*key|answers)\s*[:\-]?\s*(?:\n|$)/gi;
  let lastHeaderMatchIndex = -1;
  let match: RegExpExecArray | null = null;
  while ((match = headerRegex.exec(fullText)) !== null) {
    if (match.index >= fullText.length * 0.25) {
      lastHeaderMatchIndex = match.index;
    }
  }

  const candidateRegion =
    lastHeaderMatchIndex >= 0
      ? fullText.slice(lastHeaderMatchIndex)
      : fullText.slice(Math.floor(fullText.length * 0.75));

  // Match patterns like "1. A", "1) (B)", "Q12: c", "15 - D"
  const pairRegex =
    /(?:^|[\s,;|\n])(?:Q\.?\s*)?(\d{1,4})\s*[\.\)\:\-]\s*\(?([A-Fa-f])\)?(?=$|[\s,;|\n\.])/g;
  const tempMatches: Array<{ qNum: number; optIdx: number }> = [];

  let pairMatch: RegExpExecArray | null = null;
  while ((pairMatch = pairRegex.exec(candidateRegion)) !== null) {
    const qNum = Number.parseInt(pairMatch[1], 10);
    const letter = pairMatch[2].toLowerCase();
    const optIdx = LETTER_TO_INDEX[letter];
    if (
      Number.isInteger(qNum) &&
      qNum >= 1 &&
      qNum <= 5000 &&
      typeof optIdx === "number"
    ) {
      tempMatches.push({ qNum, optIdx });
    }
  }

  // Only treat as an Answer Key table if either an explicit header was found
  // or at least 5 compact number->letter pairs were found in the trailing section.
  if (lastHeaderMatchIndex >= 0 || tempMatches.length >= 5) {
    for (const item of tempMatches) {
      answerMap.set(item.qNum, item.optIdx);
    }
  }

  return answerMap;
}

/**
 * Splits digital text strictly at question number boundaries (`/\n(?=\s*(?:Q\.?\s*)?\d+[\.\)\:])/`)
 * into compact chunks of ~5,500-7,000 characters so no question is ever cut in half.
 */
export function splitTextAtQuestionBoundaries(
  fullText: string,
  minChars: number = TARGET_CHUNK_MIN_CHARS,
  maxChars: number = TARGET_CHUNK_MAX_CHARS
): string[] {
  const cleaned = fullText.replace(/\r\n/g, "\n").trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxChars) return [cleaned];

  // Split at question boundaries while keeping the delimiter attached to the start of each block
  const blocks = cleaned
    .split(/\n(?=\s*(?:Q\.?\s*|Question\s*)?\d{1,4}[\.\)\:]\s+)/i)
    .map((b) => b.trim())
    .filter(Boolean);

  // Fallback if PDF uses unnumbered paragraphs
  const segments =
    blocks.length > 1
      ? blocks
      : cleaned
          .split(/\n{2,}|\n/)
          .map((b) => b.trim())
          .filter(Boolean);

  const chunks: string[] = [];
  let current = "";

  for (const seg of segments) {
    if (!current) {
      if (seg.length <= maxChars) {
        current = seg;
      } else {
        // Single extra-long segment: split cleanly on line breaks near maxChars
        const lines = seg.split("\n");
        let sub = "";
        for (const line of lines) {
          if (sub && sub.length + line.length + 1 > maxChars) {
            chunks.push(sub.trim());
            sub = line;
          } else {
            sub = sub ? `${sub}\n${line}` : line;
          }
        }
        if (sub.trim()) {
          current = sub.trim();
        }
      }
      continue;
    }

    const combinedLen = current.length + 2 + seg.length;
    if (combinedLen <= maxChars || current.length < minChars * 0.65) {
      current = `${current}\n\n${seg}`;
    } else {
      chunks.push(current.trim());
      current = seg;
    }
  }

  if (current.trim()) {
    chunks.push(current.trim());
  }

  return chunks;
}

/**
 * Bisects a single text chunk in half at the nearest question boundary (or line break)
 * when a chunk times out or truncates.
 */
export function bisectTextChunk(chunkText: string): [string, string] | null {
  const trimmed = chunkText.trim();
  if (trimmed.length < 600) return null;

  const blocks = trimmed
    .split(/\n(?=\s*(?:Q\.?\s*|Question\s*)?\d{1,4}[\.\)\:]\s+)/i)
    .map((b) => b.trim())
    .filter(Boolean);

  if (blocks.length >= 2) {
    const mid = Math.ceil(blocks.length / 2);
    const firstHalf = blocks.slice(0, mid).join("\n\n").trim();
    const secondHalf = blocks.slice(mid).join("\n\n").trim();
    if (firstHalf && secondHalf) {
      return [firstHalf, secondHalf];
    }
  }

  const lines = trimmed
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return null;
  const midLine = Math.ceil(lines.length / 2);
  const firstHalf = lines.slice(0, midLine).join("\n").trim();
  const secondHalf = lines.slice(midLine).join("\n").trim();
  if (!firstHalf || !secondHalf) return null;
  return [firstHalf, secondHalf];
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Upload cancelled by user.", "AbortError"));
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException("Upload cancelled by user.", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function requestSingleChunkParse(params: {
  job: PdfChunkJob;
  totalChunks: number;
  fileName: string;
  signal?: AbortSignal;
}): Promise<{
  examTitle?: string;
  questions: ChunkParsedItem[];
  model?: string;
  truncated?: boolean;
}> {
  const res = await fetch("/api/exams/parse-pdf", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mode: params.job.mode,
      chunkText:
        typeof params.job.chunkText === "string"
          ? sanitizeDbString(params.job.chunkText)
          : undefined,
      chunkImages: params.job.chunkImages,
      chunkIndex: params.job.chunkIndex,
      totalChunks: params.totalChunks,
      fileName: sanitizeDbString(params.fileName),
    }),
    signal: params.signal,
  });

  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    examTitle?: string;
    questions?: ChunkParsedItem[];
    model?: string;
    truncated?: boolean;
  };

  if (!res.ok) {
    const err = new Error(
      data.error || `Chunk ${params.job.chunkIndex + 1} failed (${res.status})`
    ) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  return {
    examTitle: data.examTitle,
    questions: Array.isArray(data.questions) ? data.questions : [],
    model: data.model,
    truncated: Boolean(data.truncated),
  };
}

/**
 * Processes a single chunk with up to 3 exponential backoff retries (1s, 2s, 4s).
 * If a text chunk still times out, fails, or truncates, automatically bisects it
 * into two smaller sub-chunks and processes both so zero questions are ever dropped.
 */
async function processChunkWithAutoBisect(params: {
  job: PdfChunkJob;
  totalChunks: number;
  fileName: string;
  signal?: AbortSignal;
  bisectDepth?: number;
}): Promise<{
  examTitle?: string;
  questions: ChunkParsedItem[];
  model?: string;
}> {
  const { job, totalChunks, fileName, signal, bisectDepth = 0 } = params;
  let lastError: unknown = null;

  for (let attempt = 0; attempt < MAX_CHUNK_RETRIES; attempt += 1) {
    if (signal?.aborted) {
      throw new DOMException("Upload cancelled by user.", "AbortError");
    }

    try {
      const result = await requestSingleChunkParse({
        job,
        totalChunks,
        fileName,
        signal,
      });

      // If the server had to salvage a truncated JSON array and we can split this text chunk, bisect to recover the tail
      if (
        result.truncated &&
        job.mode === "text" &&
        job.chunkText &&
        bisectDepth < 2
      ) {
        const splitPair = bisectTextChunk(job.chunkText);
        if (splitPair) {
          const [leftText, rawRightText] = splitPair;
          const trailingFromLeft = findTrailingActiveScenario(leftText);
          const rightText = trailingFromLeft
            ? `${formatContinuedScenarioHeader(trailingFromLeft)}\n\n${rawRightText}`
            : rawRightText;
          const leftRes = await processChunkWithAutoBisect({
            job: { ...job, id: `${job.id}_L`, chunkText: leftText },
            totalChunks,
            fileName,
            signal,
            bisectDepth: bisectDepth + 1,
          });
          const rightRes = await processChunkWithAutoBisect({
            job: { ...job, id: `${job.id}_R`, chunkText: rightText },
            totalChunks,
            fileName,
            signal,
            bisectDepth: bisectDepth + 1,
          });
          return {
            examTitle: leftRes.examTitle || rightRes.examTitle,
            questions: [...leftRes.questions, ...rightRes.questions],
            model: leftRes.model || rightRes.model,
          };
        }
      }

      return result;
    } catch (err) {
      if (
        err instanceof DOMException &&
        (err.name === "AbortError" || signal?.aborted)
      ) {
        throw err;
      }
      lastError = err;
      const status = (err as { status?: number })?.status;
      // Do not waste retries if GEMINI_API_KEY is missing on server (503 config error)
      const msg = err instanceof Error ? err.message : "";
      if (status === 503 && msg.includes("GEMINI_API_KEY")) {
        throw err;
      }

      const backoffMs = 1000 * Math.pow(2, attempt); // 1s, 2s, 4s
      await sleepWithAbort(backoffMs, signal);
    }
  }

  // Self-Healing Auto-Bisect fallback when a text chunk exhausted retries
  if (job.mode === "text" && job.chunkText && bisectDepth < 2) {
    const splitPair = bisectTextChunk(job.chunkText);
    if (splitPair) {
      const [leftText, rawRightText] = splitPair;
      const trailingFromLeft = findTrailingActiveScenario(leftText);
      const rightText = trailingFromLeft
        ? `${formatContinuedScenarioHeader(trailingFromLeft)}\n\n${rawRightText}`
        : rawRightText;
      const leftRes = await processChunkWithAutoBisect({
        job: { ...job, id: `${job.id}_L`, chunkText: leftText },
        totalChunks,
        fileName,
        signal,
        bisectDepth: bisectDepth + 1,
      });
      const rightRes = await processChunkWithAutoBisect({
        job: { ...job, id: `${job.id}_R`, chunkText: rightText },
        totalChunks,
        fileName,
        signal,
        bisectDepth: bisectDepth + 1,
      });
      return {
        examTitle: leftRes.examTitle || rightRes.examTitle,
        questions: [...leftRes.questions, ...rightRes.questions],
        model: leftRes.model || rightRes.model,
      };
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(`Failed to extract chunk ${job.chunkIndex + 1}.`);
}

/**
 * Deduplicates exact duplicate questions while preserving original order.
 */
export function deduplicateExamQuestions(
  questions: ExamQuestion[]
): ExamQuestion[] {
  const seen = new Set<string>();
  const out: ExamQuestion[] = [];

  for (const q of questions) {
    const normStem = q.text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
    const normOpts = q.options
      .map((o) =>
        o
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, " ")
          .trim()
      )
      .join("|");
    const normCtx = (q.sharedContext ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .slice(0, 80);
    const key = `${normCtx}::${normStem}::${normOpts}`;
    if (!normStem || seen.has(key)) continue;
    seen.add(key);
    out.push(q);
  }

  return out;
}

/**
 * Full client-side PDF extraction & parallel chunked AI pipeline:
 * 1. Dynamically imports `pdfjs-dist` in the browser (never on server).
 * 2. Reads all pages (0% -> 15%), auto-detecting digital text vs scanned vision pages.
 * 3. Parses trailing Answer Key sections if present.
 * 4. Splits text at question boundaries (~5,500-7,000 chars) and processes 4 chunks in parallel (15% -> 95%).
 * 5. Reconciles trailing Answer Keys and deduplicates questions (95% -> 100%).
 */
export async function extractMcqsFromPdfClientChunked(params: {
  file: File;
  signal?: AbortSignal;
  onProgress: (progress: PdfExtractionProgress) => void;
}): Promise<{
  examTitle: string;
  questions: ExamQuestion[];
  model: string;
  totalChunks: number;
  totalPages: number;
  scannedPagesCount: number;
  mcqCount: number;
  writtenCount: number;
  autoSolvedCount: number;
  pdfKeyCount: number;
  needsReviewCount: number;
}> {
  const { file, signal, onProgress } = params;

  onProgress({
    percent: 1,
    stageLabel: "Initializing PDF reader...",
    extractedCount: 0,
    completedChunks: 0,
    totalChunks: 0,
    pagesRead: 0,
    totalPages: 0,
  });

  if (typeof window === "undefined") {
    throw new Error("PDF extraction runs only in the browser.");
  }

  // Layer 1: Install ES2024/ES2025 polyfills (toHex, fromHex, toBase64, Promise.try, URL.parse)
  // on the main thread BEFORE dynamically importing pdfjs-dist.
  const {
    getPolyfilledPdfWorkerBlobUrl,
    installPdfJsPolyfills,
    isPdfWorkerCompatError,
    revokePolyfilledPdfWorkerBlobUrl,
  } = await import("@/lib/utils/pdfjs-polyfills");
  installPdfJsPolyfills();

  // Layer 2: Dynamic client-only import of pdfjs-dist LEGACY build (never touches Cloudflare server bundle)
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const version = pdfjs.version || "6.5.438";
  const legacyWorkerCdnUrl = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${version}/legacy/build/pdf.worker.min.mjs`;

  if (pdfjs.GlobalWorkerOptions) {
    // Wrap the legacy worker universally inside a cached module Blob so the isolated Worker realm
    // also defines Uint8Array.prototype.toHex BEFORE pdf.worker.min.mjs runs.
    const polyfilledWorkerUrl = getPolyfilledPdfWorkerBlobUrl(legacyWorkerCdnUrl);
    pdfjs.GlobalWorkerOptions.workerSrc = polyfilledWorkerUrl ?? legacyWorkerCdnUrl;
  }

  const arrayBuffer = await file.arrayBuffer();
  if (signal?.aborted) {
    throw new DOMException("Upload cancelled by user.", "AbortError");
  }

  const loadPdfDocument = async () => {
    const task = pdfjs.getDocument({
      data: new Uint8Array(arrayBuffer.slice(0)),
    });
    const onAbort = () => {
      void task.destroy().catch(() => {});
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const doc = await task.promise;
      return { task, doc, onAbort };
    } catch (err) {
      signal?.removeEventListener("abort", onAbort);
      void task.destroy().catch(() => {});
      throw err;
    }
  };

  let loadingTask: ReturnType<typeof pdfjs.getDocument>;
  let pdfDoc: Awaited<ReturnType<typeof pdfjs.getDocument>["promise"]>;
  let onAbortLoading: () => void;

  try {
    const loaded = await loadPdfDocument();
    loadingTask = loaded.task;
    pdfDoc = loaded.doc;
    onAbortLoading = loaded.onAbort;
  } catch (workerErr) {
    if (signal?.aborted || !isPdfWorkerCompatError(workerErr)) {
      throw workerErr;
    }

    // Layer 3: Single-attempt fallback to pdfjs-dist v6 fake-worker mode on the polyfilled main thread
    revokePolyfilledPdfWorkerBlobUrl();
    installPdfJsPolyfills();
    const workerModule = (await import(
      /* webpackIgnore: true */ legacyWorkerCdnUrl
    )) as unknown;
    (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = workerModule;
    if (pdfjs.GlobalWorkerOptions) {
      pdfjs.GlobalWorkerOptions.workerPort = null;
    }
    const loadedFallback = await loadPdfDocument();
    loadingTask = loadedFallback.task;
    pdfDoc = loadedFallback.doc;
    onAbortLoading = loadedFallback.onAbort;
  }

  const numPages = pdfDoc.numPages;

  const digitalPageTexts: string[] = [];
  const scannedPageImages: string[] = [];
  let offscreenCanvas: HTMLCanvasElement | null = null;

  try {
    // STEP 1: Read all PDF pages in browser (0% -> 15%)
    for (let pageNum = 1; pageNum <= numPages; pageNum += 1) {
      if (signal?.aborted) {
        throw new DOMException("Upload cancelled by user.", "AbortError");
      }

      const page = await pdfDoc.getPage(pageNum);
      const textContent = await page.getTextContent();

      // Reconstruct lines using Y-baseline clustering so inline superscripts/subscripts
      // (e.g., hᵃ mᵇ vᶜ, 10⁻¹⁵, m/s², H₂O) stay on the SAME line instead of splitting vertically.
      const positionedItems: PdfPositionedTextItem[] = [];
      for (const item of textContent.items) {
        if (!("str" in item)) continue;
        const transform = Array.isArray(item.transform) ? item.transform : null;
        const x =
          transform && typeof transform[4] === "number" ? transform[4] : 0;
        const y =
          transform && typeof transform[5] === "number" ? transform[5] : 0;
        const scaleFont =
          transform &&
          typeof transform[0] === "number" &&
          typeof transform[1] === "number"
            ? Math.hypot(transform[0], transform[1])
            : 0;
        const fallbackHeight =
          "height" in item && typeof item.height === "number"
            ? Math.abs(item.height)
            : 0;
        const fontSize = Math.max(1, scaleFont || fallbackHeight || 10);
        const width =
          "width" in item && typeof item.width === "number" && item.width > 0
            ? item.width
            : undefined;
        positionedItems.push({ str: item.str, x, y, fontSize, width });
      }

      const trimmedPageText = sanitizeDbString(
        reconstructPdfPageText(positionedItems)
      ).trim();
      if (trimmedPageText.length >= MIN_DIGITAL_PAGE_CHARS) {
        digitalPageTexts.push(trimmedPageText);
      } else {
        // Scanned / image-only page: render at scale 1.3 to JPEG quality 0.65
        const viewport = page.getViewport({ scale: 1.3 });
        if (!offscreenCanvas && typeof document !== "undefined") {
          offscreenCanvas = document.createElement("canvas");
        }
        if (offscreenCanvas) {
          offscreenCanvas.width = Math.max(1, Math.floor(viewport.width));
          offscreenCanvas.height = Math.max(1, Math.floor(viewport.height));
          const ctx = offscreenCanvas.getContext("2d");
          if (ctx) {
            await page.render({
              canvasContext: ctx,
              viewport,
              canvas: offscreenCanvas,
            }).promise;
            const jpegDataUrl = offscreenCanvas.toDataURL("image/jpeg", 0.65);
            scannedPageImages.push(jpegDataUrl);
          }
        }
      }

      page.cleanup();

      const readPercent = Math.min(
        15,
        Math.max(1, Math.round((pageNum / Math.max(1, numPages)) * 15))
      );
      onProgress({
        percent: readPercent,
        stageLabel: `Reading PDF pages (${pageNum} / ${numPages})...`,
        extractedCount: 0,
        completedChunks: 0,
        totalChunks: 0,
        pagesRead: pageNum,
        totalPages: numPages,
      });
    }
  } finally {
    signal?.removeEventListener("abort", onAbortLoading);
    if (offscreenCanvas) {
      offscreenCanvas.width = 0;
      offscreenCanvas.height = 0;
      offscreenCanvas = null;
    }
    void pdfDoc.cleanup();
    void loadingTask.destroy().catch(() => {});
  }

  // STEP 2: Detect trailing Answer Key table if present
  const fullDigitalText = digitalPageTexts.join("\n\n");
  const trailingAnswerKeyMap = parseTrailingAnswerKey(fullDigitalText);

  // STEP 3: Build smart question-boundary text chunks + 2-page vision chunks
  // Carry over any active scenario/passage header across chunk boundaries so
  // sub-questions at the start of the next chunk never lose their context.
  const textChunks = splitTextAtQuestionBoundaries(fullDigitalText);
  const jobs: PdfChunkJob[] = [];
  let carriedScenarioHeader: string | null = null;

  for (const rawChunkText of textChunks) {
    const chunkTextWithContext = carriedScenarioHeader
      ? `${carriedScenarioHeader}\n\n${rawChunkText}`
      : rawChunkText;
    jobs.push({
      id: generateId("chunk"),
      mode: "text",
      chunkIndex: jobs.length,
      chunkText: chunkTextWithContext,
    });

    const trailingScenario = findTrailingActiveScenario(chunkTextWithContext);
    carriedScenarioHeader = trailingScenario
      ? formatContinuedScenarioHeader(trailingScenario)
      : null;
  }

  for (
    let i = 0;
    i < scannedPageImages.length;
    i += VISION_PAGES_PER_CHUNK
  ) {
    jobs.push({
      id: generateId("vchunk"),
      mode: "vision",
      chunkIndex: jobs.length,
      chunkImages: scannedPageImages.slice(i, i + VISION_PAGES_PER_CHUNK),
    });
  }

  if (jobs.length === 0) {
    throw new Error(
      "No readable text or scanned pages were found in this PDF."
    );
  }

  const totalChunks = jobs.length;
  const chunkResults: Array<ChunkParsedItem[]> = Array.from(
    { length: totalChunks },
    () => []
  );

  let completedChunks = 0;
  let runningExtractedCount = 0;
  let detectedTitle = "";
  let usedModel = "gemini-4-hydrogen";

  onProgress({
    percent: 16,
    stageLabel: `AI Extracting MCQs — Chunk 0 / ${totalChunks} • 0 MCQs found`,
    extractedCount: 0,
    completedChunks: 0,
    totalChunks,
    pagesRead: numPages,
    totalPages: numPages,
  });

  // STEP 4: Parallel 4-worker queue with auto-bisect retry (15% -> 95%)
  let nextJobCursor = 0;
  const workerCount = Math.min(PARALLEL_WORKER_CONCURRENCY, totalChunks);

  const runWorker = async () => {
    while (nextJobCursor < totalChunks) {
      if (signal?.aborted) {
        throw new DOMException("Upload cancelled by user.", "AbortError");
      }
      const jobIdx = nextJobCursor;
      nextJobCursor += 1;
      const job = jobs[jobIdx];

      const res = await processChunkWithAutoBisect({
        job,
        totalChunks,
        fileName: file.name,
        signal,
      });

      chunkResults[jobIdx] = res.questions;
      if (res.examTitle && !detectedTitle) {
        detectedTitle = res.examTitle;
      }
      if (res.model) {
        usedModel = res.model;
      }

      completedChunks += 1;
      runningExtractedCount += res.questions.length;

      const chunkProgressPct =
        15 +
        Math.round((completedChunks / Math.max(1, totalChunks)) * 80);

      onProgress({
        percent: Math.min(95, chunkProgressPct),
        stageLabel: `AI Extracting MCQs — Chunk ${completedChunks} / ${totalChunks} • ${runningExtractedCount.toLocaleString()} MCQs found`,
        extractedCount: runningExtractedCount,
        completedChunks,
        totalChunks,
        pagesRead: numPages,
        totalPages: numPages,
      });
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  // STEP 5: Finalize, reconcile trailing answer keys, and deduplicate (95% -> 100%)
  onProgress({
    percent: 97,
    stageLabel: "Finalizing & verifying answer keys...",
    extractedCount: runningExtractedCount,
    completedChunks: totalChunks,
    totalChunks,
    pagesRead: numPages,
    totalPages: numPages,
  });

  const mergedRaw: ChunkParsedItem[] = [];
  for (const list of chunkResults) {
    for (const item of list) {
      mergedRaw.push(item);
    }
  }

  const verifiedRaw = fullDigitalText
    ? applyDeterministicScenarioRanges(mergedRaw, fullDigitalText)
    : mergedRaw;

  const normalizedQuestions: ExamQuestion[] = verifiedRaw
    .map((item, idx) => {
      const text = String(item.question ?? "").trim();
      const cleanOptions = sanitizeOptionTexts(item.options).slice(0, 6);
      // Hard structural guardrail: >=2 options -> ALWAYS mcq; <2 options -> ALWAYS written
      const isWritten = enforceStrictQuestionType(cleanOptions) === "written";
      const qId = generateId("q");

      const qNumber =
        typeof item.number === "number" && item.number >= 1
          ? item.number
          : idx + 1;
      const marks =
        typeof item.marks === "number" && Number.isFinite(item.marks) && item.marks > 0
          ? Math.round(item.marks * 100) / 100
          : 1;

      const sharedFields = normalizeSharedContextFields({
        sharedContext: item.sharedContext,
        contextTitle: item.contextTitle,
        contextGroupId: item.contextGroupId,
      });

      if (isWritten) {
        return {
          id: qId,
          type: "written" as const,
          order: idx + 1,
          text,
          options: [],
          optionObjects: [],
          correctOptionIndex: -1,
          correctOptionId: null,
          marks,
          section: item.section ? String(item.section).trim() : undefined,
          markingRubric: item.markingRubric ? String(item.markingRubric).trim() : "",
          expectedAnswer: item.expectedAnswer ? String(item.expectedAnswer).trim() : "",
          reviewStatus: item.needsReview === true ? ("needs_review" as const) : ("verified" as const),
          needsReview: item.needsReview === true,
          reviewNotes: item.needsReview === true && item.reviewNotes ? String(item.reviewNotes).trim() : undefined,
          explanation: item.explanation ? String(item.explanation).trim() : "",
          ...sharedFields,
        };
      }

      const options = cleanOptions;
      const optionObjects = options.map((optText, optIdx) => ({
        id: makeStableOptionId(qId, optIdx),
        text: optText,
      }));

      // Dual-source answer resolution:
      // Priority 1: Explicit PDF trailing answer key OR explicit PDF key marked in chunk
      // Priority 2: Gemini AI-solved answer (via index, letter, or option text fallback)
      const keyOverride = trailingAnswerKeyMap.get(qNumber);
      let resolved = { correctOptionId: null as string | null, correctOptionIndex: -1 };
      let answerSource: "pdf_key" | "ai_solved" | undefined;

      if (
        typeof keyOverride === "number" &&
        keyOverride >= 0 &&
        keyOverride < optionObjects.length
      ) {
        resolved = {
          correctOptionId: optionObjects[keyOverride].id,
          correctOptionIndex: keyOverride,
        };
        answerSource = "pdf_key";
      } else {
        resolved = resolveCorrectOptionId(optionObjects, {
          correctOptionIndex: item.correctIndex,
          correctOptionLetter: item.correctOptionLetter,
          correctAnswerText: item.correctAnswerText,
        });
        if (resolved.correctOptionId) {
          answerSource =
            item.hasExplicitAnswer === true || item.answerSource === "pdf_key"
              ? "pdf_key"
              : "ai_solved";
        }
      }

      const needsReview =
        resolved.correctOptionId === null || item.needsReview === true;
      const reviewNotes =
        needsReview
          ? item.reviewNotes?.trim() ||
            (resolved.correctOptionId === null
              ? "Could not auto-resolve the correct option — please select it."
              : undefined)
          : undefined;

      return {
        id: qId,
        type: "mcq" as const,
        order: idx + 1,
        text,
        options,
        optionObjects,
        correctOptionIndex: resolved.correctOptionIndex,
        correctOptionId: resolved.correctOptionId,
        answerSource,
        needsReview: item.needsReview === true,
        marks,
        section: item.section ? String(item.section).trim() : undefined,
        reviewStatus: needsReview ? ("needs_review" as const) : ("verified" as const),
        reviewNotes,
        explanation: item.explanation ? String(item.explanation).trim() : "",
        ...sharedFields,
      };
    })
    .filter((q) => q.text.length > 0);

  const deduplicated = deduplicateExamQuestions(normalizedQuestions).map(
    (q, idx) => ({ ...q, order: idx + 1 })
  );

  const mcqCount = deduplicated.filter((q) => q.type !== "written").length;
  const writtenCount = deduplicated.filter((q) => q.type === "written").length;
  const autoSolvedCount = deduplicated.filter(
    (q) => q.type !== "written" && q.answerSource === "ai_solved"
  ).length;
  const pdfKeyCount = deduplicated.filter(
    (q) => q.type !== "written" && q.answerSource === "pdf_key"
  ).length;
  const needsReviewCount = deduplicated.filter(
    (q) => q.reviewStatus === "needs_review"
  ).length;

  onProgress({
    percent: 100,
    stageLabel: `Complete — ${deduplicated.length.toLocaleString()} extracted (${mcqCount} MCQ · ${writtenCount} Written)`,
    extractedCount: deduplicated.length,
    completedChunks: totalChunks,
    totalChunks,
    pagesRead: numPages,
    totalPages: numPages,
  });

  return {
    examTitle: sanitizeDbString(
      detectedTitle.trim() || file.name.replace(/\.pdf$/i, "").trim()
    ),
    questions: sanitizeForPostgres(deduplicated),
    model: usedModel,
    totalChunks,
    totalPages: numPages,
    scannedPagesCount: scannedPageImages.length,
    mcqCount,
    writtenCount,
    autoSolvedCount,
    pdfKeyCount,
    needsReviewCount,
  };
}
