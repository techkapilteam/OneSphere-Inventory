import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, OnChanges, Output, SimpleChanges, inject, signal } from '@angular/core';
import { EMPTY, Observable, catchError, concatMap, from, map, of, switchMap, toArray } from 'rxjs';
import { InventoryTransactionsService, TransactionAttachment, TransactionAttachmentDocType } from '../inventory-transactions.service';
import {
  ATTACHMENT_ACCEPT, ATTACHMENT_MAX_FILES, attachmentLabel, attachmentProblem, attachmentSize,
  compressLargePdfs, isSameAttachment, needsPdfCompression, nextAttachmentSeq, prepareAttachment
} from './attachment-file.util';

export type AttachmentTarget = { id: number; number: string };
type FailedUpload = { target: AttachmentTarget; file: File; message: string };

// Upload box of Vendor Payment, Customer Receipt and Debit Note, same look as
// the Supplier / Vendor certificate upload.
//   docId = 0  new entry: picked files wait here, and the screen calls
//              uploadPendingTo() once the save returns the document.
//   docId > 0  saved document: lists its files, new ones upload straight away.
//   readOnly   only lists the saved files (saved-list popup).
@Component({
  selector: 'app-inventory-attachments',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './inventory-attachments.component.html',
  styles: [`
    :host { display: block; min-width: 0; }
    .att-upload-btn {
      display: flex; align-items: center; gap: 8px; min-height: 38px; margin: 0; padding: 6px 12px;
      border: 1px dashed #94a3b8; border-radius: 8px; background: #f8fafc;
      color: #1e40af; font-size: 13px; font-weight: 500; cursor: pointer;
    }
    .att-upload-btn:hover { background: #eff6ff; border-color: #2563eb; }
    .att-upload-btn.is-disabled { opacity: .6; pointer-events: none; }
    .att-upload-hint { margin-left: auto; color: #64748b; font-size: 11px; font-weight: 400; }
    .att-error { display: block; margin-top: 4px; color: #dc2626; font-size: 12px; }
    .att-list { display: flex; flex-direction: column; gap: 6px; margin: 8px 0 0; padding: 0; list-style: none; }
    .att-list li {
      display: flex; align-items: center; gap: 10px; padding: 6px 10px;
      border: 1px solid #e2e8f0; border-radius: 6px; background: #f8fafc; font-size: 12.5px;
    }
    .att-list li > .pi { color: #2563eb; }
    .att-name { flex: 1 1 auto; min-width: 0; overflow: hidden; color: #1e293b; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
    .att-size { flex: 0 0 auto; color: #64748b; }
    .att-btn {
      display: grid; place-items: center; width: 28px; height: 28px;
      border: 1px solid #cbd5e1; border-radius: 6px; background: #fff; color: #334155; cursor: pointer;
    }
    .att-btn:hover { background: #eff6ff; color: #2563eb; }
    .att-btn.danger:hover { background: #fef2f2; border-color: #fecaca; color: #dc2626; }
  `]
})
export class InventoryAttachmentsComponent implements OnChanges {
  @Input({ required: true }) docType!: TransactionAttachmentDocType;
  @Input() docId = 0;
  /** Number shown against the files; for a new entry, the number it is about to get. */
  @Input() docNumber = '';
  @Input() readOnly = false;
  /** At least one file was uploaded, also after Retry. */
  @Output() readonly uploaded = new EventEmitter<void>();

  private readonly txService = inject(InventoryTransactionsService);

  readonly accept = ATTACHMENT_ACCEPT;
  readonly maxFiles = ATTACHMENT_MAX_FILES;
  readonly sizeLabel = attachmentSize;

  readonly saved = signal<TransactionAttachment[]>([]);
  readonly pending = signal<File[]>([]);
  /** Files of an already saved document that did not upload; kept for Retry. */
  readonly failed = signal<FailedUpload[]>([]);
  readonly loading = signal(false);
  readonly uploading = signal(false);
  readonly error = signal('');
  /** A large PDF is being compressed; the entry must not be saved yet. */
  readonly compressing = signal(false);
  private pickSeq = 0;
  private loadSeq = 0;

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['docId'] || changes['docType']) this.load();
  }

  isPdf(fileName: string): boolean { return fileName.toLowerCase().endsWith('.pdf'); }
  isFull(): boolean { return this.saved().length + this.pending().length >= this.maxFiles; }
  pendingLabel(index: number): string { return attachmentLabel(this.docNumber, nextAttachmentSeq(this.saved()) + index); }

  onFilesSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const picked = Array.from(input.files ?? []);
    input.value = ''; // allow picking the same file again after removing it
    if (!picked.length) return;

    const problems: string[] = [];
    const accepted: File[] = [];
    let room = this.maxFiles - this.saved().length - this.pending().length;
    for (const file of picked) {
      const problem = attachmentProblem(file);
      if (problem) { problems.push(problem); continue; }
      if (this.pending().some(f => isSameAttachment(f, file))) continue; // duplicate
      if (room <= 0) { problems.push(`${file.name}: only ${this.maxFiles} files are allowed.`); continue; }
      accepted.push(file);
      room--;
    }
    this.error.set(problems.join(' '));
    if (!accepted.length) return;
    if (!accepted.some(needsPdfCompression)) { this.addFiles(accepted); return; }

    const seq = ++this.pickSeq;
    this.compressing.set(true);
    compressLargePdfs(accepted).then(result => {
      if (seq !== this.pickSeq) return; // form cleared or another document opened meanwhile
      this.compressing.set(false);
      this.error.set([...problems, ...result.problems].join(' '));
      if (result.files.length) this.addFiles(result.files);
    });
  }

  private addFiles(accepted: File[]): void {
    if (!this.docId) {
      this.pending.update(list => [...list, ...accepted]);
      return;
    }
    const target = { id: this.docId, number: this.docNumber };
    this.uploadAll(accepted.map(file => ({ target, file }))).subscribe(() => {
      if (this.docId === target.id) this.load(false);
    });
  }

  retryFailed(): void {
    const items = this.failed();
    this.failed.set([]);
    this.uploadAll(items).subscribe(() => { if (this.docId) this.load(false); });
  }

  removeFailed(index: number): void {
    this.failed.update(list => list.filter((_, i) => i !== index));
  }

  removePending(index: number): void {
    this.pending.update(list => list.filter((_, i) => i !== index));
    this.error.set('');
  }

  clear(): void {
    this.pickSeq++;
    this.compressing.set(false);
    this.pending.set([]);
    this.error.set('');
  }

  /**
   * Uploads the picked files to each saved document and empties the box.
   * Emits how many uploads failed; those stay in the box with a Retry button.
   */
  uploadPendingTo(targets: AttachmentTarget[]): Observable<number> {
    const files = this.pending();
    this.clear();
    return this.uploadAll(targets.flatMap(target => files.map(file => ({ target, file }))));
  }

  viewPending(file: File): void { this.openBlob(window.open('', '_blank'), file); }

  viewSaved(doc: TransactionAttachment): void {
    // Opened before the download, otherwise the browser blocks it as a popup.
    const tab = window.open('', '_blank');
    this.txService.downloadS3File('InventoryAttachment', doc.fileKey).subscribe({
      next: blob => {
        const type = doc.contentType || blob.type;
        this.openBlob(tab, type && type !== blob.type ? new Blob([blob], { type }) : blob);
      },
      error: () => {
        tab?.close();
        this.error.set(`Could not open ${doc.fileName}.`);
      }
    });
  }

  private openBlob(tab: Window | null, blob: Blob): void {
    if (!tab) {
      this.error.set('Allow popups for this site to view the file.');
      return;
    }
    const url = URL.createObjectURL(blob);
    tab.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  private load(reset = true): void {
    const seq = ++this.loadSeq;
    if (reset) {
      this.saved.set([]);
      this.failed.set([]);
      this.clear();
    }
    this.loading.set(false);
    if (!this.docId) return;
    this.loading.set(true);
    this.txService.getTransactionAttachments(this.docType, this.docId).subscribe({
      next: res => {
        if (seq !== this.loadSeq) return;
        this.loading.set(false);
        this.saved.set(res.data ?? []);
      },
      error: () => {
        if (seq !== this.loadSeq) return;
        this.loading.set(false);
        this.error.set('Could not load the attachments.');
      }
    });
  }

  // One after another, so the counts follow the order the files were picked in.
  private uploadAll(items: { target: AttachmentTarget; file: File }[]): Observable<number> {
    if (!items.length) return of(0);
    const failed: FailedUpload[] = [];
    this.uploading.set(true);
    return from(items).pipe(
      concatMap(({ target, file }) => prepareAttachment(file).pipe(
        switchMap(ready => this.txService.uploadTransactionAttachment(this.docType, target.id, ready)),
        catchError(err => {
          const body = err?.error;
          const message = (typeof body === 'string' && body) || body?.message
            || (err instanceof Error ? err.message : '') || 'Upload failed.';
          failed.push({ target, file, message });
          return EMPTY;
        })
      )),
      toArray(),
      map(() => {
        this.uploading.set(false);
        this.failed.update(list => [...list, ...failed]);
        if (failed.length < items.length) this.uploaded.emit();
        return failed.length;
      })
    );
  }
}
