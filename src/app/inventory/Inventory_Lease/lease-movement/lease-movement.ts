import { CommonModule } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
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

/** What the user fills for one asset row. */
interface LmRow {
  selected: boolean;
  serialUnitId: number | null;
  assetRef: string;
  condition: string;
  outcome: LeaseReturnOutcome;
  /** meter id -> value (opening at handover, closing at return) */
  readings: Record<number, number | null>;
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
const escapeHtml = (v: unknown): string =>
  String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** Handover / Return: Lease Delivery Challans and return notes of a contract. */
@Component({
  selector: 'app-inventory-lease-movement',
  standalone: true,
  imports: [CommonModule, FormsModule, NgSelectModule, DatePickerModule, InventoryScreenShell],
  templateUrl: './lease-movement.html',
  styleUrl: './lease-movement.scss'
})
export class InventoryLeaseMovementComponent implements OnInit {
  readonly config = leaseMovementConfig;
  readonly statusLabels = LEASE_STATUS_LABELS;
  readonly transportOptions = LEASE_TRANSPORT_OPTIONS;
    /** Start of today: the latest date allowed (a time part would hide today's own date in the picker). */
  readonly today = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; })();

  private readonly api = inject(LeaseService);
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
    const rows: Record<number, LmRow> = {};
    for (const a of this.contract()?.assets ?? []) {
      rows[a.id!] = {
        selected: false, serialUnitId: a.serialUnitId ?? null, assetRef: a.assetRef ?? '', condition: '',
        outcome: 'in_stock', readings: {}
      };
    }
    this.rows.set(rows);
  }

  setMode(m: LeaseMovementType): void {
    this.mode.set(m);
    this.resetRows();
  }

  // ── rows ──────────────────────────────────────────────────────────────────
  row(a: LeaseAsset): LmRow {
    return this.rows()[a.id!] ?? { selected: false, serialUnitId: null, assetRef: '', condition: '', outcome: 'in_stock', readings: {} };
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
    this.saving.set(true);
    this.api.saveMovement({
      contractId: c.id, movementType: this.mode(), movementDate: toIso(this.movementDate())!,
      transportMode: this.transportMode(), vehicleNo: this.vehicleNo().trim() || null, remarks: this.remarks().trim() || null,
      items
    }).subscribe({
      next: res => {
        this.saving.set(false);
        this.toast.success(res.message || 'Posted.');
        this.vehicleNo.set('');
        this.remarks.set('');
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

  // ── print (Lease Delivery Challan / return note) ──────────────────────────
  print(m: LeaseMovement): void {
    const handover = m.movementType === 'handover';
    const addr = m.customerAddress;
    const customerAddress = [addr?.address, addr?.city, addr?.district, addr?.state, addr?.pincode].filter(Boolean).join(', ');
    const meterName = (id: number) => {
      for (const a of this.contract()?.assets ?? []) {
        const meter = a.meters.find(x => x.id === id);
        if (meter) return meter.meterName ?? 'Meter';
      }
      return 'Meter';
    };
    const readingsText = (list: { lease_meter_id: number; reading_value: number | null }[] | null) =>
      (list ?? []).filter(r => r.reading_value !== null && r.reading_value !== undefined && (r.reading_value as unknown) !== '')
        .map(r => `${escapeHtml(meterName(r.lease_meter_id))}: ${escapeHtml(r.reading_value)}`).join('<br>');
    // a challan saved before 26-Dec-2026 may hold no opening values: show the contract's opening reading of each meter
    const openingFallback = (leaseAssetId: number) => {
      const asset = (this.contract()?.assets ?? []).find(x => x.id === leaseAssetId);
      return (asset?.meters ?? []).filter(x => x.id)
        .map(x => `${escapeHtml(x.meterName ?? 'Meter')}: ${escapeHtml(x.openingReading ?? 0)}`).join('<br>');
    };
    const rows = m.items.map(i => `
      <tr>
        <td>${i.sno}</td>
        <td>${escapeHtml(i.productName)}<br><small>${escapeHtml(i.productCode)}</small></td>
        <td>${escapeHtml(i.assetRef)}</td>
        <td>${escapeHtml(i.site || 'Customer address')}</td>
        <td>${escapeHtml(i.condition)}</td>
        <td>${(handover ? (readingsText(i.openingReadings) || openingFallback(i.leaseAssetId)) : readingsText(i.closingReadings)) || '-'}</td>
        ${handover ? '' : `<td>${i.outcome === 'under_repair' ? 'Under repair' : 'Back in stock'}</td>`}
      </tr>`).join('');
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(m.movementNo)}</title>
      <style>
        body{font-family:Arial,sans-serif;font-size:12px;margin:24px;color:#111}
        h2{margin:0 0 4px} .muted{color:#555} table{width:100%;border-collapse:collapse;margin-top:14px}
        th,td{border:1px solid #999;padding:6px;text-align:left;vertical-align:top} th{background:#f0f0f0}
        .grid{display:flex;justify-content:space-between;gap:24px;margin-top:12px} .sign{margin-top:48px;display:flex;justify-content:space-between}
        .note{margin-top:12px;padding:8px;border:1px dashed #999}
      </style></head><body>
      <h2>${handover ? 'Lease Delivery Challan' : 'Lease Return Note'}</h2>
      <div class="muted">${handover ? 'Asset given on lease - returnable - not a sale' : 'Leased asset received back from the customer'}</div>
      <div class="grid">
        <div><strong>No:</strong> ${escapeHtml(m.movementNo)}<br><strong>Date:</strong> ${escapeHtml(this.date(m.movementDate))}<br>
             <strong>Contract:</strong> ${escapeHtml(m.contractNo)}<br><strong>Branch:</strong> ${escapeHtml(m.branchName)}</div>
        <div><strong>${handover ? 'Delivered to' : 'Received from'}:</strong> ${escapeHtml(m.customerName)}<br>
             ${escapeHtml(customerAddress)}<br>${m.customerGstin ? 'GSTIN: ' + escapeHtml(m.customerGstin) : ''}</div>
        <div><strong>Transport:</strong> ${escapeHtml(m.transportMode || '-')}<br><strong>Vehicle:</strong> ${escapeHtml(m.vehicleNo || '-')}</div>
      </div>
      <table><thead><tr><th>#</th><th>Asset</th><th>Serial / Asset No</th><th>Installation site</th><th>Condition</th>
        <th>${handover ? 'Meter at handover' : 'Closing meter'}</th>${handover ? '' : '<th>Outcome</th>'}</tr></thead>
        <tbody>${rows}</tbody></table>
      ${handover ? '<div class="note">The above asset(s) remain the property of the company and are given on lease under the contract mentioned. They are not sold.</div>' : ''}
      ${m.remarks ? `<p><strong>Remarks:</strong> ${escapeHtml(m.remarks)}</p>` : ''}
      ${m.status === 'cancelled' ? '<p><strong>CANCELLED</strong></p>' : ''}
      <div class="sign"><div>Customer signature</div><div>Authorised signatory</div></div>
      <script>window.onload = () => window.print();</script>
      </body></html>`;
    const w = window.open('', '_blank', 'width=900,height=700');
    if (!w) { this.toast.error('Allow pop-ups to print the challan.'); return; }
    w.document.write(html);
    w.document.close();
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