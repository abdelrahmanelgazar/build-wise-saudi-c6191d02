#!/usr/bin/env node
/**
 * Taqdiri Local Supplier Quote Extractor CLI (Stage 1 & 2 of docs/SUPPLIER_QUOTE_IMPORT_AR.md)
 * - Runs 100% locally on user-selected quote files or folder.
 * - Never copies or commits supplier files into Git.
 * - Uses ExcelJS (XLSX), JSZip (DOCX XML tables/paragraphs), pdfjs-dist (PDF text+bbox),
 *   and local Tesseract (ara+eng TSV OCR for JPEG/PNG images).
 * - Outputs a 5-sheet Excel review workbook (العروض، البنود، الشروط، التحذيرات، المصادر)
 *   plus a full JSON evidence bundle.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import ExcelJS from "exceljs";
import JSZip from "jszip";

const DEFAULT_TESSERACT =
  process.env.TESSERACT_PATH ||
  path.join(
    process.env.USERPROFILE || "",
    "AppData",
    "Local",
    "Programs",
    "Tesseract-OCR",
    "tesseract.exe",
  );

function parseArgs(argv) {
  const args = { input: "", output: "", files: [], useOcr: true, all: false };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--input") args.input = argv[++i] || "";
    else if (a === "--output") args.output = argv[++i] || "";
    else if (a === "--file") args.files.push(argv[++i] || "");
    else if (a === "--no-ocr") args.useOcr = false;
    else if (a === "--all") args.all = true;
  }
  return args;
}

function collectFilesRecursive(rootDir, curDir = rootDir, acc = []) {
  for (const entry of fs.readdirSync(curDir, { withFileTypes: true })) {
    const full = path.join(curDir, entry.name);
    if (entry.isDirectory()) collectFilesRecursive(rootDir, full, acc);
    else if (entry.isFile()) acc.push(path.relative(rootDir, full));
  }
  return acc;
}

/**
 * Collapses spaced-out English letters such as "D E S C R I P T I O N" -> "DESCRIPTION".
 */
function collapseSpacedLetters(text) {
  return String(text).replace(/\b(?:[A-Za-z]\s+){2,}[A-Za-z]\b/g, (m) => m.replace(/\s+/g, ""));
}

function sha256Buffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function safeExcelText(val) {
  const s = val === null || val === undefined ? "" : String(val);
  // Prevent untrusted supplier strings starting with formula chars from executing in Excel
  return /^[\t\r\n ]*[=+\-@]/.test(s) ? `'${s}` : s;
}

function normalizeDigits(str) {
  const arabicIndic = "٠١٢٣٤٥٦٧٨٩";
  const easternIndic = "۰۱۲۳۴۵۶۷۸۹";
  return String(str)
    .replace(/[٠-٩]/g, (d) => String(arabicIndic.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String(easternIndic.indexOf(d)));
}

function tryParseNumber(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  const cleaned = normalizeDigits(raw)
    .replace(/SAR|SR|USD|ر\.س|ريال|[^\d.,\-]/gi, "")
    .trim();
  if (!cleaned) return null;
  const noComma = cleaned.replace(/,/g, "");
  const n = Number(noComma);
  return Number.isFinite(n) ? n : null;
}

function colLetters(col1) {
  let n = col1 - 1;
  let s = "";
  while (n >= 0) {
    s = String.fromCharCode((n % 26) + 65) + s;
    n = Math.floor(n / 26) - 1;
  }
  return s;
}

function cellValueText(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") {
    if ("richText" in v && Array.isArray(v.richText)) {
      return v.richText.map((r) => r.text ?? "").join("");
    }
    if ("result" in v && v.result !== undefined && v.result !== null) return String(v.result);
    if ("formula" in v) return `=${v.formula}`;
    if ("text" in v) return String(v.text);
    if (v instanceof Date) return v.toISOString().slice(0, 10);
  }
  return String(v);
}

function cellNumericOrNull(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (v && typeof v === "object" && "result" in v && typeof v.result === "number") return v.result;
  return tryParseNumber(cellValueText(v));
}

function classifyHeaderRole(text) {
  const t = collapseSpacedLetters(normalizeDigits(text)).trim().toLowerCase().replace(/\s+/g, " ");
  if (!t) return null;
  if (/^(item|code|no\.?|sr\.?|#|item no|item code|رقم|كود|م|البند|رقم البند)$/.test(t) || t.includes("رقم البند") || t.includes("item code")) return "code";
  if (t.includes("description") || t.includes("desc") || t.includes("وصف") || t.includes("بيان") || t.includes("منطوق") || t.includes("الأعمال") || t.includes("الاعمال")) return "description";
  if (t === "unit" || t === "uom" || t.includes("وحدة") || t.includes("الوحده")) return "unit";
  if (t.includes("qty") || t.includes("quantity") || t.includes("كمية") || t.includes("الكميه")) return "qty";
  if (t.includes("unit price") || t.includes("unit rate") || t.includes("u/rate") || t.includes("u / rate") || t === "rate" || t === "price" || t.includes("سعر") || t.includes("الفئة") || t.includes("الفئه")) return "unitPrice";
  if (t.includes("discount") || t.includes("خصم")) return "discount";
  if (t.includes("vat") || t.includes("tax") || t.includes("ضريب")) return "vat";
  if (t.includes("total") || t.includes("amount") || t.includes("إجمالي") || t.includes("اجمالي") || t.includes("المبلغ") || t.includes("القيمة")) return "total";
  return null;
}

function isNonItemRow(desc) {
  const t = desc.trim().toLowerCase();
  if (!t) return true;
  return /^(sub\s*total|subtotal|grand\s*total|total|vat|tax|discount|notes?|terms?|conditions?|المجموع|الإجمالي|الاجمالي|الضريبة|ضريبة|الخصم|ملاحظات|الشروط)/.test(t);
}

async function readXlsxQuote(filePath, relPath, docId, buf) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const items = [];
  const terms = [];
  const warnings = [];
  let currency = "";
  let quoteTotal = null;
  let supplierGuess = path.dirname(relPath) !== "." ? path.dirname(relPath) : path.basename(relPath, path.extname(relPath));

  for (const ws of wb.worksheets) {
    let headerRowNo = null;
    let roleMap = {};
    let bestScore = 0;
    const scanLimit = Math.min(ws.rowCount, 30);

    for (let r = 1; r <= scanLimit; r += 1) {
      const row = ws.getRow(r);
      const localMap = {};
      let score = 0;
      row.eachCell({ includeEmpty: false }, (cell, colNo) => {
        const txt = cellValueText(cell.value);
        if (/SAR|ر\.س|ريال/i.test(txt) && !currency) currency = "SAR";
        if (/USD|\$/i.test(txt) && !currency) currency = "USD";
        const role = classifyHeaderRole(txt);
        if (role && !localMap[role]) {
          localMap[role] = colNo;
          score += role === "description" || role === "unitPrice" || role === "qty" ? 2 : 1;
        }
      });
      if (score > bestScore && score >= 3) {
        bestScore = score;
        headerRowNo = r;
        roleMap = localMap;
      }
    }

    if (!headerRowNo || !roleMap.description) {
      warnings.push({
        docId,
        source: relPath,
        location: `${ws.name}`,
        severity: "warning",
        code: "NO_TABLE_HEADER",
        message: `تعذر اكتشاف صف عناوين جدول واضح في الورقة "${ws.name}" — يحتاج مراجعة يدوية.`,
      });
      continue;
    }

    for (let r = headerRowNo + 1; r <= ws.rowCount; r += 1) {
      const row = ws.getRow(r);
      const desc = cellValueText(row.getCell(roleMap.description).value).trim();
      const code = roleMap.code ? cellValueText(row.getCell(roleMap.code).value).trim() : "";
      const unit = roleMap.unit ? cellValueText(row.getCell(roleMap.unit).value).trim() : "";
      const qtyRaw = roleMap.qty ? row.getCell(roleMap.qty).value : null;
      const priceRaw = roleMap.unitPrice ? row.getCell(roleMap.unitPrice).value : null;
      const totalRaw = roleMap.total ? row.getCell(roleMap.total).value : null;

      const qty = qtyRaw !== null ? cellNumericOrNull(qtyRaw) : null;
      const unitPrice = priceRaw !== null ? cellNumericOrNull(priceRaw) : null;
      const statedTotal = totalRaw !== null ? cellNumericOrNull(totalRaw) : null;

      if (!desc && qty === null && unitPrice === null && statedTotal === null) continue;

      if (isNonItemRow(desc)) {
        if (statedTotal !== null && /total|الإجمالي|الاجمالي|المجموع/i.test(desc)) {
          quoteTotal = statedTotal;
        }
        terms.push({
          docId,
          source: relPath,
          location: `${ws.name}!R${r}`,
          text: `${desc} ${statedTotal ?? ""}`.trim(),
        });
        continue;
      }

      if (qty === null && unitPrice === null && statedTotal === null) {
        continue;
      }

      const computedTotal =
        qty !== null && unitPrice !== null ? Math.round((qty * unitPrice + Number.EPSILON) * 100) / 100 : null;
      const variance =
        computedTotal !== null && statedTotal !== null
          ? Math.round((statedTotal - computedTotal + Number.EPSILON) * 100) / 100
          : null;

      let status = "ready";
      if (qty === null) status = "missing_qty";
      else if (unitPrice === null) status = "missing_price";
      else if (variance !== null && Math.abs(variance) > 0.05) {
        status = "variance_review";
        warnings.push({
          docId,
          source: relPath,
          location: `${ws.name}!${colLetters(roleMap.total || 1)}${r}`,
          severity: "warning",
          code: "ARITHMETIC_VARIANCE",
          message: `فارق حسابي في البند (${code || desc.slice(0, 30)}): المذكور ${statedTotal} مقابل المحسوب ${computedTotal} (فرق ${variance}).`,
        });
      }

      const evidenceRef = `${ws.name}!${colLetters(roleMap.description)}${r}`;
      const priceEvidence = roleMap.unitPrice ? `${ws.name}!${colLetters(roleMap.unitPrice)}${r}` : "";
      items.push({
        docId,
        source: relPath,
        supplier: supplierGuess,
        code,
        description: desc,
        unit,
        qty,
        unitPrice,
        statedTotal,
        computedTotal,
        variance,
        currency: currency || "SAR",
        method: "excel_cell",
        evidence: priceEvidence ? `${evidenceRef} | سعر: ${priceEvidence}` : evidenceRef,
        status,
      });
    }
  }

  return {
    docClass: items.length > 0 ? "commercial_quote" : "unclassified",
    readerMethod: "exceljs",
    pageOrSheetCount: wb.worksheets.length,
    supplier: supplierGuess,
    currency: currency || "SAR",
    quoteTotal,
    items,
    terms,
    warnings,
  };
}

function decodeXmlEntities(s) {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function extractXmlText(xml) {
  return decodeXmlEntities(
    xml
      .replace(/<\/w:p>/g, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/[ \t]+/g, " "),
  ).trim();
}

async function readDocxQuote(filePath, relPath, docId, buf) {
  const zip = await JSZip.loadAsync(buf);
  const docXml = await zip.file("word/document.xml")?.async("string");
  if (!docXml) {
    return {
      docClass: "unclassified",
      readerMethod: "docx_xml",
      pageOrSheetCount: 0,
      supplier: path.basename(relPath, ".docx"),
      currency: "SAR",
      quoteTotal: null,
      items: [],
      terms: [],
      warnings: [{ docId, source: relPath, location: "word/document.xml", severity: "error", code: "EMPTY_DOCX", message: "لم يُعثر على محتوى document.xml." }],
    };
  }

  const items = [];
  const terms = [];
  const warnings = [];
  const tables = docXml.match(/<w:tbl[\s\S]*?<\/w:tbl>/g) || [];
  let rowGlobal = 0;

  tables.forEach((tblXml, tIdx) => {
    const trs = tblXml.match(/<w:tr[\s\S]*?<\/w:tr>/g) || [];
    let roleMap = {};
    trs.forEach((trXml, rIdx) => {
      rowGlobal += 1;
      const tcs = trXml.match(/<w:tc[\s\S]*?<\/w:tc>/g) || [];
      const cells = tcs.map((tc) => extractXmlText(tc));
      const nonEmpty = cells.filter(Boolean);
      if (nonEmpty.length === 0) return;

      if (rIdx === 0) {
        cells.forEach((txt, cIdx) => {
          const role = classifyHeaderRole(txt);
          if (role && roleMap[role] === undefined) roleMap[role] = cIdx;
        });
        if (Object.keys(roleMap).length >= 2) return;
      }

      const desc = roleMap.description !== undefined ? cells[roleMap.description] || "" : nonEmpty[0] || "";
      const qty = roleMap.qty !== undefined ? tryParseNumber(cells[roleMap.qty]) : null;
      const unitPrice = roleMap.unitPrice !== undefined ? tryParseNumber(cells[roleMap.unitPrice]) : null;
      const statedTotal = roleMap.total !== undefined ? tryParseNumber(cells[roleMap.total]) : null;
      const unit = roleMap.unit !== undefined ? cells[roleMap.unit] || "" : "";
      const code = roleMap.code !== undefined ? cells[roleMap.code] || "" : String(rIdx);

      if (qty === null && unitPrice === null && statedTotal === null) {
        terms.push({ docId, source: relPath, location: `Table ${tIdx + 1} Row ${rIdx + 1}`, text: nonEmpty.join(" | ") });
      } else {
        const computedTotal = qty !== null && unitPrice !== null ? Math.round((qty * unitPrice + Number.EPSILON) * 100) / 100 : null;
        items.push({
          docId,
          source: relPath,
          supplier: path.basename(relPath, ".docx"),
          code,
          description: desc || nonEmpty.join(" | "),
          unit,
          qty,
          unitPrice,
          statedTotal,
          computedTotal,
          variance: computedTotal !== null && statedTotal !== null ? Math.round((statedTotal - computedTotal) * 100) / 100 : null,
          currency: "SAR",
          method: "docx_table",
          evidence: `Table ${tIdx + 1}, Row ${rIdx + 1}`,
          status: unitPrice === null ? "missing_price" : qty === null ? "missing_qty" : "ready",
        });
      }
    });
  });

  // Fallback: extract Arabic prose item+price blocks (e.g. "G-1 ..." followed by "(سعر المتر 50 ريال)")
  if (items.length === 0) {
    const paraMatches = docXml.match(/<w:p[\s\S]*?<\/w:p>/g) || [];
    const paras = paraMatches.map((p, idx) => ({ idx: idx + 1, text: extractXmlText(p) })).filter((x) => x.text);
    let pendingDesc = [];
    let pendingStart = 1;
    let pendingCode = "";

    for (const p of paras) {
      const priceMatch = normalizeDigits(p.text).match(/سعر\s*(?:المتر|الوحدة|البند|م²|م2|م3|م)?\s*([\d.,]+)\s*(?:ريال|ر\.س|SAR)?/i);
      if (priceMatch) {
        const unitPrice = tryParseNumber(priceMatch[1]);
        const fullDesc = pendingDesc.join(" — ").trim() || p.text;
        const codeMatch = (pendingCode || fullDesc).match(/\b([A-Z]{1,3}-\d+[A-Za-z]?)\b/i);
        const unitGuess = /المتر/.test(p.text) ? "م" : /مقطوع/.test(p.text) ? "مقطوعية" : "";
        items.push({
          docId,
          source: relPath,
          supplier: path.basename(relPath, ".docx"),
          code: codeMatch ? codeMatch[1] : `P${pendingStart}`,
          description: fullDesc.slice(0, 400),
          unit: unitGuess,
          qty: null,
          unitPrice,
          statedTotal: null,
          computedTotal: null,
          variance: null,
          currency: /ريال|ر\.س|SAR/i.test(p.text) ? "SAR" : "",
          method: "docx_prose",
          evidence: `Para ${pendingStart}..${p.idx}`,
          status: "missing_qty",
        });
        pendingDesc = [];
        pendingCode = "";
      } else {
        if (pendingDesc.length === 0) pendingStart = p.idx;
        const cm = p.text.match(/\b([A-Z]{1,3}-\d+[A-Za-z]?)\b/i);
        if (cm && !pendingCode) pendingCode = cm[1];
        pendingDesc.push(p.text);
        terms.push({ docId, source: relPath, location: `Para ${p.idx}`, text: p.text });
      }
    }

    if (items.length === 0) {
      warnings.push({
        docId,
        source: relPath,
        location: "document.xml",
        severity: "warning",
        code: "DOCX_NEEDS_REVIEW",
        message: "تم استخراج نصوص وفقرات Word بدون جدول أو أسعار واضحة — يحتاج مراجعة يدوية.",
      });
    } else {
      warnings.push({
        docId,
        source: relPath,
        location: "document.xml",
        severity: "info",
        code: "DOCX_PROSE_MISSING_QTY",
        message: `تم استخراج ${items.length} سعرًا من فقرات نصية بدون كميات (الكمية متروكة فارغة) — يُنصح بمراجعتها.`,
      });
    }
  }

  return {
    docClass: items.length > 0 ? "commercial_quote" : "needs_review",
    readerMethod: "docx_xml",
    pageOrSheetCount: tables.length || 1,
    supplier: path.basename(relPath, ".docx"),
    currency: "SAR",
    quoteTotal: null,
    items,
    terms,
    warnings,
  };
}

async function readPdfQuote(filePath, relPath, docId, buf) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(buf), verbosity: 0 });
  const pdf = await loadingTask.promise;
  const items = [];
  const terms = [];
  const warnings = [];
  let totalChars = 0;

  for (let p = 1; p <= pdf.numPages; p += 1) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const linesMap = new Map();
    for (const it of content.items) {
      if (!("str" in it) || !it.str.trim()) continue;
      totalChars += it.str.length;
      const yBucket = Math.round((it.transform?.[5] ?? 0) / 4) * 4;
      if (!linesMap.has(yBucket)) linesMap.set(yBucket, []);
      linesMap.get(yBucket).push({ x: it.transform?.[4] ?? 0, text: it.str.trim() });
    }
    const sortedYs = Array.from(linesMap.keys()).sort((a, b) => b - a);
    sortedYs.forEach((y, li) => {
      const lineStr = linesMap
        .get(y)
        .sort((a, b) => a.x - b.x)
        .map((c) => c.text)
        .join(" ")
        .trim();
      if (!lineStr) return;

      // Capture numeric candidate lines & terms with exact page+y coordinate
      const nums = lineStr.match(/\b\d[\d,]*(?:\.\d+)?\b/g) || [];
      if (nums.length >= 2 && /m2|m3|nos?|lm|sqm|ton|kg|ls|lot|م2|م3|متر|عدد|مقطوعية|قطعة/i.test(lineStr)) {
        const parsedNums = nums.map((x) => tryParseNumber(x)).filter((x) => x !== null);
        items.push({
          docId,
          source: relPath,
          supplier: path.dirname(relPath) !== "." ? path.dirname(relPath) : path.basename(relPath, ".pdf"),
          code: `P${p}-L${li + 1}`,
          description: lineStr.slice(0, 220),
          unit: (lineStr.match(/\b(m2|m3|nos?|lm|sqm|ton|kg|ls|lot)\b|م2|م3|متر|عدد|مقطوعية/i) || [""])[0],
          qty: parsedNums.length >= 3 ? parsedNums[0] : null,
          unitPrice: parsedNums.length >= 2 ? parsedNums[parsedNums.length - 2] : null,
          statedTotal: parsedNums.length >= 1 ? parsedNums[parsedNums.length - 1] : null,
          computedTotal: null,
          variance: null,
          currency: /SAR|ر\.س|ريال/i.test(lineStr) ? "SAR" : "",
          method: "pdf_text",
          evidence: `Page ${p}, y=${y}`,
          status: "needs_review",
        });
      } else if (/valid|payment|delivery|warranty|vat|tax|total|شروط|الدفع|التوريد|الضمان|الضريبة|الإجمالي/i.test(lineStr)) {
        terms.push({ docId, source: relPath, location: `Page ${p}, y=${y}`, text: lineStr.slice(0, 240) });
      }
    });
  }

  if (totalChars < 40) {
    warnings.push({
      docId,
      source: relPath,
      location: `Pages 1..${pdf.numPages}`,
      severity: "warning",
      code: "SCANNED_PDF_NEEDS_OCR",
      message: "طبقة النص ضعيفة أو ممسوحة ضوئيًا — يلزم تحويل الصفحات إلى صور وتشغيل Tesseract ara+eng.",
    });
  } else {
    warnings.push({
      docId,
      source: relPath,
      location: `Pages 1..${pdf.numPages}`,
      severity: "info",
      code: "PDF_HEURISTIC_REVIEW",
      message: `تم استخراج ${items.length} سطرًا مرشحًا من النص (${totalChars} حرفًا) — يرجى مراجعة الأعمدة والأرقام مقابل أصل PDF.`,
    });
  }

  return {
    docClass: totalChars < 40 ? "scanned_pdf" : items.length > 0 ? "commercial_quote" : "needs_review",
    readerMethod: "pdfjs_text",
    pageOrSheetCount: pdf.numPages,
    supplier: path.dirname(relPath) !== "." ? path.dirname(relPath) : path.basename(relPath, ".pdf"),
    currency: "SAR",
    quoteTotal: null,
    items,
    terms,
    warnings,
  };
}

function readImageOcr(filePath, relPath, docId, useOcr) {
  const warnings = [];
  const terms = [];
  const items = [];

  if (!useOcr || !fs.existsSync(DEFAULT_TESSERACT)) {
    warnings.push({
      docId,
      source: relPath,
      location: "image",
      severity: "warning",
      code: "OCR_UNAVAILABLE",
      message: "محرك Tesseract غير متاح أو تم تعطيله.",
    });
    return {
      docClass: "scanned_image",
      readerMethod: "none",
      pageOrSheetCount: 1,
      supplier: path.dirname(relPath) !== "." ? path.dirname(relPath) : path.basename(relPath),
      currency: "",
      quoteTotal: null,
      items,
      terms,
      warnings,
    };
  }

  let tmpInputPath = null;
  try {
    // Windows Tesseract fails on non-ASCII (Arabic) file paths; copy to an ASCII temp file first.
    const hasNonAscii = /[^\x00-\x7F]/.test(filePath);
    const ocrPath = hasNonAscii
      ? (tmpInputPath = path.join(os.tmpdir(), `taqdiri-ocr-${Date.now()}${path.extname(filePath)}`))
      : filePath;
    if (tmpInputPath) fs.copyFileSync(filePath, tmpInputPath);

    const tsv = execFileSync(DEFAULT_TESSERACT, [ocrPath, "stdout", "-l", "ara+eng", "tsv"], {
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const rows = tsv.split(/\r?\n/).slice(1).filter(Boolean);
    const words = [];
    for (const r of rows) {
      const cols = r.split("\t");
      const conf = Number(cols[10] ?? -1);
      const text = (cols[11] ?? "").trim();
      if (conf >= 0 && text) {
        words.push({
          text,
          conf,
          bbox: { left: Number(cols[6]), top: Number(cols[7]), width: Number(cols[8]), height: Number(cols[9]) },
        });
      }
    }
    const avgConf = words.length > 0 ? Math.round((words.reduce((a, w) => a + w.conf, 0) / words.length) * 10) / 10 : 0;
    const fullText = words.map((w) => w.text).join(" ");
    if (fullText) {
      terms.push({
        docId,
        source: relPath,
        location: `OCR (avg conf ${avgConf}%)`,
        text: fullText.slice(0, 500),
      });
    }
    warnings.push({
      docId,
      source: relPath,
      location: "Page 1 (Image)",
      severity: avgConf < 70 ? "warning" : "info",
      code: avgConf < 70 ? "OCR_LOW_CONFIDENCE" : "OCR_REVIEW_REQUIRED",
      message: `تم تشغيل Tesseract (ara+eng): ${words.length} كلمة، متوسط ثقة ${avgConf}% — يتطلب مراجعة المهندس قبل اعتماد أي سعر.`,
    });
    return {
      docClass: "scanned_image",
      readerMethod: "tesseract_ara_eng",
      pageOrSheetCount: 1,
      supplier: path.dirname(relPath) !== "." ? path.dirname(relPath) : path.basename(relPath),
      currency: /SAR|ر\.س|ريال/i.test(fullText) ? "SAR" : "",
      quoteTotal: null,
      items,
      terms,
      warnings,
      ocrSummary: { wordCount: words.length, avgConf, sampleWords: words.slice(0, 50) },
    };
  } catch (err) {
    warnings.push({
      docId,
      source: relPath,
      location: "image",
      severity: "error",
      code: "OCR_FAILED",
      message: `فشل تشغيل Tesseract: ${err instanceof Error ? err.message : String(err)}`,
    });
    return {
      docClass: "ocr_failed",
      readerMethod: "tesseract_failed",
      pageOrSheetCount: 1,
      supplier: path.basename(relPath),
      currency: "",
      quoteTotal: null,
      items,
      terms,
      warnings,
    };
  } finally {
    if (tmpInputPath && fs.existsSync(tmpInputPath)) {
      try { fs.unlinkSync(tmpInputPath); } catch {}
    }
  }
}

async function readZipArchive(relPath, docId, buf) {
  const MAX_ENTRIES = 200;
  const MAX_BYTES = 200 * 1024 * 1024;
  const warnings = [];
  const terms = [];
  let entryCount = 0;
  let totalUncompressed = 0;
  try {
    const zip = await JSZip.loadAsync(buf);
    for (const [entryName, entry] of Object.entries(zip.files)) {
      if (entry.dir) continue;
      entryCount += 1;
      if (entryCount > MAX_ENTRIES) {
        warnings.push({ docId, source: relPath, location: entryName, severity: "warning", code: "ZIP_ENTRY_LIMIT", message: `تجاوز الأرشيف حد ${MAX_ENTRIES} ملفًا — أُوقف الفهرس.` });
        break;
      }
      // Zip-slip protection
      if (entryName.includes("..") || path.isAbsolute(entryName) || /^[A-Za-z]:/.test(entryName)) {
        warnings.push({ docId, source: relPath, location: entryName, severity: "error", code: "ZIP_SLIP_BLOCKED", message: `تم حظر مسار غير آمن داخل الأرشيف: ${entryName}` });
        continue;
      }
      const data = await entry.async("nodebuffer");
      totalUncompressed += data.length;
      if (totalUncompressed > MAX_BYTES) {
        warnings.push({ docId, source: relPath, location: entryName, severity: "warning", code: "ZIP_SIZE_LIMIT", message: `تجاوز حجم الأرشيف المفكوك حد 200 MB.` });
        break;
      }
      terms.push({ docId, source: relPath, location: `ZIP:${entryName}`, text: `${entryName} (${Math.round(data.length / 1024)} KB, sha256:${sha256Buffer(data).slice(0, 12)})` });
    }
    warnings.push({
      docId,
      source: relPath,
      location: "ZIP",
      severity: "info",
      code: "ZIP_INDEXED",
      message: `تم فهرسة ${entryCount} ملفًا داخل الأرشيف (${Math.round(totalUncompressed / (1024 * 1024))} MB) بأمان دون تنفيذ أو كتابة مسارات غير موثوقة.`,
    });
  } catch (err) {
    warnings.push({ docId, source: relPath, location: "ZIP", severity: "error", code: "ZIP_READ_ERROR", message: `تعذر فتح الأرشيف: ${err instanceof Error ? err.message : String(err)}` });
  }
  return {
    docClass: "archive_container",
    readerMethod: "jszip_safe_index",
    pageOrSheetCount: entryCount,
    supplier: path.dirname(relPath) !== "." ? path.dirname(relPath) : path.basename(relPath, ".zip"),
    currency: "",
    quoteTotal: null,
    items: [],
    terms,
    warnings,
  };
}

function readMsgContainer(relPath, docId, buf) {
  // Safe read-only scan for embedded attachment filenames & email subject hints (no COM/Outlook exec)
  const latin = buf.toString("latin1");
  const attachMatches = Array.from(
    new Set(latin.match(/[A-Za-z0-9_\-. ]{3,80}\.(?:pdf|xlsx|xls|docx|doc|zip|jpg|jpeg|png)/gi) || []),
  ).slice(0, 20);
  const terms = attachMatches.map((name, i) => ({
    docId,
    source: relPath,
    location: `MSG:attachment#${i + 1}`,
    text: name.trim(),
  }));
  const warnings = [{
    docId,
    source: relPath,
    location: "MSG",
    severity: "info",
    code: "MSG_CONTAINER_INDEXED",
    message: `ملف مراسلة Outlook (.msg): رُصدت ${attachMatches.length} إشارات لمرفقات داخلية — راجع المرفقات المستخرجة في نفس المجلد.`,
  }];
  return {
    docClass: "correspondence",
    readerMethod: "msg_safe_scan",
    pageOrSheetCount: attachMatches.length || 1,
    supplier: path.dirname(relPath) !== "." ? path.dirname(relPath) : path.basename(relPath, ".msg"),
    currency: "",
    quoteTotal: null,
    items: [],
    terms,
    warnings,
  };
}

async function main() {
  const args = parseArgs(process.argv);
  if (!args.input || !args.output || (!args.all && args.files.length === 0)) {
    console.error("Usage: node scripts/taqdiri-quote-import-cli.mjs --input <dir> --output <dir> [--all | --file <rel> ...]");
    process.exit(2);
  }
  const fileList = args.all ? collectFilesRecursive(args.input).sort() : args.files;

  fs.mkdirSync(args.output, { recursive: true });
  const seenHashes = new Map();
  const sources = [];
  const quotes = [];
  const allItems = [];
  const allTerms = [];
  const allWarnings = [];

  for (let i = 0; i < fileList.length; i += 1) {
    const relPath = fileList[i];
    const fullPath = path.join(args.input, relPath);
    const docId = `Q-${String(i + 1).padStart(3, "0")}`;
    if (!fs.existsSync(fullPath)) {
      allWarnings.push({ docId, source: relPath, location: "file", severity: "error", code: "FILE_MISSING", message: "الملف غير موجود." });
      continue;
    }
    const buf = fs.readFileSync(fullPath);
    const hash = sha256Buffer(buf);
    const ext = path.extname(relPath).toLowerCase();
    const isDuplicate = seenHashes.has(hash);
    if (!isDuplicate) seenHashes.set(hash, docId);

    let parsed;
    if (ext === ".xlsx") parsed = await readXlsxQuote(fullPath, relPath, docId, buf);
    else if (ext === ".docx") parsed = await readDocxQuote(fullPath, relPath, docId, buf);
    else if (ext === ".pdf") parsed = await readPdfQuote(fullPath, relPath, docId, buf);
    else if (ext === ".zip") parsed = await readZipArchive(relPath, docId, buf);
    else if (ext === ".msg") parsed = readMsgContainer(relPath, docId, buf);
    else if (ext === ".jpeg" || ext === ".jpg" || ext === ".png") parsed = readImageOcr(fullPath, relPath, docId, args.useOcr);
    else {
      parsed = {
        docClass: "unsupported",
        readerMethod: "none",
        pageOrSheetCount: 0,
        supplier: path.basename(relPath),
        currency: "",
        quoteTotal: null,
        items: [],
        terms: [],
        warnings: [{ docId, source: relPath, location: "file", severity: "warning", code: "UNSUPPORTED_EXT", message: `الامتداد ${ext} غير مدعوم بعد.` }],
      };
    }

    sources.push({
      docId,
      relPath,
      ext,
      bytes: buf.length,
      sha256: hash,
      duplicateOf: isDuplicate ? seenHashes.get(hash) : "",
      docClass: parsed.docClass,
      readerMethod: parsed.readerMethod,
      pageOrSheetCount: parsed.pageOrSheetCount,
      extractedItems: parsed.items.length,
      warningCount: parsed.warnings.length,
    });

    quotes.push({
      docId,
      supplier: parsed.supplier,
      relPath,
      docClass: parsed.docClass,
      currency: parsed.currency,
      quoteTotal: parsed.quoteTotal,
      itemCount: parsed.items.length,
      needsReviewCount: parsed.items.filter((x) => x.status !== "ready").length,
      warningCount: parsed.warnings.length,
    });

    allItems.push(...parsed.items);
    allTerms.push(...parsed.terms);
    allWarnings.push(...parsed.warnings);
  }

  // Write 5-sheet Excel review workbook: العروض، البنود، الشروط، التحذيرات، المصادر
  const outWb = new ExcelJS.Workbook();
  outWb.calcProperties.fullCalcOnLoad = true;

  const sQuotes = outWb.addWorksheet("العروض");
  sQuotes.addRow(["المعرف", "المورد", "المسار النسبي", "التصنيف", "العملة", "الإجمالي المذكور", "عدد البنود", "تحتاج مراجعة", "التحذيرات"]);
  sQuotes.getRow(1).font = { bold: true };
  for (const q of quotes) {
    sQuotes.addRow([q.docId, safeExcelText(q.supplier), safeExcelText(q.relPath), q.docClass, q.currency, q.quoteTotal, q.itemCount, q.needsReviewCount, q.warningCount]);
  }

  const sItems = outWb.addWorksheet("البنود");
  sItems.addRow(["المعرف", "المورد", "الكود", "منطوق البند", "الوحدة", "الكمية", "سعر الوحدة", "الإجمالي المذكور", "الإجمالي المحسوب", "الفارق", "العملة", "طريقة القراءة", "مرجع الأصل (الدليل)", "الحالة"]);
  sItems.getRow(1).font = { bold: true };
  for (const it of allItems) {
    sItems.addRow([
      it.docId,
      safeExcelText(it.supplier),
      safeExcelText(it.code),
      safeExcelText(it.description),
      safeExcelText(it.unit),
      it.qty,
      it.unitPrice,
      it.statedTotal,
      it.computedTotal,
      it.variance,
      it.currency,
      it.method,
      safeExcelText(it.evidence),
      it.status,
    ]);
  }

  const sTerms = outWb.addWorksheet("الشروط");
  sTerms.addRow(["المعرف", "المصدر", "الموقع", "النص"]);
  sTerms.getRow(1).font = { bold: true };
  for (const t of allTerms) {
    sTerms.addRow([t.docId, safeExcelText(t.source), safeExcelText(t.location), safeExcelText(t.text)]);
  }

  const sWarn = outWb.addWorksheet("التحذيرات");
  sWarn.addRow(["المعرف", "المصدر", "الموقع", "الخطورة", "الرمز", "الرسالة"]);
  sWarn.getRow(1).font = { bold: true };
  for (const w of allWarnings) {
    sWarn.addRow([w.docId, safeExcelText(w.source), safeExcelText(w.location), w.severity, w.code, safeExcelText(w.message)]);
  }

  const sSrc = outWb.addWorksheet("المصادر");
  sSrc.addRow(["المعرف", "المسار النسبي", "النوع", "الحجم (بايت)", "SHA-256", "مكرر من", "التصنيف", "المحول", "صفحات/أوراق", "عدد البنود", "التحذيرات"]);
  sSrc.getRow(1).font = { bold: true };
  for (const s of sources) {
    sSrc.addRow([s.docId, safeExcelText(s.relPath), s.ext, s.bytes, s.sha256, s.duplicateOf, s.docClass, s.readerMethod, s.pageOrSheetCount, s.extractedItems, s.warningCount]);
  }

  const baseName = args.all ? "taqdiri-quote-review-full95" : "taqdiri-quote-review-sample6";
  const xlsxPath = path.join(args.output, `${baseName}.xlsx`);
  const jsonPath = path.join(args.output, `${baseName}.json`);
  await outWb.xlsx.writeFile(xlsxPath);
  fs.writeFileSync(
    jsonPath,
    JSON.stringify({ generatedAt: new Date().toISOString(), sources, quotes, items: allItems, terms: allTerms, warnings: allWarnings }, null, 2),
    "utf8",
  );

  console.log(JSON.stringify({ xlsxPath, jsonPath, quotes: quotes.length, items: allItems.length, terms: allTerms.length, warnings: allWarnings.length }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
