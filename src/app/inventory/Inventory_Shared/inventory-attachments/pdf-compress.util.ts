import type { PDFDocumentProxy } from 'pdfjs-dist';

// Longest page side in pixels and JPG quality, tried in order until the PDF fits.
const ATTEMPTS = [
  { side: 2200, quality: 0.75 },
  { side: 1800, quality: 0.65 },
  { side: 1500, quality: 0.5 }
];

/**
 * Rebuilds a PDF with every page as a JPG picture. Returns null when it does
 * not fit in maxBytes. Selectable text and digital signatures are lost.
 */
export async function compressPdf(file: File, maxBytes: number): Promise<File | null> {
  const pdfjs = await loadPdfJs();
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false });
  try {
    const source = await task.promise;
    for (const { side, quality } of ATTEMPTS) {
      const blob = await rebuild(source, side, quality, maxBytes);
      if (blob) return new File([blob], file.name, { type: 'application/pdf' });
    }
    return null;
  } finally {
    await task.destroy();
  }
}

// Loaded only when a large PDF is picked. The worker module is imported here
// rather than started from a URL: this app runs inside the Accounts shell, on
// another origin, where a separate worker file would not load.
async function loadPdfJs() {
  // @ts-ignore -- the worker file has no type declarations
  await import('pdfjs-dist/build/pdf.worker.min.mjs');
  return import('pdfjs-dist');
}

async function rebuild(source: PDFDocumentProxy, side: number, quality: number, maxBytes: number): Promise<Blob | null> {
  const { jsPDF } = await import('jspdf');
  let out: InstanceType<typeof jsPDF> | null = null;
  let bytes = 0;

  for (let no = 1; no <= source.numPages; no++) {
    const page = await source.getPage(no);
    const size = page.getViewport({ scale: 1 }); // points
    const viewport = page.getViewport({ scale: side / Math.max(size.width, size.height) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const canvasContext = canvas.getContext('2d');
    if (!canvasContext) throw new Error('Canvas is not available.');

    await page.render({ canvasContext, viewport }).promise;
    const jpg = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    page.cleanup();
    canvas.width = canvas.height = 0; // release the memory now, not at garbage collection
    if (!jpg) throw new Error('Page could not be converted.');

    bytes += jpg.size;
    if (bytes > maxBytes) return null; // already too big, skip the remaining pages

    const format: [number, number] = [size.width, size.height];
    const orientation = size.width > size.height ? 'landscape' : 'portrait';
    if (out) out.addPage(format, orientation);
    else out = new jsPDF({ unit: 'pt', format, orientation });
    out.addImage(new Uint8Array(await jpg.arrayBuffer()), 'JPEG', 0, 0, size.width, size.height, `page-${no}`);
  }

  const blob = out?.output('blob');
  return blob && blob.size <= maxBytes ? blob : null;
}
