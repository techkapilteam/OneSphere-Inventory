import { CommonModule } from '@angular/common';
import { Component, OnDestroy, effect, inject, input, output, signal } from '@angular/core';
import { DomSanitizer, SafeUrl } from '@angular/platform-browser';
import { LeaseService } from '../shared/lease.service';
import { LeaseAttachment, LeaseMovementPhotoGroup } from '../shared/lease.models';

/**
 * 369: photos of the assets on one challan / return note (up to 5 per asset).
 * Opened from "Challans & Return Notes" (camera button). Shows each asset's photos as
 * thumbnails; click one to see it large. While the challan is posted, photos can be
 * added or removed. Files: S3 module LeaseMovementPhotos.
 */
@Component({
  selector: 'app-lease-movement-photos',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './lease-movement-photos.component.html',
  styles: [`
    .lmp-modal { width: min(980px, calc(100vw - 32px)); }
    .lmp-asset { border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px 10px; margin-bottom: 10px; background: #f8fafc; }
    .lmp-asset-hdr { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
    .lmp-strip { display: flex; flex-wrap: wrap; gap: 8px; }
    .lmp-thumb { position: relative; width: 112px; height: 84px; border: 1px solid #cbd5e1; border-radius: 6px; overflow: hidden;
                 background: #fff; display: flex; align-items: center; justify-content: center; cursor: pointer; }
    .lmp-thumb img { width: 100%; height: 100%; object-fit: cover; }
    .lmp-del { position: absolute; top: 2px; right: 2px; border: 0; border-radius: 4px; background: rgba(255,255,255,.9);
               color: #b91c1c; cursor: pointer; padding: 1px 4px; font-size: 11px; }
    .lmp-picker { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; padding: 4px 10px;
                  border: 1px solid #dbe8f9; border-radius: 7px; background: #fff; font-size: 12px; font-weight: 600; color: #1d4ed8; }
    .lmp-picker input { display: none; }
    .lmp-picker.is-disabled { opacity: .55; cursor: not-allowed; }
    .lmp-big { display: block; max-width: 100%; max-height: 72vh; margin: 0 auto; }
  `]
})
export class LeaseMovementPhotosComponent implements OnDestroy {
  private readonly api = inject(LeaseService);
  private readonly sanitizer = inject(DomSanitizer);

  readonly movementId = input<number>(0);
  readonly movementNo = input<string>('');
  /** false for a cancelled challan: view only. */
  readonly editable = input<boolean>(true);
  readonly closed = output<void>();

  readonly maxPerAsset = 5;
  readonly maxBytes = 10 * 1024 * 1024;
  readonly acceptAttr = '.jpg,.jpeg,.png,.webp';

  readonly groups = signal<LeaseMovementPhotoGroup[]>([]);
  readonly loading = signal(false);
  readonly busyItem = signal<number | null>(null);
  readonly error = signal('');
  /** photo id -> thumbnail URL */
  readonly thumbs = signal<Record<number, SafeUrl>>({});
  readonly big = signal<{ url: SafeUrl; name: string; raw: string } | null>(null);
  private objectUrls = new Map<number, string>();

  constructor() {
    effect(() => {
      const id = this.movementId();
      if (id > 0) this.load(id);
    });
  }

  load(id = this.movementId()): void {
    this.loading.set(true);
    this.error.set('');
    this.api.getMovementPhotos(id).subscribe({
      next: res => {
        this.loading.set(false);
        this.groups.set(res.data ?? []);
        for (const g of this.groups()) for (const p of g.photos) this.loadThumb(p);
      },
      error: err => { this.loading.set(false); this.error.set(LeaseService.errorMessage(err)); }
    });
  }

  assetLabel(g: LeaseMovementPhotoGroup): string {
    return `${g.sno}. ${g.productName ?? ''} · ${g.serialNo || g.assetRef || '-'}`;
  }

  onPick(g: LeaseMovementPhotoGroup, event: Event): void {
    const el = event.target as HTMLInputElement;
    const files = Array.from(el.files ?? []);
    el.value = '';
    this.error.set('');
    const room = this.maxPerAsset - g.photos.length;
    const ok = files.filter(f => {
      const ext = (f.name.split('.').pop() || '').toLowerCase();
      if (!['jpg', 'jpeg', 'png', 'webp'].includes(ext)) { this.error.set(`${f.name}: only JPG, PNG or WEBP.`); return false; }
      if (f.size > this.maxBytes) { this.error.set(`${f.name}: larger than 10 MB.`); return false; }
      return true;
    }).slice(0, Math.max(room, 0));
    if (files.length > room) this.error.set(`Up to ${this.maxPerAsset} photos per asset.`);
    this.uploadNext(g, ok);
  }

  private uploadNext(g: LeaseMovementPhotoGroup, files: File[]): void {
    const file = files.shift();
    if (!file) { this.busyItem.set(null); return; }
    this.busyItem.set(g.movementItemId);
    this.api.uploadMovementPhoto(g.movementItemId, file).subscribe({
      next: res => {
        if (res.data) {
          const saved = res.data;
          this.groups.update(list => list.map(x => x.movementItemId === g.movementItemId ? { ...x, photos: [...x.photos, saved] } : x));
          this.loadThumb(saved);
        }
        this.uploadNext(this.groups().find(x => x.movementItemId === g.movementItemId) ?? g, files);
      },
      error: err => { this.busyItem.set(null); this.error.set(LeaseService.errorMessage(err)); }
    });
  }

  remove(g: LeaseMovementPhotoGroup, p: LeaseAttachment, event: Event): void {
    event.stopPropagation();
    if (!window.confirm(`Remove ${p.fileName}?`)) return;
    this.api.deleteMovementPhoto(g.movementItemId, p.id).subscribe({
      next: () => this.groups.update(list => list.map(x => x.movementItemId === g.movementItemId
        ? { ...x, photos: x.photos.filter(y => y.id !== p.id) } : x)),
      error: err => this.error.set(LeaseService.errorMessage(err))
    });
  }

  open(p: LeaseAttachment): void {
    const raw = this.objectUrls.get(p.id);
    if (raw) this.big.set({ url: this.sanitizer.bypassSecurityTrustUrl(raw), name: p.fileName, raw });
  }

  download(): void {
    const b = this.big();
    if (!b) return;
    const a = document.createElement('a');
    a.href = b.raw;
    a.download = b.name.replace(/\//g, '_');
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  close(): void { this.big.set(null); this.closed.emit(); }

  ngOnDestroy(): void {
    for (const u of this.objectUrls.values()) URL.revokeObjectURL(u);
    this.objectUrls.clear();
  }

  private loadThumb(p: LeaseAttachment): void {
    if (this.objectUrls.has(p.id)) return;
    this.api.downloadMovementPhoto(p.fileKey).subscribe({
      next: blob => {
        const url = URL.createObjectURL(blob);
        this.objectUrls.set(p.id, url);
        this.thumbs.update(t => ({ ...t, [p.id]: this.sanitizer.bypassSecurityTrustUrl(url) }));
      },
      error: () => { /* thumbnail stays as an icon */ }
    });
  }
}