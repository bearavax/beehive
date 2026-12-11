import { existsSync } from "node:fs";
import path from "node:path";

/**
 * Pinned text extractor for Wellington City Council minutes.
 * pypdf 7.1.1 plain extract_text() is the layout the division parser was written against.
 * Pages are joined with a form feed. The printed "Page N" footer is the previous page.
 * Poppler `pdftotext` without `-layout` finds the division words and then yields 0 read
 * blocks, because the name lines no longer match the printed majority count.
 */
export const EXTRACTOR = {
  name: "pypdf" as const,
  version: "7.1.1",
  memoryBytes: 256 * 1024 * 1024,
  /** One public minutes file is about 101 MB. The next file in this set is 19.4 MB. */
  byteCap: 25 * 1024 * 1024,
  /** Headroom for the one inaugural PDF allowed by hash. */
  allowedByteCap: 120 * 1024 * 1024,
  /** The longest minutes file read so far is 146 pages. */
  pageCap: 200,
  timeoutMs: 60_000,
};

export function minutesPython() {
  if (process.env.BEEHIVE_PYTHON) return process.env.BEEHIVE_PYTHON;
  const venv = path.join(process.cwd(), ".venv-minutes", "bin", "python");
  if (existsSync(venv)) return venv;
  return "python3";
}

/**
 * The 30 October 2025 inaugural minutes are 101,272,935 bytes.
 * sha256 4ad0cc528492366183c5237fc1f18ff38556666550780ccac7e958cac747cf24.
 * Any other body over byteCap is still refused.
 */
export const BYTE_CAP_ALLOWLIST = new Set([
  "4ad0cc528492366183c5237fc1f18ff38556666550780ccac7e958cac747cf24",
]);

export function byteCapFor(expectedSha256: string | null | undefined): number {
  if (expectedSha256 && BYTE_CAP_ALLOWLIST.has(expectedSha256)) return EXTRACTOR.allowedByteCap;
  return EXTRACTOR.byteCap;
}

export const POPPLER_NOTE =
  "Poppler pdftotext without -layout yields 0 read blocks on these minutes. Readings are built from pypdf only.";
