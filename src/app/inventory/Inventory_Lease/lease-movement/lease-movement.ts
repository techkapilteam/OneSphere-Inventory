import { CommonModule } from '@angular/common';
import { Component, OnDestroy,OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { NgSelectModule } from '@ng-select/ng-select';
import { DatePickerModule } from 'primeng/datepicker';
import { InventoryScreenShell } from '../../Inventory_Shared/inventory-screen-shell/inventory-screen-shell';
import { createInventoryToast } from '../../Inventory_Shared/inventory-save-toast/inventory-save-toast.component';
import { leaseMovementConfig } from '../shared/lease-screen-configs';
import { LeaseService } from '../shared/lease.service';
import {
  LEASE_STATUS_LABELS, LEASE_TRANSPORT_OPTIONS, LeasableAsset, LeasableSerial, LeaseAsset, LeaseContract,
  LeaseContractListItem, LeaseMovement, LeaseMovementItemRequest, LeaseMovementType, LeaseReturnOutcome
} from '../shared/lease.models';
import { LeaseMovementPhotosComponent } from './lease-movement-photos.component';
import { InventoryExportDocument, InventoryExportService } from '../../Inventory_Shared/inventory-export.service';
/** What the user fills for one asset row. */
interface LmRow {
  selected: boolean;
  serialUnitId: number | null;
  assetRef: string;
  condition: string;
  outcome: LeaseReturnOutcome;
  /** meter id -> value (opening at handover, closing at return) */
  readings: Record<number, number | null>;
    /** 369: photos picked before posting (uploaded right after the challan is saved) */
  photos: { file: File; url: string }[];
}

function toIso(d: Date | null): string | null {
  if (!d) return null;
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return z.toISOString().slice(0, 10);
}
function fromIso(v: string | null | undefined): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v ?? ''));
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
}

/** Handover / Return: Lease Delivery Challans and return notes of a contract. */
@Component({
  selector: 'app-inventory-lease-movement',
  standalone: true,
  imports: [CommonModule, FormsModule, NgSelectModule, DatePickerModule, InventoryScreenShell,LeaseMovementPhotosComponent],
  templateUrl: './lease-movement.html',
  styleUrl: './lease-movement.scss'
})
export class InventoryLeaseMovementComponent implements OnInit, OnDestroy {
  readonly config = leaseMovementConfig;
  readonly statusLabels = LEASE_STATUS_LABELS;
  readonly transportOptions = LEASE_TRANSPORT_OPTIONS;
    /** Start of today: the latest date allowed (a time part would hide today's own date in the picker). */
  readonly today = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; })();

  private readonly api = inject(LeaseService);
  private readonly exportService = inject(InventoryExportService);
  private readonly route = inject(ActivatedRoute);
  private readonly toast = createInventoryToast();

  // ── contract ──────────────────────────────────────────────────────────────
  readonly contracts = signal<LeaseContractListItem[]>([]);
  readonly contractId = signal<number | null>(null);
  readonly contract = signal<LeaseContract | null>(null);
  readonly leasable = signal<LeasableAsset[]>([]);
  readonly movements = signal<LeaseMovement[]>([]);
  readonly loading = signal(false);

  readonly contractOptions = computed(() => this.contracts().map(c => ({
    id: c.id, label: `${c.contractNo} · ${c.customerName ?? ''} · ${c.leaseItems ?? ''} (${this.statusLabels[c.status] ?? c.status})`
  })));

  // ── form ──────────────────────────────────────────────────────────────────
  readonly mode = signal<LeaseMovementType>('handover');
  readonly movementDate = signal<Date | null>(new Date(this.today));
  readonly transportMode = signal<string | null>('Road');
  readonly vehicleNo = signal('');
  readonly remarks = signal('');
    /** 369: T&C printed on this challan (filled from Lease Settings for a handover). */
  readonly terms = signal('');
  private defaultTerms = '';
  /** 369: the challan whose photos are open. */
  readonly photosOf = signal<LeaseMovement | null>(null);
  readonly maxPhotos = 5;
  readonly rows = signal<Record<number, LmRow>>({});
  readonly saving = signal(false);

  /** Assets that can be handed over (to hand over / back from repair) or returned (on lease). */
  readonly handoverAssets = computed(() => (this.contract()?.assets ?? []).filter(a => a.status === 'planned' || a.status === 'under_repair'));
  readonly returnAssets = computed(() => (this.contract()?.assets ?? []).filter(a => a.status === 'on_lease'));
  readonly modeAssets = computed(() => this.mode() === 'handover' ? this.handoverAssets() : this.returnAssets());
    /** Earliest date allowed: the contract start (handover cannot be earlier). */
  readonly minDate = computed(() => {
    const s = this.contract()?.startDate;
    return s ? fromIso(s) : null;
  });
  readonly selectedCount = computed(() => this.modeAssets().filter(a => this.rows()[a.id!]?.selected).length);

  /** Serial options per asset (stable arrays: ng-select loses a pick when its list is rebuilt on every refresh). */
  readonly serialOptionsByAsset = computed(() => {
    const out: Record<number, LeasableSerial[]> = {};
    const picked = new Set(Object.entries(this.rows()).filter(([, r]) => r.selected && r.serialUnitId).map(([, r]) => r.serialUnitId));
    for (const a of this.handoverAssets()) {
      const product = this.leasable().find(p => p.productId === a.productId);
      const own = this.rows()[a.id!]?.serialUnitId ?? null;
      const list = (product?.serials ?? []).filter(s => s.serialUnitId === own || !picked.has(s.serialUnitId));
      if (a.serialUnitId && !list.some(s => s.serialUnitId === a.serialUnitId)) {
        list.unshift({ serialUnitId: a.serialUnitId, serialNo: a.serialNo || a.assetRef || String(a.serialUnitId), branchName: null });
      }
      out[a.id!] = list;
    }
    return out;
  });

  ngOnInit(): void {
    this.loadContracts();
    this.api.getSettings().subscribe({
      next: res => { this.defaultTerms = res.data?.challanTerms ?? ''; if (this.mode() === 'handover') this.terms.set(this.defaultTerms); },
      error: () => {}
    });
    const fromUrl = Number(this.route.snapshot.queryParamMap.get('contractId'));
    if (fromUrl) this.selectContract(fromUrl);
  }

  // ── contract selection ────────────────────────────────────────────────────
  loadContracts(): void {
    this.api.getContracts().subscribe({
      next: res => this.contracts.set((res.data ?? []).filter(c => ['active', 'suspended', 'expired', 'terminated'].includes(c.status))),
      error: err => this.fail(err)
    });
  }

  selectContract(id: number | null): void {
    this.contractId.set(id);
    this.contract.set(null);
    this.movements.set([]);
    this.rows.set({});
    if (!id) return;
    this.loading.set(true);
    this.api.getContract(id).subscribe({
      next: res => {
        this.loading.set(false);
        this.contract.set(res.data ?? null);
        this.resetRows();
        // nothing to hand over but assets out: start in return mode
        if (!this.handoverAssets().length && this.returnAssets().length) this.mode.set('return');
        if (this.handoverAssets().length && !this.returnAssets().length) this.mode.set('handover');
      },
      error: err => { this.loading.set(false); this.fail(err); }
    });
    this.api.getLeasableAssets(id).subscribe({ next: res => this.leasable.set(res.data ?? []), error: err => this.fail(err) });
    this.loadMovements();
  }

  loadMovements(): void {
    const id = this.contractId();
    if (!id) return;
    this.api.getMovements(id).subscribe({ next: res => this.movements.set(res.data ?? []), error: err => this.fail(err) });
  }

  private resetRows(): void {
    for (const r of Object.values(this.rows())) for (const p of r.photos ?? []) URL.revokeObjectURL(p.url);
    const rows: Record<number, LmRow> = {};
    for (const a of this.contract()?.assets ?? []) {
      rows[a.id!] = {
        selected: false, serialUnitId: a.serialUnitId ?? null, assetRef: a.assetRef ?? '', condition: '',
        outcome: 'in_stock', readings: {}, photos: []
      };
    }
    this.rows.set(rows);
  }

  setMode(m: LeaseMovementType): void {
    this.mode.set(m);
    this.terms.set(m === 'handover' ? this.defaultTerms : '');
    this.resetRows();
  }

  // ── rows ──────────────────────────────────────────────────────────────────
  row(a: LeaseAsset): LmRow {
    return this.rows()[a.id!] ?? { selected: false, serialUnitId: null, assetRef: '', condition: '', outcome: 'in_stock', readings: {}, photos: [] };
    }

  patchRow(a: LeaseAsset, patch: Partial<LmRow>): void {
    this.rows.update(r => ({ ...r, [a.id!]: { ...this.row(a), ...patch } }));
  }

  setReading(a: LeaseAsset, meterId: number, value: number | null): void {
    const r = this.row(a);
    this.patchRow(a, { readings: { ...r.readings, [meterId]: value === null || (value as any) === '' ? null : Number(value) } });
  }

  isSerialTracked(a: LeaseAsset): boolean {
    return !!this.leasable().find(p => p.productId === a.productId)?.serialTracked || !!a.serialUnitId;
  }

  selectAll(on: boolean): void {
    const next = { ...this.rows() };
    for (const a of this.modeAssets()) next[a.id!] = { ...this.row(a), selected: on };
    this.rows.set(next);
  }
    // ── 369: photos picked on the form ────────────────────────────────────────
  pickPhotos(a: LeaseAsset, event: Event): void {
    const el = event.target as HTMLInputElement;
    const files = Array.from(el.files ?? []);
    el.value = '';
    const r = this.row(a);
    const next = [...r.photos];
    for (const f of files) {
      const ext = (f.name.split('.').pop() || '').toLowerCase();
      if (!['jpg', 'jpeg', 'png', 'webp'].includes(ext)) { this.toast.error(`${f.name}: photos must be JPG, PNG or WEBP.`); continue; }
      if (f.size > 10 * 1024 * 1024) { this.toast.error(`${f.name}: larger than 10 MB.`); continue; }
      if (next.length >= this.maxPhotos) { this.toast.error(`Up to ${this.maxPhotos} photos per asset.`); break; }
      next.push({ file: f, url: URL.createObjectURL(f) });
    }
    this.patchRow(a, { photos: next });
  }

  removePhoto(a: LeaseAsset, index: number): void {
    const r = this.row(a);
    URL.revokeObjectURL(r.photos[index].url);
    this.patchRow(a, { photos: r.photos.filter((_, i) => i !== index) });
  }

  openPhoto(url: string): void { window.open(url, '_blank'); }

  /** After the challan is saved: each picked photo goes to its asset's line, one at a time. */
  private uploadPhotos(saved: LeaseMovement, picked: { leaseAssetId: number; files: File[] }[]): void {
    const jobs: { itemId: number; file: File }[] = [];
    for (const p of picked) {
      const item = saved.items.find(i => i.leaseAssetId === p.leaseAssetId);
      if (item?.id) for (const f of p.files) jobs.push({ itemId: item.id, file: f });
    }
    if (!jobs.length) return;
    let done = 0;
    const next = (): void => {
      const job = jobs.shift();
      if (!job) { this.toast.success(`${done} photo(s) saved on ${saved.movementNo}.`); return; }
      this.api.uploadMovementPhoto(job.itemId, job.file).subscribe({
        next: () => { done++; next(); },
        error: err => this.toast.error(`${saved.movementNo} saved, but a photo did not upload (${LeaseService.errorMessage(err)}). Add it with the camera button in the list.`)
      });
    };
    next();
  }

  ngOnDestroy(): void {
    for (const r of Object.values(this.rows())) for (const p of r.photos ?? []) URL.revokeObjectURL(p.url);
  }

  // ── post ──────────────────────────────────────────────────────────────────
  private validate(): string | null {
    const c = this.contract();
    if (!c) return 'Pick the contract.';
    const date = this.movementDate();
    if (!date) return 'Enter the date.';
    const chosen = this.modeAssets().filter(a => this.row(a).selected);
    if (!chosen.length) return `Tick the assets to ${this.mode() === 'handover' ? 'hand over' : 'take back'}.`;
    for (const a of chosen) {
      const r = this.row(a);
      if (this.mode() === 'handover') {
        if (this.isSerialTracked(a) && !r.serialUnitId) return `${a.productName}: pick the serial number.`;
        if (!this.isSerialTracked(a) && !r.assetRef.trim()) return `${a.productName}: enter the asset number.`;
      } else {
        if (a.handoverDate && toIso(date)! < a.handoverDate) return `${a.productName}: the return date is before its handover.`;
        for (const m of a.meters.filter(x => x.status !== 'inactive')) {
          const v = r.readings[m.id!];
          if (v === null || v === undefined) return `${a.productName}: enter the closing reading of "${m.meterName}".`;
          if (m.lastReading !== null && m.lastReading !== undefined && v < m.lastReading) {
            return `${a.productName}: closing reading of "${m.meterName}" is below the last reading (${m.lastReading}).`;
          }
        }
      }
    }
    return null;
  }

  post(): void {
    const problem = this.validate();
    if (problem) { this.toast.error(problem); return; }
    const c = this.contract()!;
    const handover = this.mode() === 'handover';
    const items: LeaseMovementItemRequest[] = this.modeAssets().filter(a => this.row(a).selected).map(a => {
      const r = this.row(a);
      const readings = a.meters
        .filter(m => r.readings[m.id!] !== null && r.readings[m.id!] !== undefined)
        .map(m => ({ leaseMeterId: m.id!, readingValue: r.readings[m.id!]! }));
      return {
        leaseAssetId: a.id!,
        serialUnitId: handover ? r.serialUnitId : null,
        assetRef: handover ? (r.assetRef.trim() || null) : null,
        condition: r.condition.trim() || null,
        outcome: handover ? null : r.outcome,
        openingReadings: handover ? readings : [],
        closingReadings: handover ? [] : readings
      };
    });
    const picked = this.modeAssets().filter(a => this.row(a).selected && this.row(a).photos.length)
      .map(a => ({ leaseAssetId: a.id!, files: this.row(a).photos.map(p => p.file) }));
    this.saving.set(true);
    this.api.saveMovement({
      contractId: c.id, movementType: this.mode(), movementDate: toIso(this.movementDate())!,
      transportMode: this.transportMode(), vehicleNo: this.vehicleNo().trim() || null, remarks: this.remarks().trim() || null,terms: this.terms().trim(),
      items
    }).subscribe({
      next: res => {
        this.saving.set(false);
        this.toast.success(res.message || 'Posted.');
        this.vehicleNo.set('');
        this.remarks.set('');
        this.terms.set(handover ? this.defaultTerms : '');
        if (res.data) this.uploadPhotos(res.data, picked);
        this.selectContract(c.id);
        this.loadContracts();
        if (res.data && handover) this.print(res.data);
      },
      error: err => { this.saving.set(false); this.fail(err); }
    });
  }

  cancelMovement(m: LeaseMovement): void {
    if (!window.confirm(`Cancel ${m.movementNo}? Stock, serials and assets go back to how they were before it.`)) return;
    this.api.cancelMovement(m.id).subscribe({
      next: res => { this.toast.success(res.message || `${m.movementNo} cancelled.`); this.selectContract(m.contractId); },
      error: err => this.fail(err)
    });
  }

    // ── print: same page as the Delivery Challan (logo, company, branch, grid, footer) ──
  print(m: LeaseMovement, mode: 'Print' | 'Pdf' = 'Print'): void {
    const handover = m.movementType === 'handover';
    const cancelled = m.status === 'cancelled';
    const addr = m.customerAddress;
    const customerAddress = [addr?.address, addr?.city, addr?.district, addr?.state, addr?.pincode].filter(Boolean).join(', ');
    const money = (v: number | null | undefined) => Number(v ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    // the API sends each reading with its meter name; older data: look it up on the contract
    const meterName = (id: unknown) => {
      for (const a of this.contract()?.assets ?? []) {
        const meter = a.meters.find(x => Number(x.id) === Number(id));
        if (meter) return meter.meterName ?? 'Meter';
      }
      return 'Meter';
    };
    const readingsText = (list: any[] | null | undefined) =>
      (list ?? []).filter(r => r?.reading_value !== null && r?.reading_value !== undefined && r?.reading_value !== '')
        .map(r => `${r.meter_name || meterName(r.lease_meter_id)}: ${Number(r.reading_value).toLocaleString('en-IN')}`).join('\n');
    // challans saved before 26-Dec-2026 may hold no opening values: the contract's opening reading of each meter
    const openingFallback = (leaseAssetId: number) => {
      const asset = (this.contract()?.assets ?? []).find(x => x.id === leaseAssetId);
      return (asset?.meters ?? []).filter(x => x.id)
        .map(x => `${x.meterName ?? 'Meter'}: ${Number(x.openingReading ?? 0).toLocaleString('en-IN')}`).join('\n');
    };

    const period = `${this.date(m.contractStartDate)} to ${m.contractEndDate ? this.date(m.contractEndDate) : 'open'}`;
    const refLabel = this.transportRefLabel(m.transportMode);
    // the number is in the title, so it is not repeated here; fields print left / right in pairs
    const fields: Array<[string, string]> = [
      [handover ? 'LDC Date' : 'Return Date', this.date(m.movementDate)],
      ['Contract', `${m.contractNo ?? ''} (${period})`],
      [handover ? 'Customer' : 'Received From', m.customerName ?? ''],
      [handover ? 'Installation Address' : 'Address', customerAddress],
      ['Customer GSTIN', m.customerGstin || '-'],
      ['Transport', m.transportMode || '-'],
      [refLabel, m.vehicleNo || '-'],
      ['Status', cancelled ? 'Cancelled' : 'Posted'],
      ...(handover ? [['Returnable', 'Yes - given on lease, not sold'] as [string, string]] : [])
    ];

    const columns = handover
      ? ['#', 'Asset', 'Serial / Asset No', 'HSN', 'Meter at Handover', 'Value']
      : ['#', 'Asset', 'Serial / Asset No', 'Closing Meter', 'Back As'];
    const rows = m.items.map(i => handover ? [
      String(i.sno),
      `${i.productName ?? ''}${i.productCode ? '\n' + i.productCode : ''}`,
      i.assetRef ?? '',
      i.hsnCode || '-',
      readingsText(i.openingReadings) || openingFallback(i.leaseAssetId) || '-',
      money(i.unitCost)
    ] : [
      String(i.sno),
      `${i.productName ?? ''}${i.productCode ? '\n' + i.productCode : ''}`,
      i.assetRef ?? '',
      readingsText(i.closingReadings) || '-',
      i.outcome === 'under_repair' ? 'Under repair' : 'Back in stock'
    ]);
    const totalValue = m.items.reduce((s, i) => s + Number(i.unitCost ?? 0), 0);

    const doc: InventoryExportDocument = {
      title: `${handover ? 'Lease Delivery Challan' : 'Lease Return Note'} - ${m.movementNo}${cancelled ? ' (CANCELLED)' : ''}`,
      orientation: 'portrait',
      fields,
      columns,
      rows,
      summary: handover
        ? [['Items', String(m.items.length)], ['Total Value', money(totalValue)]]
        : [['Items', String(m.items.length)]],
      notes: m.remarks || '',
      notesLabel: 'Remarks',
      terms: (m.terms ?? '').split(/\r?\n/).map(t => t.trim()).filter(Boolean),
      signatures: handover
        ? ['Received the above in good condition\n(Customer signature & seal)', 'Authorised Signatory']
        : ['Handed back by (Customer)', 'Received by (Authorised Signatory)'],
      firstSignatureBoxed: true,
      signaturesAtBottom: true,
      signaturesBelowContent: true,
      fileName: `${handover ? 'Lease_Delivery_Challan' : 'Lease_Return_Note'}_${m.movementNo.replace(/\//g, '-')}`
    };
    this.exportService.pdf(doc, mode);
  }

  /** What the "Vehicle No" box holds for each transport mode. */
  transportRefLabel(mode: string | null | undefined): string {
    switch (String(mode ?? '').toLowerCase()) {
      case 'air': return 'AWB / Flight No';
      case 'courier': return 'Courier Docket No';
      case 'rail': return 'RR / Train No';
      case 'hand delivery': return 'Delivered By';
      default: return 'Vehicle No';
    }
  }

  // ── helpers ───────────────────────────────────────────────────────────────
  private fail(err: unknown): void { this.toast.error(LeaseService.errorMessage(err)); }

  date(v: string | null | undefined): string {
    const d = fromIso(v);
    return d ? d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-') : '-';
  }

  itemsText(m: LeaseMovement): string {
    return m.items.map(i => `${i.productName} (${i.assetRef ?? '-'})${i.outcome === 'under_repair' ? ' - under repair' : ''}`).join(', ');
  }

  statusClass(status: string | undefined): string {
    return ({ on_lease: 'badge-success', planned: 'badge-info', under_repair: 'badge-warning', posted: 'badge-success' } as Record<string, string>)[status ?? ''] ?? '';
  }
}