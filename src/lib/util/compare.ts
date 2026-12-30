import ExcelJS from "exceljs";
import { token_set_ratio } from "fuzzball";

export interface MatchResult {
  row1: string[];
  bestMatch: string[];
  score: number;
}

function cellToString(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value !== "object") return String(value);

  const cell = value as Record<string, any>;
  if ("richText" in cell) return cell.richText.map((t: any) => t.text).join("");
  if ("text" in cell) return cellToString(cell.text); // hyperlinks
  if ("formula" in cell || "sharedFormula" in cell) return cellToString(cell.result);
  if ("error" in cell) return String(cell.error);
  return "";
}

function cleanString(str: string): string {
  return str
    .normalize("NFD")
    .replace(/\p{M}/gu, "") // ñ -> n, é -> e
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

async function readFirstSheet(buffer: Buffer): Promise<string[][]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as any);

  const worksheet = workbook.worksheets[0];
  if (!worksheet) return [];

  const data: string[][] = [];
  worksheet.eachRow((row) => {
    const rowData: string[] = [];
    row.eachCell({ includeEmpty: true }, (cell) => {
      rowData.push(cellToString(cell.value));
    });
    data.push(rowData);
  });

  return data;
}

export async function compareExcelFilesFuzzy(
  file1Buffer: Buffer,
  file2Buffer: Buffer,
  threshold = 85,
) {
  const [data1, data2] = await Promise.all([
    readFirstSheet(file1Buffer),
    readFirstSheet(file2Buffer),
  ]);

  // Clean dataset 2 once instead of on every comparison
  const candidates = data2.map((row) => ({
    row,
    key: cleanString(row[0] ?? ""),
  }));

  const matched: MatchResult[] = [];
  const unmatched: string[][] = [];

  for (const row1 of data1) {
    const key1 = cleanString(row1[0] ?? "");
    if (!key1) continue;

    let bestMatch: string[] | null = null;
    let bestScore = 0;

    for (const { row, key } of candidates) {
      if (!key) continue;
      const score = token_set_ratio(key1, key);
      if (score > bestScore) {
        bestScore = score;
        bestMatch = row;
      }
    }

    if (bestMatch && bestScore >= threshold) {
      matched.push({ row1, bestMatch, score: bestScore });
    } else {
      unmatched.push(row1);
    }
  }

  return { matched, unmatched, data1, data2 };
}