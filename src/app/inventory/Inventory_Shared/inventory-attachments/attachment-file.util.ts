import { Observable, from, of } from 'rxjs';

// Upload rules shared by Purchase Invoice, Vendor Payment, Customer Receipt
// and Debit Note. The API repeats the type and 5 MB checks.
const MB = 1024 * 1024;

export const ATTACHMENT_EXTENSIONS = ['pdf', 'jpg', 'jpeg', 'png'];
export const ATTACHMENT_ACCEPT = ATTACHMENT_EXTENSIONS.map(ext => `.${ext}`).join(',');
export const ATTACHMENT_MAX_FILES = 5;
/** Largest file that is stored. */
export const ATTACHMENT_MAX_BYTES = 5 * MB;
/** Largest file accepted for compression. */
export const ATTACHMENT_MAX_ORIGINAL_BYTES = 25 * MB;

// Photos above this are compressed even though they are within the limit.
const COMPRESS_ABOVE_BYTES = 1 * MB;
const COMPRESS_MAX_SIDE_PX = 2400;

export function attachmentExtension(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot < 0 ? '' : fileName.slice(dot + 1).toLowerCase();
}

/** Why this file cannot be attached, or '' when it can. */
export function attachmentProblem(file: File): string {
  const ext = attachmentExtension(file.name);
  if (!ATTACHMENT_EXTENSIONS.includes(ext)) return `${file.name}: ".${ext}" is not allowed (only PDF, JPG, PNG).`;
  if (!file.size) return `${file.name}: the file is empty.`;
  return file.size > ATTACHMENT_MAX_ORIGINAL_BYTES ? `${file.name}: the file is above 25 MB.` : '';
}

/** A PDF above 5 MB. It is compressed when picked, before the entry is saved. */
export function needsPdfCompression(file: File): boolean {
  return attachmentExtension(file.name) === 'pdf' && file.size > ATTACHMENT_MAX_BYTES;
}

// Size of the PDF as picked, to recognise the same file when it is picked again.
const originalSizes = new WeakMap<File, number>();

export function isSameAttachment(listed: File, picked: File): boolean {
  return listed.name === picked.name && (originalSizes.get(listed) ?? listed.size) === picked.size;
}

/** Compresses the PDFs above 5 MB; other files are returned unchanged, in the same order. */
export async function compressLargePdfs(files: File[]): Promise<{ files: File[]; problems: string[] }> {
  const ready: File[] = [];
  const problems: string[] = [];
  for (const file of files) {
    if (!needsPdfCompression(file)) { ready.push(file); continue; }
    try {
      const { compressPdf } = await import('./pdf-compress.util');
      const small = await compressPdf(file, ATTACHMENT_MAX_BYTES);
      if (small) {
        originalSizes.set(small, file.size);
        ready.push(small);
      } else {
        problems.push(`${file.name}: could not be compressed below 5 MB. Split it into smaller PDFs or scan at lower quality.`);
      }
    } catch (err) {
      problems.push((err as Error)?.name === 'PasswordException'
        ? `${file.name}: the PDF has a password. Remove the password and attach it again.`
        : `${file.name}: the PDF could not be compressed. Scan at lower quality and attach it again.`);
    }
  }
  return { files: ready, problems };
}

/** The file to upload: large photos are compressed here, PDFs already were when picked. */
export function prepareAttachment(file: File): Observable<File> {
  if (attachmentExtension(file.name) === 'pdf' || file.size <= COMPRESS_ABOVE_BYTES) return of(file);
  return from(compressPhoto(file));
}

async function compressPhoto(file: File): Promise<File> {
  let smallest: Blob | null = null;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    try {
      let side = COMPRESS_MAX_SIDE_PX;
      for (const quality of [0.82, 0.7, 0.6]) {
        const blob = await drawJpeg(bitmap, side, quality);
        if (blob && (!smallest || blob.size < smallest.size)) smallest = blob;
        if (smallest && smallest.size <= ATTACHMENT_MAX_BYTES) break;
        side = Math.round(side * 0.75);
      }
    } finally {
      bitmap.close();
    }
  } catch {
    smallest = null; // unreadable photo: fall through to the size check below
  }

  if (smallest && smallest.size < file.size && smallest.size <= ATTACHMENT_MAX_BYTES) {
    return new File([smallest], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
  }
  if (file.size <= ATTACHMENT_MAX_BYTES) return file;
  throw new Error(`${file.name}: could not be compressed below 5 MB.`);
}

function drawJpeg(bitmap: ImageBitmap, maxSide: number, quality: number): Promise<Blob | null> {
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.resolve(null);
  // JPG has no transparency; without this a transparent PNG turns black.
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
}

/** "PI-0001/2", or "File 2" while the document has no number yet. */
export function attachmentLabel(docNumber: string, seqNo: number): string {
  const no = docNumber.trim();
  return no ? `${no}/${seqNo}` : `File ${seqNo}`;
}

/** Count the next file gets; the API numbers files the same way. */
export function nextAttachmentSeq(saved: { seqNo?: number | null }[]): number {
  return saved.reduce((max, a) => Math.max(max, Number(a.seqNo) || 0), 0) + 1;
}

export function attachmentSize(bytes: number | null | undefined): string {
  if (!bytes) return '';
  return bytes >= MB ? `${(bytes / MB).toFixed(2)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
