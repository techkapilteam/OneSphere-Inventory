import { CommonModule } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NgSelectModule } from '@ng-select/ng-select';
import { DatePickerModule } from 'primeng/datepicker';
import { InventoryScreenShell } from '../../Inventory_Shared/inventory-screen-shell/inventory-screen-shell';
import { createInventoryToast } from '../../Inventory_Shared/inventory-save-toast/inventory-save-toast.component';
import { leaseBillingConfig } from '../shared/lease-screen-configs';
import { LeaseService } from '../shared/lease.service';
import {
  LEASE_DUE_STATE_LABELS, LeaseBill, LeaseBillPreview, LeaseDueRow, LeaseGenerateResult
} from '../shared/lease.models';
import { InventoryExportService } from '../../Inventory_Shared/inventory-export.service';
import { LeaseExportMode, exportLeaseList, leaseFileDate, leaseMoney } from '../shared/lease-list-export';
/** What the user chose for one due contract. */
interface LbRow {
  selected: boolean;
  billTo: Date | null;
  preview: LeaseBillPreview | null;
  previewError: string | null;
  loading: boolean;
  open: boolean;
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

/** Lease Billing: due contracts, preview, generation of draft invoices, billing history. */
@Component({
  selector: 'app-inventory-lease-bill',
  standalone: true,
  imports: [CommonModule, FormsModule, NgSelectModule, DatePickerModule, InventoryScreenShell],
  templateUrl: './lease-bill.html',
  styleUrl: './lease-bill.scss'
})
export class InventoryLeaseBillComponent implements OnInit {
  readonly config = leaseBillingConfig;
  readonly stateLabels = LEASE_DUE_STATE_LABELS;
  readonly today = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; })();

  private readonly api = inject(LeaseService);
  private readonly exportService = inject(InventoryExportService);
  private readonly toast = createInventoryToast();

  // ── header ────────────────────────────────────────────────────────────────
  readonly customerId = signal<number | null>(null);
  readonly invoiceDate = signal<Date | null>(new Date(this.today));
  readonly mode = signal<'per_contract' | 'per_customer'>('per_contract');
  readonly remarks = signal('');

  // ── due list ──────────────────────────────────────────────────────────────
  readonly due = signal<LeaseDueRow[]>([]);
  readonly rows = signal<Record<number, LbRow>>({});
  readonly loading = signal(false);
  readonly generating = signal(false);
  readonly results = signal<LeaseGenerateResult[]>([]);

  readonly customerOptions = computed(() => {
    const seen = new Map<number, string>();
    for (const d of this.due()) if (!seen.has(d.customerId)) seen.set(d.customerId, d.customerName ?? String(d.customerId));
    return [...seen.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  });
  readonly visibleDue = computed(() => {
    const c = this.customerId();
    return c ? this.due().filter(d => d.customerId === c) : this.due();
  });
  readonly selected = computed(() => this.visibleDue().filter(d => this.rows()[d.contractId]?.selected));
  readonly selectedTotal = computed(() => this.selected().reduce((s, d) => s + this.amount(d), 0));
  readonly selectedGst = computed(() => this.selected().reduce((s, d) => s + this.gst(d), 0));
  readonly selectedGrand = computed(() => this.selectedTotal() + this.selectedGst());

  // ── history ───────────────────────────────────────────────────────────────
  readonly bills = signal<LeaseBill[]>([]);
  readonly openBills = signal<Record<number, boolean>>({});
    /** Billing History row clicked: Print / PDF / Excel then give that bill. */
  readonly selectedBillId = signal<number | null>(null);

  /** Lease Settings: invoices are posted at once ("posted") or left as drafts ("draft"). */
  readonly postDirectly = signal(false);

  ngOnInit(): void {
    this.api.getSettings().subscribe({ next: res => this.postDirectly.set(res.data?.invoiceStatus === 'posted'), error: () => {} });
    this.loadDue();
    this.loadBills();
  }

  loadDue(): void {
    this.loading.set(true);
    this.api.getDue().subscribe({
      next: res => {
        this.loading.set(false);
        const list = res.data ?? [];
        this.due.set(list);
        const rows: Record<number, LbRow> = {};
        for (const d of list) {
          rows[d.contractId] = {
            selected: false, billTo: this.defaultBillTo(d), preview: null, previewError: null, loading: false, open: false
          };
        }
        this.rows.set(rows);
      },
      error: err => { this.loading.set(false); this.fail(err); }
    });
  }

  loadBills(): void {
    this.selectedBillId.set(null);
    this.api.getBills({ customerId: this.customerId() ?? undefined }).subscribe({
      next: res => this.bills.set(res.data ?? []),
      error: err => this.fail(err)
    });
  }
    selectBill(b: LeaseBill, event: MouseEvent): void {
    if ((event.target as HTMLElement).closest('button, a, input, select, ng-select')) return;
    this.selectedBillId.set(this.selectedBillId() === b.id ? null : b.id);
  }

  /** One lease bill: its period, invoice and the charge lines (rent, usage) with GST. */
  private exportBill(b: LeaseBill, mode: LeaseExportMode): void {
    exportLeaseList(this.exportService, mode, {
      title: `Lease Bill - ${b.contractNo} (${this.date(b.periodFrom)} to ${this.date(b.periodTo)})`,
      orientation: 'portrait',
      fields: [
        ['Contract', b.contractNo ?? ''],
        ['Period', `${this.date(b.periodFrom)} to ${this.date(b.periodTo)}`],
        ['Customer', b.customerName ?? ''],
        ['Place of Supply', b.placeOfSupply || '-'],
        ['Invoice', b.invoiceNumber ? `${b.invoiceNumber}${b.invoiceStatus ? ' (' + b.invoiceStatus + ')' : ''}` : 'No invoice'],
        ['Bill Status', this.billStatusLabel(b.status)]
      ],
      columns: ['#', 'Charge Item', 'Description', 'Qty', 'Rate', 'Amount', 'GST %', 'GST', 'Total'],
      rows: (b.lines ?? []).map((l, i) => [
        String(i + 1),
        l.productName ?? '',
        l.description ?? '',
        String(l.qty ?? ''),
        String(l.rate ?? ''),
        leaseMoney(l.amount),
        String(l.gstRate ?? 0),
        leaseMoney(l.taxAmount),
        leaseMoney(Number(l.amount ?? 0) + Number(l.taxAmount ?? 0))
      ]),
      summary: [
        ['Before GST', leaseMoney(b.totalAmount)],
        ['GST', leaseMoney(b.taxAmount)],
        ['Total', leaseMoney(b.invoiceTotal)]
      ],
      fileName: `Lease_Bill_${b.contractNo}_${b.periodFrom}`
    }) || this.toast.error('This bill has no lines.');
  }
   /** Print / PDF / Excel: the selected bill, or else the Billing History shown (customer filter applied). */
  exportBills(mode: LeaseExportMode): void {
    const picked = this.bills().find(b => b.id === this.selectedBillId());
    if (picked) { this.exportBill(picked, mode); return; }
    const list = this.bills();
    const live = list.filter(b => b.status !== 'released');
    const customer = this.customerOptions().find(c => c.id === this.customerId())?.name;
    const ok = exportLeaseList(this.exportService, mode, {
      title: 'Lease Billing History',
      orientation: 'landscape',
      fields: [['Customer', customer || 'All customers']],
      columns: ['#', 'Contract', 'Customer', 'Period', 'Before GST', 'GST', 'Total', 'Invoice', 'Invoice Status', 'Bill'],
      rows: list.map((b, i) => [
        String(i + 1),
        b.contractNo ?? '',
        b.customerName ?? '',
        `${this.date(b.periodFrom)} to ${this.date(b.periodTo)}`,
        leaseMoney(b.totalAmount),
        leaseMoney(b.taxAmount),
        leaseMoney(b.invoiceTotal),
        b.invoiceNumber || '-',
        b.invoiceStatus ? b.invoiceStatus.charAt(0).toUpperCase() + b.invoiceStatus.slice(1) : '-',
        this.billStatusLabel(b.status)
      ]),
      summary: [
        ['Bills (not released)', String(live.length)],
        ['Before GST', leaseMoney(live.reduce((s, b) => s + Number(b.totalAmount ?? 0), 0))],
        ['GST', leaseMoney(live.reduce((s, b) => s + Number(b.taxAmount ?? 0), 0))],
        ['Total', leaseMoney(live.reduce((s, b) => s + Number(b.invoiceTotal ?? 0), 0))]
      ],
      fileName: `Lease_Billing_History_${leaseFileDate()}`
    });
    if (!ok) this.toast.error('No bills to export.');
  }

  setCustomer(id: number | null): void {
    this.customerId.set(id);
    this.loadBills();
  }

  // ── rows ──────────────────────────────────────────────────────────────────
  row(d: LeaseDueRow): LbRow {
    return this.rows()[d.contractId] ?? { selected: false, billTo: null, preview: null, previewError: null, loading: false, open: false };
  }

  private patch(d: LeaseDueRow, p: Partial<LbRow>): void {
    this.rows.update(r => ({ ...r, [d.contractId]: { ...this.row(d), ...p } }));
  }

  /** Arrears contract not due yet: today (part of the cycle); otherwise the period end. */
  private defaultBillTo(d: LeaseDueRow): Date | null {
    const to = fromIso(d.periodTo);
    if (d.billingMode === 'arrears' && to && to > this.today) {
      const from = fromIso(d.periodFrom);
      return from && from <= this.today ? new Date(this.today) : null;
    }
    return to;
  }

  minBillTo(d: LeaseDueRow): Date | null { return fromIso(d.periodFrom); }

  maxBillTo(d: LeaseDueRow): Date | null {
    const end = fromIso(d.periodTo);
    return d.billingMode === 'arrears' && end && end > this.today ? new Date(this.today) : end;
  }

  /** Amount shown / sent as expected: the preview when loaded, else the due list's. */
  amount(d: LeaseDueRow): number {
    const r = this.row(d);
    return r.preview ? r.preview.total : (toIso(r.billTo) === d.periodTo ? d.total : 0);
  }

  /** GST of the amount above (same source). */
  gst(d: LeaseDueRow): number {
    const r = this.row(d);
    return r.preview ? (r.preview.taxTotal ?? 0) : (toIso(r.billTo) === d.periodTo ? (d.taxTotal ?? 0) : 0);
  }

    canSelect(d: LeaseDueRow): boolean {
    const r = this.row(d);
    if (!r.billTo || d.state === 'ended') return false;
    if (r.preview) return true;   // lines to bill, or an empty period to close (369)
    return d.state === 'ready' || d.state === 'check' || d.state === 'nothing';
  }

  /** Nothing to charge in this period (e.g. meter-only contract, no reading in it). */
  isNothing(d: LeaseDueRow): boolean {
    const r = this.row(d);
    return r.preview ? r.preview.lines.length === 0 : d.state === 'nothing';
  }

  setBillTo(d: LeaseDueRow, value: Date | null): void {
    this.patch(d, { billTo: value, preview: null, previewError: null, selected: false });
    if (value) this.preview(d, true);
  }

  toggleOpen(d: LeaseDueRow): void {
    const r = this.row(d);
    this.patch(d, { open: !r.open });
    if (!r.open && !r.preview && r.billTo) this.preview(d, false);
  }

  preview(d: LeaseDueRow, selectWhenBillable: boolean): void {
    const r = this.row(d);
    if (!r.billTo) return;
    this.patch(d, { loading: true, previewError: null });
    this.api.previewBill(d.contractId, toIso(r.billTo)).subscribe({
      next: res => {
        const p = res.data ?? null;
        this.patch(d, { loading: false, preview: p, selected: selectWhenBillable && !!p && p.lines.length > 0 ? true : this.row(d).selected });
      },
      error: err => this.patch(d, { loading: false, preview: null, previewError: LeaseService.errorMessage(err), selected: false })
    });
  }

  toggleSelect(d: LeaseDueRow, on: boolean): void {
    this.patch(d, { selected: on && this.canSelect(d) });
  }

  selectAllReady(): void {
    const next = { ...this.rows() };
        for (const d of this.visibleDue()) if (this.canSelect(d) && !this.isNothing(d)) next[d.contractId] = { ...this.row(d), selected: true };
    this.rows.set(next);
  }

  // ── generate ──────────────────────────────────────────────────────────────
  generate(): void {
    const chosen = this.selected();
    if (!chosen.length) { this.toast.error('Tick the contracts to bill.'); return; }
    if (!this.invoiceDate()) { this.toast.error('Enter the invoice date.'); return; }
    const total = this.selectedTotal().toFixed(2);
    const grand = this.selectedGrand().toFixed(2);
    const empty = chosen.filter(d => this.isNothing(d)).length;
    const how = this.postDirectly() ? 'and POST the Sales Invoice(s) (accounts entries are made now)' : 'as DRAFT Sales Invoice(s)';
    const emptyNote = empty ? `\n\n${empty} period(s) with nothing to bill will be closed without an invoice.` : '';
    if (!window.confirm(`Create ${chosen.length} lease bill(s): ₹${total} + GST = ₹${grand}, ${how}?${emptyNote}`)) return;
    this.generating.set(true);
    this.results.set([]);
    this.api.generateBills({
      mode: this.mode(),
      invoiceDate: toIso(this.invoiceDate()),
      remarks: this.remarks().trim() || null,
      contracts: chosen.map(d => ({ contractId: d.contractId, periodTo: toIso(this.row(d).billTo), expectedTotal: this.amount(d),
                                     confirmNothing: this.isNothing(d) }))
    }).subscribe({
      next: res => {
        this.generating.set(false);
        const list = res.data ?? [];
        this.results.set(list);
        const ok = list.filter(x => x.ok).length;
        if (ok) this.toast.success(res.message || `${ok} bill(s) created.`);
        if (list.some(x => !x.ok)) this.toast.error(`${list.filter(x => !x.ok).length} could not be billed; see the results.`);
        this.loadDue();
        this.loadBills();
      },
      error: err => { this.generating.set(false); this.fail(err); }
    });
  }

    billStatusLabel(status: string): string {
    return ({ created: 'Created', invoiced: 'Invoice made', released: 'Released' } as Record<string, string>)[status] ?? status;
  }

  // ── history ───────────────────────────────────────────────────────────────
  toggleBill(b: LeaseBill): void {
    this.openBills.update(m => ({ ...m, [b.id]: !m[b.id] }));
  }

  canRelease(b: LeaseBill): boolean {
    return b.status !== 'released' && (!b.invoiceId || b.invoiceStatus === 'cancelled');
  }

  release(b: LeaseBill): void {
    if (!window.confirm(`Release the bill of ${b.contractNo} (${this.date(b.periodFrom)} to ${this.date(b.periodTo)})? Its period and readings can be billed again.`)) return;
    this.api.releaseBill(b.id).subscribe({
      next: () => { this.toast.success('Bill released.'); this.loadDue(); this.loadBills(); },
      error: err => this.fail(err)
    });
  }

  canCancelInvoice(b: LeaseBill): boolean {
    return b.status !== 'released' && !!b.invoiceId && b.invoiceStatus === 'draft';
  }

  cancelInvoice(b: LeaseBill): void {
    if (!window.confirm(`Cancel draft invoice ${b.invoiceNumber} of ${b.contractNo}? The bill is released and the period can be billed again.`)) return;
    this.api.cancelBillInvoice(b.id).subscribe({
      next: () => { this.toast.success(`Invoice ${b.invoiceNumber} cancelled; bill released.`); this.loadDue(); this.loadBills(); },
      error: err => this.fail(err)
    });
  }

  // ── helpers ───────────────────────────────────────────────────────────────
  private fail(err: unknown): void { this.toast.error(LeaseService.errorMessage(err)); }

  date(v: string | null | undefined): string {
    const d = fromIso(v);
    return d ? d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-') : '-';
  }

  stateClass(state: string): string {
    return ({ ready: 'badge-success', check: 'badge-warning', not_due: 'badge-info', invoiced: 'badge-success', released: '' } as Record<string, string>)[state] ?? '';
  }

  invoiceStatusClass(status: string | null): string {
    return ({ posted: 'badge-success', draft: 'badge-info', cancelled: 'badge-warning' } as Record<string, string>)[status ?? ''] ?? '';
  }
}