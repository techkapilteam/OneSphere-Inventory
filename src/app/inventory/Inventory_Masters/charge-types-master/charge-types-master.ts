import { CommonModule } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NgSelectModule } from '@ng-select/ng-select';
import { AuthService } from '../../../core/host/host-bridge';
// Same import line as purchase-invoice.ts uses for its txService (copy it from there if the path differs)
import { InventoryTransactionsService } from '../../Inventory_Shared/inventory-transactions.service';
import { toInventoryTitleCase } from '../../Inventory_Shared/inventory-text-case.util';
import { chargeTypesMasterConfig } from '../../Inventory_Shared/inventory-screen.model';
import { InventoryScreenShell } from '../../Inventory_Shared/inventory-screen-shell/inventory-screen-shell';
import { attachInventorySaveToast } from '../../Inventory_Shared/inventory-save-toast/inventory-save-toast.component';
import { InventoryConfigService } from '../../Inventory_Shared/inventory-config.service';

/** One charge type as the screen uses it (API sends camelCase; snake_case also accepted). */
export interface ChargeTypeRow {
  id: number;
  code: string;
  name: string;
  useOn: 'sales' | 'purchase' | 'both';
  sacCode: string | null;
  gstRule: 'highest' | 'fixed';
  gstRate: number;
  salesLedger: string;        // current name in Accounts when linked, else the name in the master
  purchaseLedger: string;
  salesLinked: boolean;       // posted at least once -> ledger is fixed, rename it in Accounts
  purchaseLinked: boolean;
  usedPosted: number;
  usedDrafts: number;
  status: 'active' | 'inactive';
}

const SCREEN = 'INV_M_CHARGE_TYPES';

@Component({
  selector: 'app-inventory-charge-types-master',
  standalone: true,
  imports: [CommonModule, FormsModule, NgSelectModule, InventoryScreenShell],
  templateUrl: './charge-types-master.html'
})
export class InventoryChargeTypesMasterComponent implements OnInit {
  private svc  = inject(InventoryTransactionsService);
  private auth = inject(AuthService);

  readonly config = chargeTypesMasterConfig;

  // ── permissions (Company / Super Admin always true; others as ticked in Roles & Permissions)
  readonly canCreate = signal(false);
  readonly canUpdate = signal(false);

  // ── list
  rows      = signal<ChargeTypeRow[]>([]);
  loading   = signal(true);
  search    = signal('');

  readonly visibleRows = computed(() => {
    const q = this.search().trim().toLowerCase();
    if (!q) return this.rows();
    return this.rows().filter(r =>
      [r.name, r.code, r.sacCode, r.salesLedger, r.purchaseLedger].some(v => String(v ?? '').toLowerCase().includes(q)));
  });

  // ── form
  editingId      = signal<number | null>(null);
  name           = signal('');
  useOn          = signal<'sales' | 'purchase' | 'both'>('both');
  sacCode        = signal('');
  gstRule        = signal<'highest' | 'fixed'>('highest');
  gstRate        = signal<number>(18);
  salesLedger    = signal('');
  purchaseLedger = signal('');
  status         = signal<'active' | 'inactive'>('active');
  // the user typed a ledger name himself -> stop filling it from the charge name
  private salesTouched    = false;
  private purchaseTouched = false;

  readonly editingRow = computed(() => this.rows().find(r => r.id === this.editingId()) ?? null);
  readonly salesLocked    = computed(() => !!this.editingRow()?.salesLinked);
  readonly purchaseLocked = computed(() => !!this.editingRow()?.purchaseLinked);
  readonly showSales      = computed(() => this.useOn() !== 'purchase');
  readonly showPurchase   = computed(() => this.useOn() !== 'sales');
  readonly canSave        = computed(() => this.editingId() ? this.canUpdate() : this.canCreate());

  readonly useOnOptions = [
    { value: 'both', label: 'Both (Sales & Purchase)' },
    { value: 'sales', label: 'Sales Invoice only' },
    { value: 'purchase', label: 'Purchase Invoice only' }
  ];
  readonly gstRuleOptions = [
    { value: 'highest', label: 'Highest GST of the invoice lines' },
    { value: 'fixed', label: 'Fixed rate' }
  ];
  private config2 = inject(InventoryConfigService);
  private gstGuide = signal<any>(null);
  // 346b: same GST rate master as the invoices; the charge's own rate is kept in the list
  readonly gstRateOptions = computed<number[]>(() => {
    const slabs = ((this.gstGuide()?.slabs) ?? []) as any[];
    const fromGuide = slabs.map(s => Number(s?.rate ?? s?.gstRate ?? s?.gst_rate)).filter(r => Number.isFinite(r) && r >= 0);
    const base = fromGuide.length ? fromGuide : [0, 5, 12, 18, 28, 40];
    const current = Number(this.gstRate());
    return [...new Set([...base, ...(Number.isFinite(current) ? [current] : [])])].sort((a, b) => a - b);
  });

  // ── page state
  saving    = signal(false);
  saveMsg   = signal('');
  saveError = signal('');

  constructor() {
    attachInventorySaveToast(this.saveMsg, this.saveError);
  }

  ngOnInit(): void {
    this.canCreate.set(this.auth.can(SCREEN, 'create'));
    this.canUpdate.set(this.auth.can(SCREEN, 'update'));
    this.load();
    this.config2.getGstGuide().subscribe({
      next: res => this.gstGuide.set(res?.data ?? null),
      error: () => this.gstGuide.set(null)
    });
  }

  load(): void {
    this.loading.set(true);
    this.svc.getChargeTypes(null, true).subscribe({
      next: res => {
        this.rows.set((res?.data ?? []).map((r: any) => this.normalize(r)));
        this.loading.set(false);
      },
      error: err => {
        this.loading.set(false);
        this.saveError.set(err?.error?.message ?? err?.error?.title ?? 'Could not load charge types');
      }
    });
  }

  // ── form events
  onNameChange(value: string): void {
    const name = toInventoryTitleCase(value ?? '');
    this.name.set(name);
    // new charge: suggest the ledger names from the charge name until the user types his own
    if (!this.editingId()) {
      const base = name.trim().toUpperCase();
      if (!this.salesTouched)    this.salesLedger.set(base ? `${base} RECOVERED` : '');
      if (!this.purchaseTouched) this.purchaseLedger.set(base ? `${base} ON PURCHASE` : '');
    }
  }

  onSalesLedgerChange(value: string): void {
    this.salesTouched = true;
    this.salesLedger.set(String(value ?? '').toUpperCase());
  }

  onPurchaseLedgerChange(value: string): void {
    this.purchaseTouched = true;
    this.purchaseLedger.set(String(value ?? '').toUpperCase());
  }

  onSacChange(value: string): void {
    this.sacCode.set(String(value ?? '').replace(/\D/g, '').slice(0, 8));
  }

  editRow(row: ChargeTypeRow): void {
    this.editingId.set(row.id);
    this.name.set(row.name);
    this.useOn.set(row.useOn);
    this.sacCode.set(row.sacCode ?? '');
    this.gstRule.set(row.gstRule);
    this.gstRate.set(row.gstRule === 'fixed' ? row.gstRate : 18);
    this.salesLedger.set(row.salesLedger);
    this.purchaseLedger.set(row.purchaseLedger);
    this.status.set(row.status);
    this.salesTouched = true;
    this.purchaseTouched = true;
    this.saveError.set('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  clearForm(): void {
    this.editingId.set(null);
    this.name.set('');
    this.useOn.set('both');
    this.sacCode.set('');
    this.gstRule.set('highest');
    this.gstRate.set(18);
    this.salesLedger.set('');
    this.purchaseLedger.set('');
    this.status.set('active');
    this.salesTouched = false;
    this.purchaseTouched = false;
    this.saveError.set('');
  }

  save(): void {
    const error = this.validate();
    if (error) { this.saveError.set(error); return; }
    if (!this.canSave()) { this.saveError.set("You don't have permission to save charge types."); return; }

    const body = {
      chargeName: this.name().trim(),
      useOn: this.useOn(),
      sacCode: this.sacCode().trim() || null,
      gstRule: this.gstRule(),
      gstRate: this.gstRule() === 'fixed' ? Number(this.gstRate()) : 0,
      // empty = the server keeps the existing ledger (edit) or makes "<NAME> RECOVERED / ON PURCHASE" (new)
      salesAccountName: this.salesLedger().trim() || null,
      purchaseAccountName: this.purchaseLedger().trim() || null,
      status: this.status()
    };

    this.saving.set(true);
    this.saveError.set('');
    const editing = this.editingId();
    this.svc.saveChargeType(body, editing).subscribe({
      next: () => {
        this.saving.set(false);
        this.saveMsg.set(editing ? `"${body.chargeName}" updated` : `"${body.chargeName}" added`);
        setTimeout(() => this.saveMsg.set(''), 4000);
        this.clearForm();
        this.load();
      },
      error: err => {
        this.saving.set(false);
        this.saveError.set(err?.error?.message ?? err?.error?.title ?? 'Save failed');
      }
    });
  }

  // ── helpers for the template
  useOnLabel(v: string): string {
    return v === 'sales' ? 'Sales' : v === 'purchase' ? 'Purchase' : 'Both';
  }

  gstLabel(r: ChargeTypeRow): string {
    return r.gstRule === 'fixed' ? `Fixed ${r.gstRate}%` : 'Highest of lines';
  }

  private validate(): string {
    const name = this.name().trim();
    if (!name) return 'Enter the charge name.';
    const dup = this.rows().find(r => r.name.trim().toLowerCase() === name.toLowerCase() && r.id !== this.editingId());
    if (dup) return `Charge "${dup.name}" already exists.`;
    const sac = this.sacCode().trim();
    if (sac && !/^99\d{2,6}$/.test(sac)) return 'SAC must start with 99 (e.g. 9965 for transport).';
    if (this.showSales() && !this.salesLocked() && !this.salesLedger().trim() && this.editingId())
      return 'Enter the sales ledger name.';
    if (this.showPurchase() && !this.purchaseLocked() && !this.purchaseLedger().trim() && this.editingId())
      return 'Enter the purchase ledger name.';
    if (this.salesLedger().trim() && this.salesLedger().trim() === this.purchaseLedger().trim())
      return 'The sales and purchase ledgers need different names.';
    return '';
  }

  private normalize(r: any): ChargeTypeRow {
    const pick = (camel: string, snake: string) => r?.[camel] ?? r?.[snake];
    const useOn = String(pick('useOn', 'use_on') ?? 'both').toLowerCase();
    return {
      id: Number(r?.id),
      code: String(pick('chargeCode', 'charge_code') ?? ''),
      name: String(pick('chargeName', 'charge_name') ?? ''),
      useOn: (useOn === 'sales' || useOn === 'purchase') ? useOn : 'both',
      sacCode: pick('sacCode', 'sac_code') || null,
      gstRule: pick('gstRule', 'gst_rule') === 'fixed' ? 'fixed' : 'highest',
      gstRate: Number(pick('gstRate', 'gst_rate') ?? 0) || 0,
      salesLedger: String(pick('salesLedgerCurrent', 'sales_ledger_current') ?? pick('salesAccountName', 'sales_account_name') ?? ''),
      purchaseLedger: String(pick('purchaseLedgerCurrent', 'purchase_ledger_current') ?? pick('purchaseAccountName', 'purchase_account_name') ?? ''),
      salesLinked: !!pick('salesLedgerLinked', 'sales_ledger_linked'),
      purchaseLinked: !!pick('purchaseLedgerLinked', 'purchase_ledger_linked'),
      usedPosted: Number(pick('usedPosted', 'used_posted') ?? 0) || 0,
      usedDrafts: Number(pick('usedDrafts', 'used_drafts') ?? 0) || 0,
      status: String(r?.status ?? 'active').toLowerCase() === 'inactive' ? 'inactive' : 'active'
    };
  }
}