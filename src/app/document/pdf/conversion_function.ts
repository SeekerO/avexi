import ExcelJS from "exceljs";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { PDFDocument } from "pdf-lib";
import * as mammoth from "mammoth";
import DOMPurify from "dompurify";
import { FileItem } from "./page";
import { addLog } from "@/lib/firebase/firebase.actions.firestore/logsFirestore";

interface LogUser {
  displayName: string | null;
  email: string | null;
}

export const Logger = async (user: LogUser | null, mode: string) => {
  if (!user) return;
  try {
    await addLog({
      userName: user.displayName ?? "Unknown",
      userEmail: user.email ?? "unknown@email.com",
      function: `download_by_${mode}`,
      urlPath: "/Documents/Pdf",
    });
  } catch (err) {
    // A failed audit log should not block the user's download
    console.error("Logging failed:", err);
  }
};

// ─────────────────────────────────────────────
// SHARED HELPERS
// ─────────────────────────────────────────────
const PAGE_W = 794; // A4 at 96 dpi
const PAGE_H = 1123;

const toPdfBlob = (bytes: Uint8Array): Blob =>
  new Blob([bytes as BlobPart], { type: "application/pdf" });

const canvasToBlob = (
  canvas: HTMLCanvasElement,
  mime: string,
  quality?: number
): Promise<Blob> =>
  new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Image export failed"))),
      mime,
      quality
    )
  );

const loadPdf = async (arrayBuffer: ArrayBuffer) => {
  const lib = (window as any).pdfjsLib;
  if (!lib) throw new Error("PDF.js library not loaded");
  return lib.getDocument({ data: arrayBuffer }).promise;
};

// Picks page cut points so lines, rows and images are not sliced in half
const findPageBreaks = (body: HTMLElement, total: number, margin: number) => {
  const blocks = Array.from(
    body.querySelectorAll("p, li, tr, h1, h2, h3, h4, h5, h6, img, pre")
  ).map((el) => {
    const r = el.getBoundingClientRect();
    return { top: Math.floor(r.top), bottom: Math.ceil(r.bottom) };
  });

  const slices: { top: number; height: number }[] = [];
  let top = 0;

  while (top < total) {
    const offset = slices.length ? margin : 0;
    const limit = top + PAGE_H - offset - margin;
    let cut = total;

    if (total > limit) {
      cut = limit;
      let moved = true;
      while (moved) {
        moved = false;
        for (const b of blocks) {
          // Only move a block if it fits on a page by itself
          if (b.top < cut && b.bottom > cut && b.top > top) {
            cut = b.top;
            moved = true;
          }
        }
      }
    }

    slices.push({ top, height: cut - top });
    top = cut;
  }

  return slices;
};

const renderHtmlToPdf = async (html: string): Promise<Blob> => {
  // Strip scripts and event handlers: this HTML comes from an uploaded file
  const safeHtml = DOMPurify.sanitize(html, { WHOLE_DOCUMENT: true });
  const { default: html2canvas } = await import("html2canvas");

  const iframe = document.createElement("iframe");
  iframe.style.cssText = `position:fixed;left:-9999px;top:0;width:${PAGE_W}px;height:${PAGE_H}px;border:none;`;
  document.body.appendChild(iframe);

  try {
    const doc = iframe.contentDocument!;
    doc.open();
    doc.write(`<!DOCTYPE html>${safeHtml}`);
    doc.close();

    // Wait for images and fonts (avoids relying on a load event that may have fired)
    await Promise.all(
      Array.from(doc.images).map((img) => img.decode().catch(() => undefined))
    );
    await doc.fonts.ready;

    const body = doc.body;
    const total = body.scrollHeight;
    iframe.style.height = `${total}px`;

    const margin = 60;
    const pdf = new jsPDF({ unit: "px", format: [PAGE_W, PAGE_H] });
    const slices = findPageBreaks(body, total, margin);

    for (let i = 0; i < slices.length; i++) {
      const { top, height } = slices[i];
      const canvas = await html2canvas(body, {
        scale: 2,
        useCORS: true,
        windowWidth: PAGE_W,
        windowHeight: total,
        y: top,
        height,
        backgroundColor: "#ffffff",
      });
      if (i > 0) pdf.addPage();
      pdf.addImage(
        canvas.toDataURL("image/jpeg", 0.95),
        "JPEG",
        0,
        i === 0 ? 0 : margin,
        PAGE_W,
        height
      );
    }

    return pdf.output("blob");
  } finally {
    iframe.remove();
  }
};

// ─────────────────────────────────────────────
// WORD → PDF
// ─────────────────────────────────────────────
export const wordToPDF = async (item: FileItem): Promise<Blob> => {
  const arrayBuffer = await item.file.arrayBuffer();
  const { value } = await mammoth.convertToHtml({ arrayBuffer });

  return renderHtmlToPdf(`
    <html><head><meta charset="utf-8"/><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { font-family: 'Times New Roman', Times, serif; font-size: 12pt;
             line-height: 1.6; color: #000; padding: 60px 70px;
             width: ${PAGE_W}px; background: #fff; overflow-wrap: break-word; }
      h1 { font-size: 20pt; margin: 16px 0 8px; }
      h2 { font-size: 16pt; margin: 14px 0 6px; }
      h3 { font-size: 13pt; margin: 12px 0 4px; }
      p  { margin-bottom: 8px; }
      ul, ol { margin: 8px 0 8px 24px; }
      li { margin-bottom: 4px; }
      table { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 10pt; }
      th, td { border: 1px solid #555; padding: 5px 8px; text-align: left; vertical-align: top; }
      th { background: #e8e8e8; }
      img { max-width: 100%; height: auto; }
    </style></head><body>${value}</body></html>
  `);
};

// ─────────────────────────────────────────────
// HTML → PDF
// ─────────────────────────────────────────────
export const htmlToPDF = async (item: FileItem): Promise<Blob> =>
  renderHtmlToPdf(await item.file.text());

// ─────────────────────────────────────────────
// PDF TEXT LAYOUT
// Shared by PDF → Word and PDF → Excel
// ─────────────────────────────────────────────
interface Cell {
  x: number;
  text: string;
}
interface Row {
  y: number;
  size: number;
  cells: Cell[];
}

const extractRows = async (page: any): Promise<Row[]> => {
  const content = await page.getTextContent();
  const items = content.items
    .filter((i: any) => i.str?.trim())
    .map((i: any) => ({
      str: i.str as string,
      x: i.transform[4] as number,
      y: i.transform[5] as number,
      width: i.width as number,
      size: Math.abs(i.transform[3]) || i.height || 10,
    }))
    .sort((a: any, b: any) => b.y - a.y);

  // Cluster by baseline with tolerance, so slight offsets stay on one row
  const lines: (typeof items)[] = [];
  for (const it of items) {
    const line = lines[lines.length - 1];
    if (line && Math.abs(line[0].y - it.y) <= it.size * 0.4) line.push(it);
    else lines.push([it]);
  }

  return lines.map((line) => {
    line.sort((a: any, b: any) => a.x - b.x);
    const cells: Cell[] = [];
    let end = 0;

    for (const it of line) {
      const gap = it.x - end;
      const last = cells[cells.length - 1];
      if (!last || gap > it.size * 1.2) {
        cells.push({ x: it.x, text: it.str });
      } else {
        const needsSpace =
          gap > it.size * 0.15 && !/\s$/.test(last.text) && !/^\s/.test(it.str);
        last.text += (needsSpace ? " " : "") + it.str;
      }
      end = it.x + it.width;
    }

    return {
      y: line[0].y,
      size: Math.max(...line.map((i: any) => i.size)),
      cells: cells.map((c) => ({ x: c.x, text: c.text.trim() })),
    };
  });
};

const extractPages = async (arrayBuffer: ArrayBuffer): Promise<Row[][]> => {
  const pdf = await loadPdf(arrayBuffer);
  try {
    const pages: Row[][] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      pages.push(await extractRows(await pdf.getPage(i)));
    }
    if (pages.every((p) => p.length === 0)) {
      throw new Error("No selectable text found. This PDF is likely scanned and needs OCR.");
    }
    return pages;
  } finally {
    await pdf.destroy();
  }
};

export const extractTextFromPDF = async (
  arrayBuffer: ArrayBuffer
): Promise<string> => {
  const pages = await extractPages(arrayBuffer);
  return pages
    .map((rows) => rows.map((r) => r.cells.map((c) => c.text).join("\t")).join("\n"))
    .join("\n\n--- Page Break ---\n\n");
};

// ─────────────────────────────────────────────
// PDF → WORD
// Headings are detected by font size
// ─────────────────────────────────────────────
export const pdfToWord = async (item: FileItem): Promise<Blob> => {
  const pages = await extractPages(await item.file.arrayBuffer());
  const { Document, Packer, Paragraph, TextRun, HeadingLevel } =
    await import("docx");

  const sizes = pages.flat().map((r) => r.size).sort((a, b) => a - b);
  const bodySize = sizes[Math.floor(sizes.length / 2)];

  const children = pages.flatMap((rows, pageIndex) =>
    rows.map((row, rowIndex) => {
      const text = row.cells.map((c) => c.text).join("\t");
      const isHeading = row.size >= bodySize * 1.2 && text.length < 120;
      return new Paragraph({
        pageBreakBefore: pageIndex > 0 && rowIndex === 0,
        heading: isHeading ? HeadingLevel.HEADING_2 : undefined,
        children: [new TextRun({ text, size: isHeading ? 28 : 24 })],
        spacing: { after: 160 },
      });
    })
  );

  return Packer.toBlob(new Document({ sections: [{ children }] }));
};

// ─────────────────────────────────────────────
// PDF → EXCEL
// Aligns cells to shared column positions
// ─────────────────────────────────────────────
const toCellValue = (text: string): string | number => {
  // Leading zeros and very long numbers stay as text (IDs, phone numbers)
  const isNumber = /^-?([1-9]\d{0,2}(,\d{3})+|[1-9]\d*|0)(\.\d+)?$/.test(text);
  return isNumber && text.replace(/\D/g, "").length <= 15
    ? Number(text.replace(/,/g, ""))
    : text;
};

export const pdfToExcel = async (item: FileItem): Promise<Blob> => {
  const pages = await extractPages(await item.file.arrayBuffer());
  const workbook = new ExcelJS.Workbook();

  pages.forEach((rows, pageIndex) => {
    const worksheet = workbook.addWorksheet(`Page ${pageIndex + 1}`);

    const columns: number[] = [];
    rows
      .filter((r) => r.cells.length > 1)
      .flatMap((r) => r.cells.map((c) => c.x))
      .sort((a, b) => a - b)
      .forEach((x) => {
        if (!columns.length || x - columns[columns.length - 1] > 15) columns.push(x);
      });

    rows.forEach((row) => {
      const values: (string | number)[] = [];
      row.cells.forEach((cell) => {
        let col = 0;
        while (col + 1 < columns.length && columns[col + 1] <= cell.x + 7) col++;
        while (values[col] !== undefined) col++;
        values[col] = toCellValue(cell.text);
      });
      worksheet.addRow(Array.from(values, (v) => v ?? ""));
    });

    worksheet.columns.forEach((col) => {
      let maxLen = 10;
      col.eachCell?.({ includeEmpty: false }, (cell) => {
        maxLen = Math.max(maxLen, String(cell.value ?? "").length + 2);
      });
      col.width = Math.min(maxLen, 50);
    });
  });

  const buffer = await workbook.xlsx.writeBuffer();
  return new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
};

// ─────────────────────────────────────────────
// EXCEL → PDF
// ─────────────────────────────────────────────
const formatValue = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) {
    return value.toLocaleDateString("en-PH", { timeZone: "UTC" });
  }
  if (typeof value === "object") {
    const v = value as any;
    if (v.richText) return v.richText.map((t: any) => t.text).join("");
    if (v.hyperlink) return formatValue(v.text);
    if (v.error) return v.error;
    return formatValue(v.result);
  }
  return String(value);
};

export const excelToPDF = async (item: FileItem): Promise<Blob> => {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await item.file.arrayBuffer());

  const pdf = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  let pagesUsed = 0;

  workbook.eachSheet((worksheet) => {
    if (worksheet.state !== "visible") return;

    const rows: string[][] = [];
    worksheet.eachRow({ includeEmpty: false }, (row) => {
      rows.push(
        Array.from({ length: worksheet.columnCount }, (_, i) => {
          const cell = row.getCell(i + 1);
          if (cell.isMerged && cell.master.address !== cell.address) return "";
          // The built-in PDF font has no peso sign
          return formatValue(cell.value).replace(/₱/g, "PHP ");
        })
      );
    });
    if (rows.length === 0) return;

    if (pagesUsed++ > 0) pdf.addPage();

    autoTable(pdf, {
      head: [rows[0]],
      body: rows.slice(1),
      startY: 18,
      theme: "grid",
      horizontalPageBreak: worksheet.columnCount > 12,
      styles: { fontSize: 8, cellPadding: 2, overflow: "linebreak", valign: "middle" },
      headStyles: { fillColor: [67, 56, 202], textColor: 255, fontStyle: "bold", fontSize: 8.5 },
      alternateRowStyles: { fillColor: [245, 245, 255] },
      margin: { top: 18, left: 14, right: 14 },
      didDrawPage: () => {
        pdf.setFontSize(13);
        pdf.setFont("helvetica", "bold");
        pdf.setTextColor(30, 30, 30);
        pdf.text(worksheet.name, 14, 12);
      },
    });
  });

  if (pagesUsed === 0) throw new Error("The workbook has no data to convert");
  return pdf.output("blob");
};

// ─────────────────────────────────────────────
// IMAGES → PDF
// JPG/WebP/GIF/BMP are redrawn so EXIF rotation applies
// ─────────────────────────────────────────────
const normalizeImage = async (file: File) => {
  if (file.type === "image/png") {
    return { bytes: await file.arrayBuffer(), isPng: true };
  }
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas context unavailable");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const blob = await canvasToBlob(canvas, "image/jpeg", 0.92);
  return { bytes: await blob.arrayBuffer(), isPng: false };
};

export const imagesToPDF = async (fileItems: FileItem[]): Promise<Blob> => {
  const pdfDoc = await PDFDocument.create();
  const margin = 40;

  for (const item of fileItems) {
    const { bytes, isPng } = await normalizeImage(item.file);
    const image = isPng ? await pdfDoc.embedPng(bytes) : await pdfDoc.embedJpg(bytes);

    const landscape = image.width > image.height;
    const pageW = landscape ? 842 : 595;
    const pageH = landscape ? 595 : 842;
    const ratio = Math.min(
      1,
      (pageW - margin * 2) / image.width,
      (pageH - margin * 2) / image.height
    );
    const width = image.width * ratio;
    const height = image.height * ratio;

    pdfDoc.addPage([pageW, pageH]).drawImage(image, {
      x: (pageW - width) / 2,
      y: (pageH - height) / 2,
      width,
      height,
    });
  }

  return toPdfBlob(await pdfDoc.save());
};

// ─────────────────────────────────────────────
// COMBINE PDFs
// ─────────────────────────────────────────────
export const combinePDFs = async (fileItems: FileItem[]): Promise<Blob> => {
  const mergedPdf = await PDFDocument.create();

  for (const item of fileItems) {
    try {
      const pdf = await PDFDocument.load(await item.file.arrayBuffer());
      const pages = await mergedPdf.copyPages(pdf, pdf.getPageIndices());
      pages.forEach((page) => mergedPdf.addPage(page));
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(`Could not merge "${item.name}": ${reason}`);
    }
  }

  return toPdfBlob(await mergedPdf.save());
};

// ─────────────────────────────────────────────
// PDF → PPTX (Next.js API route)
// ─────────────────────────────────────────────
export const pdfToPPTX = async (
  item: FileItem,
  mode: "image" | "text" | "hybrid" = "image",
  dpi: number = 150,
  pages?: string
): Promise<Blob> => {
  const formData = new FormData();
  formData.append("file", item.file);
  formData.append("mode", mode);
  formData.append("dpi", String(dpi));
  if (pages?.trim()) formData.append("pages", pages.trim());

  const res = await fetch("/api/pdf-to-pptx", { method: "POST", body: formData });

  if (!res.ok) {
    const err = await res.json().catch(() => null);
    throw new Error(err?.error || `PPTX conversion failed (${res.status})`);
  }

  return res.blob();
};

// ─────────────────────────────────────────────
// PDF → IMAGE (single image, or ZIP for multiple pages)
// ─────────────────────────────────────────────
export const pdfToImages = async (
  item: FileItem,
  format: "png" | "jpeg" = "png",
  scale: number = 2
): Promise<Blob> => {
  const pdf = await loadPdf(await item.file.arrayBuffer());
  const mime = format === "png" ? "image/png" : "image/jpeg";
  const ext = format === "png" ? "png" : "jpg";
  const baseName = item.name.replace(/\.[^/.]+$/, "");

  const renderPage = async (pageNum: number): Promise<Blob> => {
    const page = await pdf.getPage(pageNum);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas context unavailable");

    if (format === "jpeg") {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }

    await page.render({ canvasContext: ctx, viewport }).promise;
    const blob = await canvasToBlob(canvas, mime, format === "jpeg" ? 0.92 : undefined);
    canvas.width = canvas.height = 0; // release memory on long PDFs
    return blob;
  };

  try {
    if (pdf.numPages === 1) return await renderPage(1);

    const { default: JSZip } = await import("jszip");
    const zip = new JSZip();
    const digits = Math.max(2, String(pdf.numPages).length);

    for (let n = 1; n <= pdf.numPages; n++) {
      zip.file(`${baseName}_page${String(n).padStart(digits, "0")}.${ext}`, await renderPage(n));
    }
    return await zip.generateAsync({ type: "blob" });
  } finally {
    await pdf.destroy();
  }
};