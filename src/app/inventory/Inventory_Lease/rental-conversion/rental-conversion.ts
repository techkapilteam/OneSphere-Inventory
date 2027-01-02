import { CommonModule } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NgSelectModule } from '@ng-select/ng-select';
import { DatePickerModule } from 'primeng/datepicker';
import { InventoryScreenShell } from '../../Inventory_Shared/inventory-screen-shell/inventory-screen-shell';
import { createInventoryToast } from '../../Inventory_Shared/inventory-save-toast/inventory-save-toast.component';
import { leaseRentalConversionConfig } from '../shared/lease-screen-configs';
import { LeaseService } from '../shared/lease.service';
import {
  RentalConversion, RentalConversionCategoryOption, RentalConversionDirection, RentalConversionProductOption, RentalConversionSerialOption
} from '../shared/lease.models';
import { InventoryExportService } from '../../Inventory_Shared/inventory-export.service';
import { LeaseExportMode, exportLeaseList, leaseFileDate, leaseMoney } from '../shared/lease-list-export';
type Dir = 'to_lease' | 'own_use';

function toIso(d: Date | null): string | null {
  if (!d) return null;
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return z.toISOString().slice(0, 10);
}
function fromIso(v: string | null | undefined): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v ?? ''));
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
}

/**
 * Convert to Lease Asset (363). Only Lease Assets go on a lease contract.
 *   To Lease Asset : Physical Stock or own-use Fixed Asset unit -> "<product> (Lease)"
 *   Back to own use: Lease Asset unit -> its Fixed Asset product or "<product> (Own Use)"
 * Save = post (stock, serial, cost and one JV in one call). Sale stock never goes back to stock.
 */
@Component({
  selector: 'app-inventory-lease-rental-conversion',
  standalone: true,
  imports: [CommonModule, FormsModule, NgSelectModule, DatePickerModule, InventoryScreenShell],
  templateUrl: './rental-conversion.html',
  styleUrl: './rental-conversion.scss'
})
export class InventoryLeaseRentalConversionComponent implements OnInit {
  readonly config = leaseRentalConversionConfig;
  readonly today = new Date();

  private readonly api = inject(LeaseService);
  private readonly exportService = inject(InventoryExportService);
  private readonly toast = createInventoryToast();

  // ── picker data (stable arrays for ng-select) ─────────────────────────────
  readonly products = signal<RentalConversionProductOption[]>([]);
  readonly serials = signal<RentalConversionSerialOption[]>([]);
  readonly categories = signal<RentalConversionCategoryOption[]>([]);
  readonly direction = signal<Dir>('to_lease');
  readonly typeOk = signal(true);
  readonly directionLabels: Record<RentalConversionDirection, string> = {
    to_lease: 'To Lease Asset', own_use: 'Back to own use', reclass: 'Reclassified'
  };
  readonly loadingOptions = signal(false);
  readonly loadingSerials = signal(false);

  readonly productOptions = computed(() => this.products().map(p => ({
    ...p, label: `${p.productName}${p.productCode ? ' · ' + p.productCode : ''} · ${p.typeName ?? ''} · ${p.serialsInStock} in stock`
  })));

  // ── form ──────────────────────────────────────────────────────────────────
  readonly conversionDate = signal<Date | null>(new Date());
  readonly productId = signal<number | null>(null);
  readonly categoryId = signal<number | null>(null);
  readonly serialUnitIds = signal<number[]>([]);
  readonly remarks = signal('');
  readonly saving = signal(false);

  readonly product = computed(() => this.products().find(p => p.productId === this.productId()) ?? null);
  /** The target product does not exist yet: the user picks its category (once). */
  readonly firstTime = computed(() => !!this.product() && !this.product()!.rentalProductId);
  readonly rentalName = computed(() => {
    const p = this.product();
    if (!p) return '';
    if (p.rentalProductName) return p.rentalProductName;
    const base = p.productName.replace(/\s*\((Lease|Rental|Own Use)\)\s*$/i, '');
    return `${base} ${this.direction() === 'to_lease' ? '(Lease)' : '(Own Use)'}`;
  });
  /** Ledger wording for the hints and the confirm. */
  readonly targetClass = computed(() => this.direction() === 'to_lease' ? 'Lease Asset' : 'Fixed Asset (own use)');

  // ── list ──────────────────────────────────────────────────────────────────
  readonly rows = signal<RentalConversion[]>([]);
  readonly listLoading = signal(false);
  readonly search = signal('');
  readonly statusFilter = signal<string | null>(null);
  readonly statusOptions = [{ id: 'posted', label: 'Posted' }, { id: 'cancelled', label: 'Cancelled' }];
  readonly expandedId = signal<number | null>(null);
    /** Conversion row clicked: Print / PDF / Excel then give that conversion. */
  readonly selectedId = signal<number | null>(null);

  ngOnInit(): void {
    this.loadOptions();
    this.loadList();
  }

  // ── options ───────────────────────────────────────────────────────────────
  setDirection(d: Dir): void {
    if (this.direction() === d) return;
    this.direction.set(d);
    this.selectProduct(null);
    this.products.set([]);
    this.loadOptions();
  }

  loadOptions(): void {
    this.loadingOptions.set(true);
    const d = this.direction();
    this.api.getRentalConversionOptions(d).subscribe({
      next: res => {
        this.loadingOptions.set(false);
        if (d !== this.direction()) return;   // switched meanwhile
        this.products.set(res.data?.products ?? []);
        this.categories.set(res.data?.categories ?? []);
        this.typeOk.set(d === 'to_lease' ? res.data?.leaseTypeOk !== false : res.data?.ownUseTypeOk !== false);
        // the picked product may have gone (all its serials converted)
        if (this.productId() && !this.product()) this.selectProduct(null);
      },
      error: err => { this.loadingOptions.set(false); this.fail(err); }
    });
  }

  selectProduct(id: number | null): void {
    this.productId.set(id);
    this.serialUnitIds.set([]);
    this.serials.set([]);
    const p = this.product();
    this.categoryId.set(p?.rentalCategoryId ?? null);
    if (!id) return;
    this.loadingSerials.set(true);
    this.api.getRentalConversionOptions(this.direction(), id).subscribe({
      next: res => { this.loadingSerials.set(false); this.serials.set(res.data?.serials ?? []); },
      error: err => { this.loadingSerials.set(false); this.fail(err); }
    });
  }

  selectAllSerials(): void {
    this.serialUnitIds.set(this.serials().map(s => s.serialUnitId));
  }

  // ── post ──────────────────────────────────────────────────────────────────
  private validate(): string | null {
    if (!this.typeOk()) return this.direction() === 'to_lease' ? 'No active Product Type "Lease Asset".' : 'No active Fixed Asset Product Type for own use.';
    if (!this.conversionDate()) return 'Enter the date.';
    if (!this.product()) return 'Pick the product to convert.';
    if (this.firstTime() && !this.categoryId()) return `Pick the category for "${this.rentalName()}".`;
    if (!this.serialUnitIds().length) return 'Pick at least one serial number.';
    return null;
  }

  post(): void {
    const problem = this.validate();
    if (problem) { this.toast.error(problem); return; }
    const p = this.product()!;
    const n = this.serialUnitIds().length;
    const category = this.firstTime()
      ? this.categories().find(c => c.categoryId === this.categoryId())?.categoryName
      : p.rentalCategoryName;
    const toLease = this.direction() === 'to_lease';
    const fromStock = (p.typeName ?? '').toLowerCase().includes('physical');
    const msg = `Convert ${n} unit(s) of "${p.productName}" to "${this.rentalName()}"?\n\n` +
      `They move at their cost and become ${this.targetClass()} (${category ?? '-'}), with one JV.\n` +
      (toLease
        ? (fromStock ? 'Sale stock never comes back to stock; the units can later go to own use only.\n' : '') +
          'Cancel is possible only until a unit is put on a lease contract.'
        : 'They will no longer be offered on lease contracts (convert them to Lease Asset again to lease them).');
    if (!window.confirm(msg)) return;

    this.saving.set(true);
    this.api.saveRentalConversion({
      direction: this.direction(),
      conversionDate: toIso(this.conversionDate()),
      productId: p.productId,
      categoryId: this.firstTime() ? this.categoryId() : null,
      serialUnitIds: this.serialUnitIds(),
      remarks: this.remarks().trim() || null
    }).subscribe({
      next: res => {
        this.saving.set(false);
        this.toast.success(res.message || 'Converted.');
        this.serialUnitIds.set([]);
        this.remarks.set('');
        this.loadOptions();
        if (this.productId()) this.selectProduct(this.productId());
        this.loadList();
      },
      error: err => { this.saving.set(false); this.fail(err); }
    });
  }

  // ── list ──────────────────────────────────────────────────────────────────
  loadList(): void {
    this.selectedId.set(null);
    this.listLoading.set(true);
    this.api.getRentalConversions({ status: this.statusFilter(), search: this.search().trim() || null }).subscribe({
      next: res => { this.listLoading.set(false); this.rows.set(res.data ?? []); },
      error: err => { this.listLoading.set(false); this.fail(err); }
    });
  }

    select(r: RentalConversion, event: MouseEvent): void {
    if ((event.target as HTMLElement).closest('button, a, input, select, ng-select')) return;
    this.selectedId.set(this.selectedId() === r.id ? null : r.id);
  }

  
    /** Conversions list as Print / PDF / Excel (search + status applied). Cancelled ones are listed but not totalled. */
  exportList(mode: LeaseExportMode): void {
    const list = this.rows();
    const posted = list.filter(r => r.status !== 'cancelled');
    const ok = exportLeaseList(this.exportService, mode, {
      title: 'Lease Asset Conversions',
      orientation: 'landscape',
      fields: [
        ['Status', this.statusOptions.find(s => s.id === this.statusFilter())?.label ?? 'All'],
        ['Search', this.search().trim() || '-']
      ],
      columns: ['#', 'No', 'Date', 'Kind', 'From', 'To', 'Serials', 'Category', 'Cost', 'JV', 'Status'],
      rows: list.map((r, i) => [
        String(i + 1),
        r.conversionNo,
        this.date(r.conversionDate),
        this.directionLabels[r.direction] || r.direction,
        r.sourceProductName ?? '',
        r.direction === 'reclass' ? '(same product)' : (r.rentalProductName ?? ''),
        r.serialNos || '-',
        r.faCategoryName || '-',
        leaseMoney(r.totalCost),
        [r.jvNo, r.cancelJvNo].filter(Boolean).join('\n') || '-',
        r.status === 'cancelled' ? 'Cancelled' : 'Posted'
      ]),
      summary: [
        ['Conversions (posted)', String(posted.length)],
        ['Total Cost', leaseMoney(posted.reduce((s, r) => s + Number(r.totalCost ?? 0), 0))]
      ],
      fileName: `Lease_Asset_Conversions_${leaseFileDate()}`
    });
    if (!ok) this.toast.error('No conversions to export.');
  }

  toggle(r: RentalConversion): void {
    this.expandedId.set(this.expandedId() === r.id ? null : r.id);
  }

  cancel(r: RentalConversion): void {
    const reason = window.prompt(`Cancel ${r.conversionNo}?\nThe unit(s) go back to "${r.sourceProductName}" and the JV is reversed.\n\nReason:`);
    if (reason === null) return;
    if (reason.trim().length < 3) { this.toast.error('Enter the reason for cancelling.'); return; }
    this.api.cancelRentalConversion(r.id, reason.trim()).subscribe({
      next: res => {
        this.toast.success(res.message || `${r.conversionNo} cancelled.`);
        this.loadList();
        this.loadOptions();
        if (this.productId()) this.selectProduct(this.productId());
      },
      error: err => this.fail(err)
    });
  }

  cancelTitle(r: RentalConversion): string {
    if (r.status === 'cancelled') return 'Already cancelled';
    if (r.direction === 'reclass') return 'A reclassification cannot be cancelled; use "Back to own use" for a unit';
    if (!r.canCancel) return r.direction === 'to_lease'
      ? 'A unit is (or was) on a lease contract, so it stays a Lease Asset'
      : 'A unit is no longer in stock of the Fixed Asset product';
    return 'Cancel';
  }

  // ── helpers ───────────────────────────────────────────────────────────────
  private fail(err: unknown): void { this.toast.error(LeaseService.errorMessage(err)); }

  date(v: string | null | undefined): string {
    const d = fromIso(v);
    return d ? d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-') : '-';
  }
}