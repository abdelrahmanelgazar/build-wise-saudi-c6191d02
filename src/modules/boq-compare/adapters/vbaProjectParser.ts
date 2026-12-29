/**
 * Pure-TypeScript Read-Only VBA Project Parser (`xl/vbaProject.bin`).
 *
 * Security & Runtime guarantees:
 * - Zero macro execution: reads bytes strictly as static data.
 * - Uses ONLY `jszip` + `Uint8Array` (no `cfb` or native dependencies).
 * - Implements an OLE2 Compound File Binary (MS-CFB) reader (FAT + MiniFAT)
 *   and MS-OVBA §2.4.1 RLE decompression.
 * - Detects digital signatures (`xl/vbaProjectSignature.bin` / `_xmlsignatures/`)
 *   and gracefully returns `status: "locked_or_unreadable"` for encrypted,
 *   password-locked, or corrupted projects.
 */

import JSZip from "jszip";

export interface VbaExtractionResult {
  status: "none" | "extracted" | "locked_or_unreadable";
  modules: Record<string, string>;
  hasVbaProject: boolean;
  hasDigitalSignature: boolean;
  warning?: string;
}

const CFB_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const FREESECT = 0xffffffff;
const ENDOFCHAIN = 0xfffffffe;
const MAX_REGULAR_SECT = 0xfffffffa;
const NO_STREAM = 0xffffffff;
const MAX_CFB_STREAM_BYTES = 16 * 1024 * 1024; // 16 MiB hard safety cap against corrupt headers / OOM

interface CfbDirectoryEntry {
  index: number;
  name: string;
  type: number; // 0=empty, 1=storage, 2=stream, 5=root
  leftSibling: number;
  rightSibling: number;
  childId: number;
  startSector: number;
  streamSize: number;
}

function readU16(buf: Uint8Array, offset: number): number {
  return buf[offset]! | (buf[offset + 1]! << 8);
}

function readU32(buf: Uint8Array, offset: number): number {
  return (
    (buf[offset]! |
      (buf[offset + 1]! << 8) |
      (buf[offset + 2]! << 16) |
      (buf[offset + 3]! << 24)) >>>
    0
  );
}

function decodeUtf16Le(buf: Uint8Array): string {
  let out = "";
  for (let i = 0; i + 1 < buf.length; i += 2) {
    const code = buf[i]! | (buf[i + 1]! << 8);
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out;
}

function decodeTextBestEffort(buf: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder("windows-1252").decode(buf);
    } catch {
      let s = "";
      for (let i = 0; i < buf.length; i += 1) s += String.fromCharCode(buf[i]!);
      return s;
    }
  }
}

/**
 * Minimal pure-TS MS-CFB (OLE2) reader supporting FAT and MiniFAT streams.
 */
function parseOle2CfbStreams(bin: Uint8Array): Map<string, Uint8Array> {
  if (bin.length < 512) {
    throw new Error("CFB buffer smaller than 512-byte header");
  }
  for (let i = 0; i < 8; i += 1) {
    if (bin[i] !== CFB_SIGNATURE[i]) {
      throw new Error("Invalid OLE2 CFB signature");
    }
  }

  const sectorShift = readU16(bin, 0x1e);
  if (sectorShift !== 9 && sectorShift !== 12) {
    throw new Error(`Unsupported CFB sector shift: ${sectorShift}`);
  }
  const sectorSize = 1 << sectorShift;
  const miniSectorShift = readU16(bin, 0x20);
  if (miniSectorShift < 2 || miniSectorShift > 12) {
    throw new Error(`Unsupported CFB mini sector shift: ${miniSectorShift}`);
  }
  const miniSectorSize = 1 << miniSectorShift;

  const numFatSectors = readU32(bin, 0x2c);
  const firstDirSector = readU32(bin, 0x30);
  const miniStreamCutoff = readU32(bin, 0x38) || 4096;
  const firstMiniFatSector = readU32(bin, 0x3c);
  const numMiniFatSectors = readU32(bin, 0x40);
  const firstDifatSector = readU32(bin, 0x44);
  const numDifatSectors = readU32(bin, 0x48);

  const maxSectorsInFile = Math.ceil(bin.length / sectorSize);
  const effectiveNumFatSectors = Math.min(numFatSectors, maxSectorsInFile);
  const effectiveNumDifatSectors = Math.min(numDifatSectors, maxSectorsInFile);

  const sectorOffset = (secId: number) => (secId + 1) * sectorSize;

  // 1. Collect FAT sector IDs from header DIFAT (109 entries) + extended DIFAT chain
  const fatSectorIds: number[] = [];
  for (let i = 0; i < 109 && fatSectorIds.length < effectiveNumFatSectors; i += 1) {
    const id = readU32(bin, 0x4c + i * 4);
    if (id !== FREESECT && id <= MAX_REGULAR_SECT) {
      fatSectorIds.push(id);
    }
  }

  let difatSec = firstDifatSector;
  let difatGuard = 0;
  const visitedDifat = new Set<number>();
  while (
    difatSec <= MAX_REGULAR_SECT &&
    fatSectorIds.length < effectiveNumFatSectors &&
    difatGuard < effectiveNumDifatSectors + 4
  ) {
    if (visitedDifat.has(difatSec)) {
      throw new Error("Cycle detected in CFB DIFAT chain");
    }
    visitedDifat.add(difatSec);
    difatGuard += 1;
    const off = sectorOffset(difatSec);
    if (off + sectorSize > bin.length) break;
    const entriesPerSec = sectorSize / 4 - 1;
    for (let i = 0; i < entriesPerSec && fatSectorIds.length < effectiveNumFatSectors; i += 1) {
      const id = readU32(bin, off + i * 4);
      if (id !== FREESECT && id <= MAX_REGULAR_SECT) {
        fatSectorIds.push(id);
      }
    }
    difatSec = readU32(bin, off + entriesPerSec * 4);
  }

  // 2. Build FAT table
  const fat: number[] = [];
  for (const fSec of fatSectorIds) {
    const off = sectorOffset(fSec);
    if (off + sectorSize > bin.length) {
      throw new Error("Truncated FAT sector in CFB");
    }
    const entries = sectorSize / 4;
    for (let i = 0; i < entries; i += 1) {
      fat.push(readU32(bin, off + i * 4));
    }
  }

  const readChain = (startSec: number, expectedLen?: number): Uint8Array => {
    if (expectedLen !== undefined) {
      if (!Number.isFinite(expectedLen) || expectedLen < 0 || expectedLen > MAX_CFB_STREAM_BYTES) {
        throw new Error(`CFB stream size exceeds safety limit: ${expectedLen}`);
      }
    }
    if (startSec === ENDOFCHAIN || startSec === FREESECT || startSec > MAX_REGULAR_SECT) {
      return new Uint8Array(0);
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    let cur = startSec;
    const visited = new Set<number>();
    const maxHops = Math.max(1024, fat.length + 1);
    while (cur <= MAX_REGULAR_SECT && chunks.length < maxHops) {
      if (visited.has(cur)) throw new Error("Cycle detected in CFB FAT chain");
      visited.add(cur);
      const off = sectorOffset(cur);
      if (off + sectorSize > bin.length) {
        throw new Error("CFB sector out of bounds");
      }
      if (expectedLen === undefined && total + sectorSize > MAX_CFB_STREAM_BYTES) {
        throw new Error("CFB stream exceeds maximum allowed size");
      }
      chunks.push(bin.subarray(off, off + sectorSize));
      total += sectorSize;
      if (expectedLen !== undefined && total >= expectedLen) break;
      const next = fat[cur];
      if (next === undefined) break;
      cur = next;
    }
    const targetLen = expectedLen !== undefined ? Math.min(expectedLen, total) : total;
    if (targetLen > MAX_CFB_STREAM_BYTES) {
      throw new Error(`CFB stream target length exceeds safety limit: ${targetLen}`);
    }
    const out = new Uint8Array(targetLen);
    let pos = 0;
    for (const c of chunks) {
      const take = Math.min(c.length, targetLen - pos);
      if (take <= 0) break;
      out.set(c.subarray(0, take), pos);
      pos += take;
    }
    return out;
  };

  // 3. Parse directory entries
  const dirBytes = readChain(firstDirSector);
  const entryCount = Math.floor(dirBytes.length / 128);
  const entries: CfbDirectoryEntry[] = [];
  for (let i = 0; i < entryCount; i += 1) {
    const base = i * 128;
    const nameByteLen = Math.min(64, readU16(dirBytes, base + 0x40));
    const type = dirBytes[base + 0x42] ?? 0;
    const name =
      nameByteLen >= 2 ? decodeUtf16Le(dirBytes.subarray(base, base + nameByteLen)) : "";
    const leftSibling = readU32(dirBytes, base + 0x44);
    const rightSibling = readU32(dirBytes, base + 0x48);
    const childId = readU32(dirBytes, base + 0x4c);
    const startSector = readU32(dirBytes, base + 0x74);
    const sizeLow = readU32(dirBytes, base + 0x78);
    const sizeHigh = sectorShift === 12 ? readU32(dirBytes, base + 0x7c) : 0;
    const streamSize = sizeLow + sizeHigh * 0x100000000;
    entries.push({
      index: i,
      name,
      type,
      leftSibling,
      rightSibling,
      childId,
      startSector,
      streamSize,
    });
  }

  const root = entries[0];
  if (!root || root.type !== 5) {
    throw new Error("Missing CFB Root Entry");
  }

  // 4. Read MiniStream & MiniFAT if present
  const miniStream =
    root.streamSize > 0 && root.startSector <= MAX_REGULAR_SECT
      ? readChain(root.startSector, root.streamSize)
      : new Uint8Array(0);
  const miniFatBytes =
    numMiniFatSectors > 0 && firstMiniFatSector <= MAX_REGULAR_SECT
      ? readChain(firstMiniFatSector)
      : new Uint8Array(0);
  const miniFat: number[] = [];
  for (let i = 0; i + 4 <= miniFatBytes.length; i += 4) {
    miniFat.push(readU32(miniFatBytes, i));
  }

  const readMiniChain = (startMiniSec: number, expectedLen: number): Uint8Array => {
    if (
      !Number.isFinite(expectedLen) ||
      expectedLen < 0 ||
      expectedLen > MAX_CFB_STREAM_BYTES ||
      expectedLen > miniStream.length
    ) {
      throw new Error(`CFB MiniStream length out of bounds: ${expectedLen}`);
    }
    const out = new Uint8Array(expectedLen);
    let pos = 0;
    let cur = startMiniSec;
    const visited = new Set<number>();
    while (cur <= MAX_REGULAR_SECT && pos < expectedLen) {
      if (visited.has(cur)) throw new Error("Cycle detected in CFB MiniFAT chain");
      visited.add(cur);
      const off = cur * miniSectorSize;
      if (off + miniSectorSize > miniStream.length) {
        throw new Error("CFB MiniStream sector out of bounds");
      }
      const take = Math.min(miniSectorSize, expectedLen - pos);
      out.set(miniStream.subarray(off, off + take), pos);
      pos += take;
      const next = miniFat[cur];
      if (next === undefined) break;
      cur = next;
    }
    return out;
  };

  // 5. Traverse directory red-black tree to build full stream paths
  const streams = new Map<string, Uint8Array>();
  const visitedNodes = new Set<number>();

  const walkSiblingTree = (nodeId: number, prefix: string) => {
    if (nodeId === NO_STREAM || nodeId >= entries.length || visitedNodes.has(nodeId)) return;
    visitedNodes.add(nodeId);
    const entry = entries[nodeId]!;
    walkSiblingTree(entry.leftSibling, prefix);
    const fullPath = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.type === 2) {
      if (entry.streamSize === 0) {
        streams.set(fullPath, new Uint8Array(0));
      } else if (entry.streamSize < miniStreamCutoff && miniStream.length > 0) {
        streams.set(fullPath, readMiniChain(entry.startSector, entry.streamSize));
      } else {
        streams.set(fullPath, readChain(entry.startSector, entry.streamSize));
      }
    } else if (entry.type === 1 && entry.childId !== NO_STREAM) {
      walkSiblingTree(entry.childId, fullPath);
    }
    walkSiblingTree(entry.rightSibling, prefix);
  };

  if (root.childId !== NO_STREAM) {
    walkSiblingTree(root.childId, "");
  }

  return streams;
}

/**
 * MS-OVBA §2.4.1 RLE decompression.
 */
export function decompressOvbaRle(compressed: Uint8Array): Uint8Array {
  if (compressed.length === 0 || compressed[0] !== 0x01) {
    throw new Error("Invalid MS-OVBA compressed container signature");
  }

  const out: number[] = [];
  let inPos = 1;

  while (inPos + 2 <= compressed.length) {
    const header = readU16(compressed, inPos);
    inPos += 2;

    const sigBits = header & 0x7000;
    if (sigBits !== 0x3000) {
      throw new Error(`Invalid MS-OVBA chunk signature: 0x${header.toString(16)}`);
    }

    const chunkSize = (header & 0x0fff) + 3;
    const chunkEnd = Math.min(compressed.length, inPos - 2 + chunkSize);
    const isCompressed = (header & 0x8000) !== 0;

    if (!isCompressed) {
      const copyEnd = Math.min(chunkEnd, inPos + 4096);
      if (out.length + (copyEnd - inPos) > MAX_CFB_STREAM_BYTES) {
        throw new Error("Decompressed MS-OVBA stream exceeds safety limit");
      }
      for (let i = inPos; i < copyEnd; i += 1) {
        out.push(compressed[i]!);
      }
      inPos = copyEnd;
      continue;
    }

    const decompressedChunkStart = out.length;
    while (inPos < chunkEnd) {
      const flagByte = compressed[inPos++]!;
      for (let bit = 0; bit < 8 && inPos < chunkEnd; bit += 1) {
        if (((flagByte >> bit) & 1) === 0) {
          if (out.length + 1 > MAX_CFB_STREAM_BYTES) {
            throw new Error("Decompressed MS-OVBA stream exceeds safety limit");
          }
          out.push(compressed[inPos++]!);
        } else {
          if (inPos + 2 > chunkEnd) {
            throw new Error("Truncated MS-OVBA copy token");
          }
          const copyToken = readU16(compressed, inPos);
          inPos += 2;

          const difference = out.length - decompressedChunkStart;
          if (difference <= 0) {
            throw new Error("Invalid MS-OVBA copy token at chunk start");
          }
          let bitCount = 4;
          while ((1 << bitCount) < difference && bitCount < 12) {
            bitCount += 1;
          }
          const lengthMask = (1 << (16 - bitCount)) - 1;
          const offsetMask = (~lengthMask) & 0xffff;
          const length = (copyToken & lengthMask) + 3;
          const offset = ((copyToken & offsetMask) >>> (16 - bitCount)) + 1;

          if (offset > out.length - decompressedChunkStart) {
            throw new Error("MS-OVBA copy token offset exceeds decompressed chunk");
          }
          if (out.length + length > MAX_CFB_STREAM_BYTES) {
            throw new Error("Decompressed MS-OVBA stream exceeds safety limit");
          }
          for (let k = 0; k < length; k += 1) {
            out.push(out[out.length - offset]!);
          }
        }
      }
    }
  }

  return new Uint8Array(out);
}

interface ParsedDirModule {
  moduleName: string;
  streamName: string;
  textOffset: number;
}

/**
 * Parses decompressed `VBA/dir` stream (MS-OVBA §2.3.4.2) to extract module names,
 * stream names, and `TextOffset` values.
 */
function parseVbaDirStream(dirBytes: Uint8Array): ParsedDirModule[] {
  const modules: ParsedDirModule[] = [];
  let pos = 0;
  let current: Partial<ParsedDirModule> | null = null;

  const commitCurrent = () => {
    if (current && (current.streamName || current.moduleName)) {
      const streamName = current.streamName || current.moduleName!;
      const moduleName = current.moduleName || streamName;
      modules.push({
        moduleName,
        streamName,
        textOffset: current.textOffset ?? 0,
      });
    }
    current = null;
  };

  while (pos + 6 <= dirBytes.length) {
    const id = readU16(dirBytes, pos);
    const size = readU32(dirBytes, pos + 2);
    pos += 6;

    // Special MS-OVBA §2.3.4.2.1.4 PROJECTVERSION: Size is fixed 4, payload is 6 bytes (Major + Minor)
    if (id === 0x0009) {
      if (pos + 6 > dirBytes.length) break;
      pos += 6;
      continue;
    }

    if (pos + size > dirBytes.length) {
      throw new Error(`Truncated VBA/dir record 0x${id.toString(16)}`);
    }
    const data = dirBytes.subarray(pos, pos + size);
    pos += size;

    switch (id) {
      case 0x0019: // MODULENAME
        if (current) commitCurrent();
        current = { moduleName: decodeTextBestEffort(data) };
        break;
      case 0x0047: // MODULENAMEUNICODE
        if (!current) current = {};
        current.moduleName = decodeUtf16Le(data);
        break;
      case 0x001a: // MODULESTREAMNAME
        if (!current) current = {};
        current.streamName = decodeTextBestEffort(data);
        break;
      case 0x0032: // MODULESTREAMNAMEUNICODE (follows 0x001a)
        if (current && data.length >= 2) {
          current.streamName = decodeUtf16Le(data);
        }
        break;
      case 0x0031: // MODULEOFFSET
        if (current && data.length >= 4) {
          current.textOffset = readU32(data, 0);
        }
        break;
      case 0x002b: // MODULETERMINATOR
        commitCurrent();
        break;
      default:
        break;
    }
  }
  commitCurrent();
  return modules;
}

function findStreamCaseInsensitive(
  streams: Map<string, Uint8Array>,
  targetPath: string,
): Uint8Array | undefined {
  const exact = streams.get(targetPath);
  if (exact) return exact;
  const lower = targetPath.toLowerCase();
  for (const [k, v] of streams.entries()) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

export async function extractVbaModulesFromXlsmBuffer(
  buffer: ArrayBuffer,
): Promise<VbaExtractionResult> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    return {
      status: "locked_or_unreadable",
      modules: {},
      hasVbaProject: false,
      hasDigitalSignature: false,
      warning: "تعذر فتح المصنف كحزمة ZIP/XLSM (قد يكون محمياً بكلمة مرور أو تالفاً).",
    };
  }

  const allPaths = Object.keys(zip.files);
  const hasDigitalSignature = allPaths.some(
    (p) =>
      /^xl\/vbaProjectSignature\.bin$/i.test(p) ||
      /^_xmlsignatures\//i.test(p) ||
      /^xl\/_xmlsignatures\//i.test(p),
  );

  const vbaEntryPath = allPaths.find((p) => /^xl\/vbaProject\.bin$/i.test(p));
  if (!vbaEntryPath) {
    return {
      status: "none",
      modules: {},
      hasVbaProject: false,
      hasDigitalSignature,
    };
  }

  try {
    const bin = await zip.file(vbaEntryPath)!.async("uint8array");
    const streams = parseOle2CfbStreams(bin);

    // Check explicit lock/encryption hints in PROJECT stream
    const projectBytes = findStreamCaseInsensitive(streams, "PROJECT");
    if (projectBytes) {
      const projectText = decodeTextBestEffort(projectBytes);
      if (/(?:^|\r?\n)\s*(?:Encrypted\s*=\s*1|ProtectionState\s*=\s*Locked)/i.test(projectText)) {
        return {
          status: "locked_or_unreadable",
          modules: {},
          hasVbaProject: true,
          hasDigitalSignature,
          warning: "مشروع الماكرو (VBA) محمي أو مشفر ولا يمكن قراءة وحداته برمجياً.",
        };
      }
    }

    const dirCompressed = findStreamCaseInsensitive(streams, "VBA/dir");
    if (!dirCompressed) {
      return {
        status: "locked_or_unreadable",
        modules: {},
        hasVbaProject: true,
        hasDigitalSignature,
        warning: "تعذر العثور على فهرس وحدات الماكرو (VBA/dir) داخل vbaProject.bin.",
      };
    }

    const dirBytes = decompressOvbaRle(dirCompressed);
    const parsedModules = parseVbaDirStream(dirBytes);
    const modules: Record<string, string> = {};

    for (const mod of parsedModules) {
      const modStream = findStreamCaseInsensitive(streams, `VBA/${mod.streamName}`);
      if (!modStream) {
        return {
          status: "locked_or_unreadable",
          modules: {},
          hasVbaProject: true,
          hasDigitalSignature,
          warning: `وحدة الماكرو "${mod.moduleName}" غير مقروءة أو مشفرة.`,
        };
      }
      if (mod.textOffset > modStream.length) {
        return {
          status: "locked_or_unreadable",
          modules: {},
          hasVbaProject: true,
          hasDigitalSignature,
          warning: `إزاحة النص لوحدة "${mod.moduleName}" غير صالحة.`,
        };
      }
      const compressedSource = modStream.subarray(mod.textOffset);
      if (compressedSource.length === 0) {
        modules[mod.moduleName] = "";
      } else {
        const decompressed = decompressOvbaRle(compressedSource);
        modules[mod.moduleName] = decodeTextBestEffort(decompressed);
      }
    }

    return {
      status: "extracted",
      modules,
      hasVbaProject: true,
      hasDigitalSignature,
    };
  } catch (err) {
    return {
      status: "locked_or_unreadable",
      modules: {},
      hasVbaProject: true,
      hasDigitalSignature,
      warning:
        err instanceof Error
          ? `مشروع الماكرو (VBA) محمي أو غير قابل للقراءة: ${err.message}`
          : "مشروع الماكرو (VBA) محمي أو غير قابل للقراءة.",
    };
  }
}
