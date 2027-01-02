import { CommonModule } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { NgSelectModule } from '@ng-select/ng-select';
import { DatePickerModule } from 'primeng/datepicker';
import { InventoryScreenShell } from '../../Inventory_Shared/inventory-screen-shell/inventory-screen-shell';
import { createInventoryToast } from '../../Inventory_Shared/inventory-save-toast/inventory-save-toast.component';
import { leaseReadingConfig } from '../shared/lease-screen-configs';
import { LeaseService } from '../shared/lease.service';
import {
  LEASE_STATUS_LABELS, LeaseContractListItem, LeaseReadingSheetRow, MeterReading, MeterReadingInput,
  MeterReadingType, READING_TYPE_LABELS, READING_TYPE_OPTIONS
} from '../shared/lease.models';
import { InventoryExportService } from '../../Inventory_Shared/inventory-export.service';
import { LeaseExportMode, exportLeaseList, leaseFileDate, leaseMoney } from '../shared/lease-list-export';
type EntryType = Exclude<MeterReadingType, 'closing'>;

/** What the user types for one meter. */
interface MrEntry {
  value: number | null;
  type: EntryType;
  oldFinal: number | null;
  baseline: number | null;
  remarks: string;
  /** Set while correcting that saved reading (the latest of the meter). */
  correctingId: number | null;
  /** Counter value before the reading being corrected (for the live usage). */
  correctingPrev: number | null;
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
const isNum = (v: unknown): v is number => v !== null && v !== undefined && (v as any) !== '' && !Number.isNaN(Number(v));

/** Meter Readings: the reading sheet of a contract and its reading history. */
@Component({
  selector: 'app-inventory-lease-meter-reading',
  standalone: true,
  imports: [CommonModule, FormsModule, NgSelectModule, DatePickerModule, InventoryScreenShell],
  templateUrl: './meter-reading.html',
  styleUrl: './meter-reading.scss'
})
export class InventoryLeaseMeterReadingComponent implements OnInit {
  readonly config = leaseReadingConfig;
  readonly typeOptions = READING_TYPE_OPTIONS;
  readonly typeLabels = READING_TYPE_LABELS;
  readonly statusLabels = LEASE_STATUS_LABELS;
  /** Start of today (a time part would hide today's own date in the picker). */
  readonly today = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; })();

  private readonly api = inject(LeaseService);
  private readonly exportService = inject(InventoryExportService);
  private readonly route = inject(ActivatedRoute);
  private readonly toast = createInventoryToast();

  // ── contract ──────────────────────────────────────────────────────────────
  readonly contracts = signal<LeaseContractListItem[]>([]);
  readonly contractId = signal<number | null>(null);
  readonly contractOptions = computed(() => this.contracts().map(c => ({
    id: c.id, label: `${c.contractNo} · ${c.customerName ?? ''} · ${c.leaseItems ?? ''} (${this.statusLabels[c.status] ?? c.status})`
  })));

  // ── sheet ─────────────────────────────────────────────────────────────────
  readonly sheet = signal<LeaseReadingSheetRow[]>([]);
  readonly entries = signal<Record<number, MrEntry>>({});
  readonly readingDate = signal<Date | null>(new Date(this.today));
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly filledCount = computed(() => this.sheet().filter(r => isNum(this.entries()[r.leaseMeterId]?.value)).length);
  readonly correcting = computed(() => Object.values(this.entries()).some(e => e.correctingId));

  // ── history ───────────────────────────────────────────────────────────────
  readonly history = signal<MeterReading[]>([]);
  readonly statusFilter = signal('');
  readonly draftIds = computed(() => this.history().filter(r => r.status === 'draft').map(r => r.id));

  ngOnInit(): void {
    this.api.getContracts().subscribe({
      next: res => this.contracts.set((res.data ?? []).filter(c => ['active', 'suspended', 'expired', 'terminated'].includes(c.status))),
      error: err => this.fail(err)
    });
    const fromUrl = Number(this.route.snapshot.queryParamMap.get('contractId'));
    if (fromUrl) this.selectContract(fromUrl);
  }

  selectContract(id: number | null): void {
    this.contractId.set(id);
    this.sheet.set([]);
    this.entries.set({});
    this.history.set([]);
    if (!id) return;
    this.loadSheet();
    this.loadHistory();
  }

  loadSheet(): void {
    const id = this.contractId();
    if (!id) return;
    this.loading.set(true);
    this.api.getReadingSheet(id).subscribe({
      next: res => {
        this.loading.set(false);
        const rows = res.data ?? [];
        this.sheet.set(rows);
        const entries: Record<number, MrEntry> = {};
        for (const r of rows) entries[r.leaseMeterId] = this.blankEntry(r);
        this.entries.set(entries);
      },
      error: err => { this.loading.set(false); this.fail(err); }
    });
  }

  loadHistory(): void {
    const id = this.contractId();
    if (!id) return;
    this.api.getReadings({ contractId: id, status: this.statusFilter() || undefined }).subscribe({
      next: res => this.history.set(res.data ?? []),
      error: err => this.fail(err)
    });
  }


    /** Reading History of the picked contract as Print / PDF / Excel (status filter applied). */
  exportHistory(mode: LeaseExportMode): void {
    const c = this.contracts().find(x => x.id === this.contractId());
    const list = this.history();
    const num = (v: number | null | undefined) => v === null || v === undefined ? '-' : Number(v).toLocaleString('en-IN');
    const ok = exportLeaseList(this.exportService, mode, {
      title: `Meter Readings - ${c?.contractNo ?? ''}`,
      orientation: 'landscape',
      fields: [
        ['Contract', c ? `${c.contractNo} · ${c.leaseItems ?? ''}` : '-'],
        ['Customer', c?.customerName ?? '-'],
        ['Status', this.statusFilter() ? this.statusFilter().charAt(0).toUpperCase() + this.statusFilter().slice(1) : 'All']
      ],
      columns: ['#', 'Date', 'Asset', 'Serial / Asset No', 'Meter', 'Previous', 'Reading', 'Usage', 'Type', 'Status', 'Remarks'],
      rows: list.map((h, i) => [
        String(i + 1),
        this.date(h.readingDate),
        h.productName ?? '',
        h.assetRef ?? '',
        h.meterName ?? '',
        h.readingType === 'reset' || h.readingType === 'replacement'
          ? `${num(h.previousValue)} → ${num(h.oldMeterFinal)} | ${num(h.baselineValue)}`
          : num(h.previousValue),
        num(h.readingValue),
        num(h.usageQty),
        this.typeLabels[h.readingType] ?? h.readingType,
        h.status.charAt(0).toUpperCase() + h.status.slice(1),
        h.remarks || ''
      ]),
      summary: [
        ['Readings', String(list.length)],
        ['Usage (not void)', Number(list.filter(h => h.status !== 'void').reduce((s, h) => s + Number(h.usageQty ?? 0), 0)).toLocaleString('en-IN')]
      ],
      fileName: `Meter_Readings_${(c?.contractNo ?? 'contract').replace(/\//g, '-')}_${leaseFileDate()}`
    });
    if (!ok) this.toast.error('No readings to export.');
  }

  private blankEntry(r: LeaseReadingSheetRow): MrEntry {
    return { value: null, type: r.usesQuantity ? 'usage' : 'normal', oldFinal: null, baseline: 0, remarks: '', correctingId: null, correctingPrev: null };
  }

  // ── entries ───────────────────────────────────────────────────────────────
  entry(r: LeaseReadingSheetRow): MrEntry { return this.entries()[r.leaseMeterId] ?? this.blankEntry(r); }

  patch(r: LeaseReadingSheetRow, p: Partial<MrEntry>): void {
    this.entries.update(e => ({ ...e, [r.leaseMeterId]: { ...this.entry(r), ...p } }));
  }

  /** Counter value the new reading continues from. */
  private previous(r: LeaseReadingSheetRow, e: MrEntry): number {
    return e.correctingId ? (e.correctingPrev ?? 0) : Number(r.lastValue ?? r.openingReading ?? 0);
  }

  /** Live usage, or why it cannot be worked out yet. */
  usageText(r: LeaseReadingSheetRow): string {
    const e = this.entry(r);
    if (!isNum(e.value)) return '';
    const v = Number(e.value);
    if (e.type === 'usage') return String(v);
    const prev = this.previous(r, e);
    if (e.type === 'reset' || e.type === 'replacement') {
      if (!isNum(e.oldFinal)) return 'enter old final';
      const u = (Number(e.oldFinal) - prev) + (v - Number(e.baseline ?? 0));
      return u < 0 ? 'check values' : String(u);
    }
    const u = v - prev;
    return u < 0 ? 'below last' : String(u);
  }

  // ── save ──────────────────────────────────────────────────────────────────
  private validate(): string | null {
    const date = toIso(this.readingDate());
    if (!date) return 'Enter the reading date.';
    if (!this.filledCount()) return 'Enter at least one reading.';
    for (const r of this.sheet()) {
      const e = this.entry(r);
      if (!isNum(e.value)) continue;
      const label = `${r.productName} (${r.assetRef ?? '-'}) - ${r.meterName}`;
      if (!e.correctingId && r.lastDate && date <= r.lastDate && r.lastReadingId) return `${label}: the date must be after the last reading (${r.lastDate}).`;
      if (r.handoverDate && date < r.handoverDate) return `${label}: the date is before the handover (${r.handoverDate}).`;
      const prev = this.previous(r, e);
      if ((e.type === 'normal' || e.type === 'estimated') && Number(e.value) < prev) {
        return `${label}: ${e.value} is below the last reading ${prev}. If the counter restarted, choose "Counter reset" or "Meter replaced".`;
      }
      if ((e.type === 'reset' || e.type === 'replacement') && !isNum(e.oldFinal)) return `${label}: enter the old counter's final value.`;
    }
    return null;
  }

  save(): void {
    const problem = this.validate();
    if (problem) { this.toast.error(problem); return; }
    const readings: MeterReadingInput[] = this.sheet()
      .filter(r => isNum(this.entry(r).value))
      .map(r => {
        const e = this.entry(r);
        const counterChange = e.type === 'reset' || e.type === 'replacement';
        return {
          id: e.correctingId, leaseMeterId: e.correctingId ? null : r.leaseMeterId,
          readingValue: Number(e.value), readingType: e.type,
          oldMeterFinal: counterChange ? Number(e.oldFinal) : null,
          baselineValue: counterChange ? Number(e.baseline ?? 0) : null,
          remarks: e.remarks.trim() || null
        };
      });
    this.saving.set(true);
    this.api.saveReadings(toIso(this.readingDate()), readings).subscribe({
      next: res => {
        this.saving.set(false);
        const drafts = (res.data ?? []).filter(x => x.status === 'draft').length;
        this.toast.success(`${res.data?.length ?? 0} reading(s) saved${drafts ? `; ${drafts} waiting for verification` : ''}.`);
        this.readingDate.set(new Date(this.today));
        this.loadSheet();
        this.loadHistory();
      },
      error: err => { this.saving.set(false); this.fail(err); }
    });
  }

  clearEntries(): void {
    this.readingDate.set(new Date(this.today));
    this.loadSheet();
  }

  // ── history actions ───────────────────────────────────────────────────────
  canChange(h: MeterReading): boolean {
    return h.isLatest && h.status !== 'void' && h.status !== 'billed' && !h.billId && h.readingType !== 'closing';
  }

  /** Load the latest reading of a meter into the sheet to correct it. */
  correct(h: MeterReading): void {
    const row = this.sheet().find(r => r.leaseMeterId === h.leaseMeterId);
    if (!row) { this.toast.error('This meter is no longer on the sheet (asset returned).'); return; }
    this.patch(row, {
      value: h.readingValue, type: h.readingType === 'closing' ? 'normal' : h.readingType,
      oldFinal: h.oldMeterFinal, baseline: h.baselineValue ?? 0, remarks: h.remarks ?? '',
      correctingId: h.id, correctingPrev: h.previousValue
    });
    this.readingDate.set(fromIso(h.readingDate));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  cancelCorrection(r: LeaseReadingSheetRow): void {
    this.patch(r, this.blankEntry(r));
    this.readingDate.set(new Date(this.today));
  }

  voidReading(h: MeterReading): void {
    if (!window.confirm(`Void the ${this.date(h.readingDate)} reading ${h.readingValue} of ${h.meterName}?`)) return;
    this.api.voidReading(h.id).subscribe({
      next: () => { this.toast.success('Reading voided.'); this.loadSheet(); this.loadHistory(); },
      error: err => this.fail(err)
    });
  }

  verify(ids: number[]): void {
    if (!ids.length) return;
    this.api.verifyReadings(ids).subscribe({
      next: res => { this.toast.success(`${res.data?.verified ?? 0} reading(s) verified.`); this.loadSheet(); this.loadHistory(); },
      error: err => this.fail(err)
    });
  }

  // ── helpers ───────────────────────────────────────────────────────────────
  private fail(err: unknown): void { this.toast.error(LeaseService.errorMessage(err)); }

  date(v: string | null | undefined): string {
    const d = fromIso(v);
    return d ? d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-') : '-';
  }

  statusClass(status: string | null | undefined): string {
    return ({ verified: 'badge-success', draft: 'badge-info', billed: 'badge-warning' } as Record<string, string>)[status ?? ''] ?? '';
  }
}