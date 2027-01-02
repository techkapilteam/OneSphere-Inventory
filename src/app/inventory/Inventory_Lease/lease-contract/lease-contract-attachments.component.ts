import { CommonModule } from '@angular/common';
import { Component, OnDestroy, effect, inject, input, signal } from '@angular/core';
import { DomSanitizer, SafeResourceUrl, SafeUrl } from '@angular/platform-browser';
import { Observable, concat, defer, finalize, last, map, of, tap } from 'rxjs';
import { LeaseService } from '../shared/lease.service';
import { LeaseAttachment } from '../shared/lease.models';

/**
 * 367: the signed contract file(s) of a lease contract.
 * - Files picked are kept here ("pending") and can be OPENED before saving (local preview, nothing uploaded).
 * - The screen saves the contract first, then calls uploadPending(contractId): each file goes to S3
 *   (module LeaseContractAttachment) and is linked to the contract. Up to 5 files.
 * - readonly = true: list + preview only (used in the contracts list).
 */
@Component({
  selector: 'app-lease-contract-attachments',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './lease-contract-attachments.component.html',
  styles: [`
    .lca-box { border: 1px dashed #cbd5e1; border-radius: 8px; background: #f8fafc; padding: 8px 10px; min-height: 60px; }
    .lca-box.is-missing { border-color: #dc2626; background: #fef2f2; }
    .lca-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .lca-picker { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; padding: 4px 10px;
                  border: 1px solid #dbe8f9; border-radius: 7px; background: #fff; font-size: 12px; font-weight: 600; color: #1d4ed8; }
    .lca-picker input { display: none; }
    .lca-picker.is-disabled { opacity: .55; cursor: not-allowed; }
    .lca-state { font-size: 11px; color: #64748b; font-weight: 600; }
    .lca-row { display: flex; align-items: center; gap: 6px; margin-top: 6px; }
    .lca-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px;
                border: 0; background: transparent; color: #1d4ed8; text-align: left; cursor: pointer; padding: 0; }
    .lca-pending { color: #92400e; }
    .lca-tag { font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 999px; background: #fef3c7; color: #92400e; }
    .lca-empty { font-size: 11px; color: #64748b; }
    .lca-modal { width: min(960px, calc(100vw - 32px)); }
    .lca-frame { width: 100%; height: 70vh; border: 0; }
    .lca-img { display: block; max-width: 100%; max-height: 70vh; margin: 0 auto; }
  `]
})
export class LeaseContractAttachmentsComponent implements OnDestroy {
  private readonly api = inject(LeaseService);
  private readonly sanitizer = inject(DomSanitizer);

  /** 0 = contract not saved yet. */
  readonly contractId = input<number>(0);
  readonly contractNo = input<string>('');
  readonly readonly = input<boolean>(false);
  /** Shows the "required" hint (the screen sets it when Activate is refused for a missing file). */
  readonly required = input<boolean>(false);

  readonly maxFiles = 5;
  readonly maxBytes = 10 * 1024 * 1024;
  readonly acceptAttr = '.pdf,.jpg,.jpeg,.png';

  readonly attachments = signal<LeaseAttachment[]>([]);
  readonly pendingFiles = signal<File[]>([]);
  readonly loading = signal(false);
  readonly busy = signal(false);
  readonly deletingId = signal<number | null>(null);
  readonly error = signal('');
  readonly showMissing = signal(false);

  readonly previewOpen = signal(false);
  readonly previewName = signal('');
  readonly previewLoading = signal(false);
  readonly previewError = signal('');
  readonly previewKind = signal<'image' | 'pdf' | 'other' | null>(null);
  readonly previewImgUrl = signal<SafeUrl | null>(null);
  readonly previewFrameUrl = signal<SafeResourceUrl | null>(null);
  private previewObjectUrl: string | null = null;

  private loadedFor = -1;

  constructor() {
    effect(() => {
      const id = this.contractId();
      if (id === this.loadedFor) return;
      this.loadedFor = id;
      this.attachments.set([]);
      if (id > 0) this.load(id);
    });
  }

  // ── for the screen ───────────────────────────────────────────────────────
  hasAny(): boolean { return this.attachments().length + this.pendingFiles().length > 0; }
  hasPending(): boolean { return this.pendingFiles().length > 0; }
  isBusy(): boolean { return this.busy() || this.loading(); }
  markMissing(on: boolean): void { this.showMissing.set(on); }

  /** Clears picked files (after a save, or Clear on the screen). */
  reset(): void {
    this.pendingFiles.set([]);
    this.error.set('');
    this.showMissing.set(false);
  }

  /** Uploads every picked file to the saved contract, one after another. Emits the final list. */
  uploadPending(contractId: number): Observable<LeaseAttachment[]> {
    const files = this.pendingFiles();
    if (!files.length || !contractId) return of(this.attachments());
    this.busy.set(true);
    this.error.set('');
    const steps = files.map(file => defer(() => this.api.uploadContractAttachment(contractId, file)).pipe(
      tap(res => {
        if (res.data) this.attachments.update(list => [...list, res.data!]);
        this.pendingFiles.update(list => list.filter(f => f !== file));
      })
    ));
    return concat(...steps).pipe(
      last(undefined, null),
      map(() => this.attachments()),
      finalize(() => this.busy.set(false))
    );
  }

  // ── picking ──────────────────────────────────────────────────────────────
  onFileSelected(event: Event): void {
    const inputEl = event.target as HTMLInputElement;
    const picked = Array.from(inputEl.files ?? []);
    inputEl.value = '';
    this.error.set('');
    for (const file of picked) {
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      if (!['pdf', 'jpg', 'jpeg', 'png'].includes(ext)) { this.error.set(`${file.name}: only PDF, JPG or PNG.`); continue; }
      if (file.size > this.maxBytes) { this.error.set(`${file.name}: larger than 10 MB.`); continue; }
      if (this.attachments().length + this.pendingFiles().length >= this.maxFiles) {
        this.error.set(`Only ${this.maxFiles} files per contract.`); break;
      }
      this.pendingFiles.update(list => [...list, file]);
      this.showMissing.set(false);
    }
  }

  removePending(index: number): void {
    this.pendingFiles.update(list => list.filter((_, i) => i !== index));
  }

  remove(a: LeaseAttachment): void {
    const id = this.contractId();
    if (!id || !window.confirm(`Remove ${a.fileName}?`)) return;
    this.deletingId.set(a.id);
    this.api.deleteContractAttachment(id, a.id).subscribe({
      next: () => { this.deletingId.set(null); this.attachments.update(list => list.filter(x => x.id !== a.id)); },
      error: err => { this.deletingId.set(null); this.error.set(LeaseService.errorMessage(err)); }
    });
  }

  pendingLabel(i: number): string {
    const no = this.contractNo();
    return no ? `${no}/${this.attachments().length + i + 1} · ${this.pendingFiles()[i].name}` : this.pendingFiles()[i].name;
  }

  // ── preview ──────────────────────────────────────────────────────────────
  /** A picked file opens from the browser: nothing is uploaded. */
  previewPending(file: File): void {
    this.openPreview(file.name);
    this.showBlob(file, file.name);
  }

  previewSaved(a: LeaseAttachment): void {
    this.openPreview(a.fileName);
    this.api.downloadContractAttachment(a.fileKey).subscribe({
      next: blob => this.showBlob(blob, a.fileName),
      error: err => { this.previewLoading.set(false); this.previewError.set(LeaseService.errorMessage(err) || 'Could not load the file.'); }
    });
  }

  downloadPreview(): void {
    if (!this.previewObjectUrl) return;
    const link = document.createElement('a');
    link.href = this.previewObjectUrl;
    link.download = this.previewName() || 'contract';
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  closePreview(): void {
    this.previewOpen.set(false);
    this.previewImgUrl.set(null);
    this.previewFrameUrl.set(null);
    this.previewKind.set(null);
    this.revoke();
  }

  ngOnDestroy(): void { this.revoke(); }

  private openPreview(name: string): void {
    this.closePreview();
    this.previewOpen.set(true);
    this.previewLoading.set(true);
    this.previewError.set('');
    this.previewName.set(name);
  }

  private showBlob(blob: Blob, name: string): void {
    const ext = (name.split('.').pop() || '').toLowerCase();
    const kind = ext === 'pdf' ? 'pdf' : ['jpg', 'jpeg', 'png'].includes(ext) ? 'image' : 'other';
    this.revoke();
    const typed = kind === 'pdf' && blob.type !== 'application/pdf' ? new Blob([blob], { type: 'application/pdf' }) : blob;
    this.previewObjectUrl = URL.createObjectURL(typed);
    this.previewKind.set(kind);
    if (kind === 'pdf') this.previewFrameUrl.set(this.sanitizer.bypassSecurityTrustResourceUrl(this.previewObjectUrl));
    if (kind === 'image') this.previewImgUrl.set(this.sanitizer.bypassSecurityTrustUrl(this.previewObjectUrl));
    this.previewLoading.set(false);
  }

  private revoke(): void {
    if (this.previewObjectUrl) URL.revokeObjectURL(this.previewObjectUrl);
    this.previewObjectUrl = null;
  }

  private load(id: number): void {
    this.loading.set(true);
    this.api.getContractAttachments(id).subscribe({
      next: res => { this.loading.set(false); if (id === this.contractId()) this.attachments.set(res.data ?? []); },
      error: err => { this.loading.set(false); this.error.set(LeaseService.errorMessage(err)); }
    });
  }
}