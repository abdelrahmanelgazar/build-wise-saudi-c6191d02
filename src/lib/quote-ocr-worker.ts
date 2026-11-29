/**
 * Browser-side Local OCR & PDF Extraction Worker (Private/Offline-First)
 * Uses:
 * - pdfjs-dist for Unicode PDF text-layer row reconstruction & scanned-page canvas rendering
 * - tesseract.js ("ara+eng") with high-DPI upscaling, contrast stretch, and adaptive binarization
 */

export interface OcrProgressEvent {
  stage: "preparing" | "pdf_text" | "ocr" | "parsing";
  pageNumber?: number;
  totalPages?: number;
  progressPct: number;
  message: string;
}

export interface OcrPageResult {
  pageNumber: number;
  text: string;
  confidence: number;
  isScanned: boolean;
}

export interface OcrDocumentResult {
  pages: OcrPageResult[];
  averageConfidence: number;
  usedOcr: boolean;
}

/**
 * Preprocess a canvas for high-accuracy Arabic/English OCR:
 * 1. Upscale low-resolution images toward ~2000px width (300 DPI equivalent)
 * 2. Convert to luminance grayscale & compute 2%-98% contrast stretch
 * 3. Apply soft adaptive threshold / sharpening so shadows fade while dots & decimals stay crisp
 */
export function preprocessCanvasForOcr(source: HTMLCanvasElement): HTMLCanvasElement {
  const targetWidth = source.width < 1800 ? Math.min(2400, Math.max(source.width * 2, 1800)) : source.width;
  const scale = targetWidth / Math.max(1, source.width);
  const w = Math.round(source.width * scale);
  const h = Math.round(source.height * scale);

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return source;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(source, 0, 0, w, h);

  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;
  const totalPixels = w * h;
  const gray = new Uint8Array(totalPixels);
  const hist = new Uint32Array(256);

  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const lum = Math.round(0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!);
    gray[p] = lum;
    hist[lum] = (hist[lum] ?? 0) + 1;
  }

  // 2% - 98% percentile contrast stretch
  const lowTarget = Math.floor(totalPixels * 0.02);
  const highTarget = Math.floor(totalPixels * 0.98);
  let acc = 0;
  let minLum = 0;
  let maxLum = 255;
  for (let v = 0; v < 256; v++) {
    acc += hist[v] ?? 0;
    if (acc >= lowTarget) {
      minLum = v;
      break;
    }
  }
  acc = 0;
  for (let v = 255; v >= 0; v--) {
    acc += hist[v] ?? 0;
    if (acc >= totalPixels - highTarget) {
      maxLum = v;
      break;
    }
  }

  const span = Math.max(20, maxLum - minLum);
  for (let p = 0, i = 0; p < totalPixels; p++, i += 4) {
    const stretched = Math.max(0, Math.min(255, Math.round(((gray[p]! - minLum) * 255) / span)));
    // Soft S-curve contrast boost preserving anti-aliased edges for Arabic glyphs & decimal dots
    const boosted =
      stretched < 115
        ? Math.max(0, Math.round(stretched * 0.72))
        : stretched > 195
          ? 255
          : Math.min(255, Math.round(stretched * 1.12));
    data[i] = boosted;
    data[i + 1] = boosted;
    data[i + 2] = boosted;
    data[i + 3] = 255;
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

function rotateCanvas(source: HTMLCanvasElement, degrees: number): HTMLCanvasElement {
  const rad = (degrees * Math.PI) / 180;
  const swap = degrees === 90 || degrees === 270;
  const out = document.createElement("canvas");
  out.width = swap ? source.height : source.width;
  out.height = swap ? source.width : source.height;
  const ctx = out.getContext("2d");
  if (!ctx) return source;
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate(rad);
  ctx.drawImage(source, -source.width / 2, -source.height / 2);
  return out;
}

async function fileToCanvas(file: File): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("تعذر تحميل الصورة للتحليل"));
      el.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext("2d");
    if (ctx) ctx.drawImage(img, 0, 0);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function recognizeCanvasWithTesseract(
  canvas: HTMLCanvasElement,
  pageNumber: number,
  totalPages: number,
  onProgress?: (ev: OcrProgressEvent) => void,
): Promise<{ text: string; confidence: number }> {
  const { createWorker } = await import("tesseract.js");
  const preprocessed = preprocessCanvasForOcr(canvas);

  const worker = await createWorker("ara+eng", 1, {
    logger: (m: { status?: string; progress?: number }) => {
      if (m.status === "recognizing text" && onProgress) {
        onProgress({
          stage: "ocr",
          pageNumber,
          totalPages,
          progressPct: Math.round((m.progress ?? 0) * 100),
          message: `قراءة النص (OCR عربي/إنجليزي) — صفحة ${pageNumber}/${totalPages} (${Math.round((m.progress ?? 0) * 100)}%)`,
        });
      }
    },
  });

  try {
    // Check orientation if possible, and auto-rotate if sideways/upside-down
    let targetCanvas = preprocessed;
    try {
      const osd = await worker.detect(preprocessed);
      const deg = osd?.data?.orientation_degrees;
      if (deg === 90 || deg === 180 || deg === 270) {
        targetCanvas = rotateCanvas(preprocessed, (360 - deg) % 360);
      }
    } catch {
      // Orientation detection is best-effort; continue with default orientation
    }

    const res = await worker.recognize(targetCanvas);
    return {
      text: res.data.text ?? "",
      confidence: Number(res.data.confidence ?? 0),
    };
  } finally {
    await worker.terminate();
  }
}

export async function runLocalOcrOnImageFile(
  file: File,
  onProgress?: (ev: OcrProgressEvent) => void,
): Promise<OcrDocumentResult> {
  onProgress?.({
    stage: "preparing",
    pageNumber: 1,
    totalPages: 1,
    progressPct: 10,
    message: "تجهيز الصورة وتحسين التباين...",
  });
  const canvas = await fileToCanvas(file);
  const { text, confidence } = await recognizeCanvasWithTesseract(canvas, 1, 1, onProgress);
  return {
    pages: [{ pageNumber: 1, text, confidence, isScanned: true }],
    averageConfidence: confidence,
    usedOcr: true,
  };
}

export async function extractPdfDocumentPages(
  buffer: ArrayBuffer,
  onProgress?: (ev: OcrProgressEvent) => void,
): Promise<OcrDocumentResult> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    "pdfjs-dist/build/pdf.worker.min.mjs",
    import.meta.url,
  ).toString();

  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(buffer) });
  const pdf = await loadingTask.promise;
  const maxPages = Math.min(pdf.numPages, 15);
  const pages: OcrPageResult[] = [];
  let usedOcr = false;

  for (let p = 1; p <= maxPages; p++) {
    onProgress?.({
      stage: "pdf_text",
      pageNumber: p,
      totalPages: maxPages,
      progressPct: Math.round((p / maxPages) * 40),
      message: `فحص طبقة النص في صفحة ${p}/${maxPages}...`,
    });

    const page = await pdf.getPage(p);
    const content = await page.getTextContent();

    // Group text items by Y coordinate to reconstruct table rows accurately
    const rowsByY = new Map<number, Array<{ x: number; str: string }>>();
    for (const item of content.items as Array<{ str?: string; transform?: number[] }>) {
      const str = (item.str ?? "").trim();
      if (!str) continue;
      const x = item.transform?.[4] ?? 0;
      const y = Math.round((item.transform?.[5] ?? 0) / 4) * 4;
      const bucket = rowsByY.get(y) ?? [];
      bucket.push({ x, str });
      rowsByY.set(y, bucket);
    }

    const sortedYs = Array.from(rowsByY.keys()).sort((a, b) => b - a);
    const reconstructedText = sortedYs
      .map((y) => {
        const cols = (rowsByY.get(y) ?? []).sort((a, b) => a.x - b.x);
        return cols.map((c) => c.str).join(" | ");
      })
      .join("\n");

    const meaningfulChars = reconstructedText.replace(/\s+/g, "").length;
    if (meaningfulChars >= 25) {
      pages.push({
        pageNumber: p,
        text: reconstructedText,
        confidence: 98,
        isScanned: false,
      });
    } else {
      // Scanned page without text layer -> render high-DPI canvas & run Tesseract ara+eng
      usedOcr = true;
      const viewport = page.getViewport({ scale: 2.2 });
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const ctx = canvas.getContext("2d");
      if (ctx) {
        await page.render({ canvasContext: ctx, viewport, canvas } as any).promise;
        const ocr = await recognizeCanvasWithTesseract(canvas, p, maxPages, onProgress);
        pages.push({
          pageNumber: p,
          text: ocr.text,
          confidence: ocr.confidence,
          isScanned: true,
        });
      }
    }
  }

  const avgConf =
    pages.length > 0
      ? Number((pages.reduce((s, x) => s + x.confidence, 0) / pages.length).toFixed(1))
      : 0;

  return { pages, averageConfidence: avgConf, usedOcr };
}
