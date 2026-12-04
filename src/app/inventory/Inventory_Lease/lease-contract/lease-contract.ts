import { CommonModule } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NgSelectModule } from '@ng-select/ng-select';
import { DatePickerModule } from 'primeng/datepicker';
import { InventoryScreenShell } from '../../Inventory_Shared/inventory-screen-shell/inventory-screen-shell';
import { InventoryQuickAddModalComponent } from '../../Inventory_Shared/inventory-quick-add-modal/inventory-quick-add-modal.component';
import { createInventoryToast } from '../../Inventory_Shared/inventory-save-toast/inventory-save-toast.component';
import { leaseContractConfig } from '../shared/lease-screen-configs';
import { LeaseService } from '../shared/lease.service';
import {
  LEASE_CYCLE_OPTIONS, LEASE_MODE_OPTIONS, LEASE_STATUS_LABELS, LeasableAsset, LeasableSerial, LeaseAsset,
  LeaseBillingCycle, LeaseBillingMode, LeaseChargeItem, LeaseContract, LeaseContractListItem, LeaseContractRequest,
  LeaseMeter, LeaseRate, LeaseSlab, LeaseStatusAction, MeterType
} from '../shared/lease.models';

/* Lease Contracts (v2). Extends the screen shell only for the shared customer picker, the quick-add
   popups and the guide panel; everything this screen adds is prefixed "lc" so it never clashes with
   (or overrides) a shell member. All state is in signals and updated immutably. */

interface LcHeader {
  startDate: Date | null;
  endDate: Date | null;
  billingCycle: LeaseBillingCycle;
  billingMode: LeaseBillingMode;
  securityDeposit: number | null;
  escalationPct: number | null;
  remarks: string;
}

const BLANK_HEADER = (): LcHeader => ({
  startDate: null, endDate: null, billingCycle: 'monthly', billingMode: 'arrears',
  securityDeposit: 0, escalationPct: 0, remarks: ''
});

const blankRate = (): LeaseRate => ({ effectiveFrom: null, rate: null, freeQty: 0, minCharge: 0, slabs: [] });
const blankMeter = (): LeaseMeter => ({ meterDefId: null, chargeProductId: null, openingReading: 0, rates: [blankRate()] });
const blankAsset = (): LeaseAsset => ({
  productId: null, serialUnitId: null, assetRef: null, siteSameAsCustomer: true,
  siteAddress: null, siteState: null, siteDistrict: null, siteCity: null, sitePincode: null,
  rentAmount: null, rentProductId: null, meters: []
});

/** yyyy-mm-dd of a local date (no time zone shift). */
function toIso(d: Date | null): string | null {
  if (!d) return null;
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return z.toISOString().slice(0, 10);
}
/** Local date from yyyy-mm-dd. */
function fromIso(v: string | null | undefined): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v ?? ''));
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
}
const num = (v: unknown): number => (v === null || v === undefined || v === '' ? 0 : Number(v));

@Component({
  selector: 'app-inventory-lease-contract',
  standalone: true,
  imports: [CommonModule, FormsModule, NgSelectModule, DatePickerModule, InventoryScreenShell, InventoryQuickAddModalComponent],
  templateUrl: './lease-contract.html',
  styleUrl: './lease-contract.scss'
})
export class InventoryLeaseContractComponent extends InventoryScreenShell implements OnInit {
  override readonly config = leaseContractConfig;

  private readonly lcApi = inject(LeaseService);
  private readonly lcToast = createInventoryToast();

  readonly lcCycleOptions = LEASE_CYCLE_OPTIONS;
  readonly lcModeOptions = LEASE_MODE_OPTIONS;
  readonly lcStatusLabels = LEASE_STATUS_LABELS;

  // ── lookups ───────────────────────────────────────────────────────────────
  readonly lcLeasable = signal<LeasableAsset[]>([]);
  readonly lcChargeItems = signal<LeaseChargeItem[]>([]);
  readonly lcMeterTypes = signal<MeterType[]>([]);

  // ── form ──────────────────────────────────────────────────────────────────
  readonly lcEditing = signal<LeaseContract | null>(null);
  readonly lcHeader = signal<LcHeader>(BLANK_HEADER());
  readonly lcAssets = signal<LeaseAsset[]>([]);
  /** Asset row whose meters panel is open. */
  readonly lcOpenMeters = signal<number | null>(null);
  /** "asset-meter" whose slab editor is open. */
  readonly lcOpenSlabs = signal<string | null>(null);
  readonly lcSaving = signal(false);

  /** Draft (or new): everything editable. Active / suspended: header locked, only new assets. */
  readonly lcFullEdit = computed(() => !this.lcEditing() || this.lcEditing()!.status === 'draft');
  readonly lcReadOnly = computed(() => !!this.lcEditing() && !['draft', 'active', 'suspended'].includes(this.lcEditing()!.status));

    /** Serial options per asset row, rebuilt only when the rows or the leasable list change
   *  (ng-select loses a pick when its list is a new array on every refresh). */
  readonly lcSerialOptionsByRow = computed(() => this.lcAssets().map((_, i) => this.lcSerialOptions(i)));

  /** Meter-type options per asset row and meter (a type is used once per asset). */
  readonly lcMeterTypeOptionsByRow = computed(() => {
    const types = this.lcMeterTypes();
    return this.lcAssets().map(a => a.meters.map((_, j) => {
      const used = new Set(a.meters.filter((m, k) => k !== j).map(m => m.meterDefId));
      return types.filter(t => !used.has(t.id));
    }));
  });

  // ── saved contracts ───────────────────────────────────────────────────────
  readonly lcContracts = signal<LeaseContractListItem[]>([]);
  readonly lcStatusFilter = signal('');
  readonly lcSearch = signal('');
  readonly lcLoading = signal(false);
  readonly lcExpanded = signal<Record<number, LeaseContract | 'loading'>>({});

  readonly lcFilteredContracts = computed(() => {
    const q = this.lcSearch().trim().toLowerCase();
    const all = this.lcContracts();
    return q ? all.filter(c => `${c.contractNo} ${c.customerName ?? ''} ${c.leaseItems ?? ''} ${c.status}`.toLowerCase().includes(q)) : all;
  });

  override ngOnInit(): void {
    super.ngOnInit();
    this.lcLoadLookups();
    this.lcLoadContracts();
  }

  // ── lookups ───────────────────────────────────────────────────────────────
  lcLoadLookups(contractId?: number | null): void {
    this.lcApi.getLeasableAssets(contractId).subscribe({
      next: res => this.lcLeasable.set(res.data ?? []), error: err => this.lcFail(err)
    });
    this.lcApi.getChargeItems().subscribe({
      next: res => this.lcChargeItems.set(res.data ?? []), error: err => this.lcFail(err)
    });
    this.lcApi.getMeterTypes('active').subscribe({
      next: res => this.lcMeterTypes.set(res.data ?? []), error: err => this.lcFail(err)
    });
  }

  private lcFail(err: unknown): void { this.lcToast.error(LeaseService.errorMessage(err)); }

  lcProduct(productId: number | null): LeasableAsset | undefined {
    return this.lcLeasable().find(p => p.productId === productId);
  }

  /** Free serials of the row's asset, minus those picked on other rows. */
  lcSerialOptions(index: number): LeasableSerial[] {
    const asset = this.lcAssets()[index];
    const product = this.lcProduct(asset?.productId ?? null);
    const taken = new Set(this.lcAssets().filter((a, i) => i !== index && a.serialUnitId).map(a => a.serialUnitId));
    const list = (product?.serials ?? []).filter(s => !taken.has(s.serialUnitId));
    // a saved serial that is no longer "free" (e.g. on this contract) stays shown
    if (asset?.serialUnitId && !list.some(s => s.serialUnitId === asset.serialUnitId)) {
      list.unshift({ serialUnitId: asset.serialUnitId, serialNo: asset.serialNo || String(asset.serialUnitId), branchName: null });
    }
    return list;
  }

  lcMeterTypeOptions(index: number, meterIndex: number): MeterType[] {
    const used = new Set((this.lcAssets()[index]?.meters ?? []).filter((m, j) => j !== meterIndex).map(m => m.meterDefId));
    return this.lcMeterTypes().filter(t => !used.has(t.id));
  }

    /** All meter types already used on this asset? */
  lcCanAddMeter(index: number): boolean {
    return (this.lcAssets()[index]?.meters.length ?? 0) < this.lcMeterTypes().length;
  }

  // ── customer (shell picker) ───────────────────────────────────────────────
  lcCustomerId(): number | null {
    const v = this.formValues()['customer'];
    return v ? (this.findCustomerBySelection(v)?.id ?? null) : null;
  }

  /** Address of the picked customer (from the master), shown under the header. */
  lcCustomerAddress(): string {
    const edit = this.lcEditing();
    if (edit && edit.customerId === this.lcCustomerId() && edit.customerAddress) {
      const a = edit.customerAddress;
      return [a.address, a.city, a.district, a.state, a.pincode].filter(Boolean).join(', ');
    }
    const c: any = this.findCustomerBySelection(this.formValues()['customer']);
    return c ? [c.address, c.city, c.district, c.state ?? c.state_name, c.pincode].filter(Boolean).join(', ') : '';
  }

  private lcSelectCustomerById(id: number): void {
    const field = this.bodyFieldByKey('customer');
    const option = (field?.options ?? []).find((o: string) => this.findCustomerBySelection(o)?.id === id);
    this.collectFormField('customer', option ?? '');
  }

  // ── header ────────────────────────────────────────────────────────────────
  lcSetHeader<K extends keyof LcHeader>(key: K, value: LcHeader[K]): void {
    this.lcHeader.update(h => ({ ...h, [key]: value }));
  }

  // ── assets (immutable updates) ────────────────────────────────────────────
  lcAssetLocked(index: number): boolean {
    return !this.lcFullEdit() && !!this.lcAssets()[index]?.id;
  }

  lcAddAsset(): void {
    this.lcAssets.update(list => [...list, blankAsset()]);
  }

  lcRemoveAsset(index: number): void {
    this.lcAssets.update(list => list.filter((_, i) => i !== index));
    if (this.lcOpenMeters() === index) this.lcOpenMeters.set(null);
  }

  lcPatchAsset(index: number, patch: Partial<LeaseAsset>): void {
    this.lcAssets.update(list => list.map((a, i) => (i === index ? { ...a, ...patch } : a)));
  }

  lcSetAssetProduct(index: number, productId: number | null): void {
    const p = this.lcProduct(productId);
    this.lcPatchAsset(index, { productId, productName: p?.productName ?? null, serialUnitId: null, serialNo: null, assetRef: null });
  }

  lcSetAssetSerial(index: number, serialUnitId: number | null): void {
    const s = this.lcSerialOptions(index).find(x => x.serialUnitId === serialUnitId);
    this.lcPatchAsset(index, { serialUnitId, serialNo: s?.serialNo ?? null, assetRef: s?.serialNo ?? null });
  }

  lcToggleMeters(index: number): void {
    this.lcOpenMeters.set(this.lcOpenMeters() === index ? null : index);
    this.lcOpenSlabs.set(null);
  }

  // meters of an asset
  private lcPatchMeters(index: number, fn: (meters: LeaseMeter[]) => LeaseMeter[]): void {
    this.lcAssets.update(list => list.map((a, i) => (i === index ? { ...a, meters: fn(a.meters) } : a)));
  }

  lcAddMeter(index: number): void { this.lcPatchMeters(index, ms => [...ms, blankMeter()]); }

  lcRemoveMeter(index: number, m: number): void { this.lcPatchMeters(index, ms => ms.filter((_, j) => j !== m)); }

  lcPatchMeter(index: number, m: number, patch: Partial<LeaseMeter>): void {
    this.lcPatchMeters(index, ms => ms.map((x, j) => (j === m ? { ...x, ...patch } : x)));
  }

  /** The first (current) rate plan of a meter; later plans come through amendments. */
  lcRate(meter: LeaseMeter): LeaseRate { return meter.rates[0] ?? blankRate(); }

  lcPatchRate(index: number, m: number, patch: Partial<LeaseRate>): void {
    this.lcPatchMeters(index, ms => ms.map((x, j) => {
      if (j !== m) return x;
      const rates = x.rates.length ? [...x.rates] : [blankRate()];
      rates[0] = { ...rates[0], ...patch };
      return { ...x, rates };
    }));
  }

  lcSlabKey(index: number, m: number): string { return `${index}-${m}`; }

  lcToggleSlabs(index: number, m: number): void {
    const key = this.lcSlabKey(index, m);
    this.lcOpenSlabs.set(this.lcOpenSlabs() === key ? null : key);
  }

  lcAddSlab(index: number, m: number): void {
    const slabs = this.lcRate(this.lcAssets()[index].meters[m]).slabs;
    const last = slabs[slabs.length - 1];
    this.lcPatchRate(index, m, { slabs: [...slabs, { fromQty: last?.toQty ?? (slabs.length ? null : 0), toQty: null, slabRate: null }] });
  }

  lcPatchSlab(index: number, m: number, k: number, patch: Partial<LeaseSlab>): void {
    const slabs = this.lcRate(this.lcAssets()[index].meters[m]).slabs.map((s, i) => (i === k ? { ...s, ...patch } : s));
    this.lcPatchRate(index, m, { slabs });
  }

  lcRemoveSlab(index: number, m: number, k: number): void {
    const slabs = this.lcRate(this.lcAssets()[index].meters[m]).slabs.filter((_, i) => i !== k);
    this.lcPatchRate(index, m, { slabs });
  }

  lcMeterSummary(asset: LeaseAsset): string {
    if (!asset.meters.length) return 'No meters';
    return asset.meters.map(m => this.lcMeterTypes().find(t => t.id === m.meterDefId)?.meterName ?? m.meterName ?? 'Meter').join(', ');
  }

  // ── form actions ──────────────────────────────────────────────────────────
  lcClear(): void {
    this.lcEditing.set(null);
    this.lcHeader.set(BLANK_HEADER());
    this.lcAssets.set([]);
    this.lcOpenMeters.set(null);
    this.lcOpenSlabs.set(null);
    this.collectFormField('customer', '');
    this.lcLoadLookups();
  }

  lcEdit(id: number): void {
    this.lcApi.getContract(id).subscribe({
      next: res => {
        const c = res.data;
        if (!c) return;
        this.lcEditing.set(c);
        this.lcSelectCustomerById(c.customerId);
        this.lcHeader.set({
          startDate: fromIso(c.startDate), endDate: fromIso(c.endDate), billingCycle: c.billingCycle, billingMode: c.billingMode,
          securityDeposit: c.securityDeposit, escalationPct: c.escalationPct, remarks: c.remarks ?? ''
        });
        this.lcAssets.set(c.assets.map(a => ({
          ...a,
          meters: a.meters.map(m => ({ ...m, rates: m.rates.length ? m.rates.map(r => ({ ...r, slabs: [...r.slabs] })) : [blankRate()] }))
        })));
        this.lcOpenMeters.set(null);
        this.lcLoadLookups(c.id);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      },
      error: err => this.lcFail(err)
    });
  }

  /** Problems the server would refuse anyway, caught before the call. */
  private lcValidate(): string | null {
    const h = this.lcHeader();
    if (this.lcFullEdit()) {
      if (!this.lcCustomerId()) return 'Select the customer.';
      if (!h.startDate) return 'Enter the contract start date.';
    }
    if (h.endDate && h.startDate && h.endDate < h.startDate) return 'End date cannot be before the start date.';
    const assets = this.lcAssets();
    if (!assets.length) return 'Add at least one asset.';
    for (const [i, a] of assets.entries()) {
      if (this.lcAssetLocked(i)) continue;
      const row = `Asset row ${i + 1}`;
      if (!a.productId) return `${row}: pick the asset.`;
      const p = this.lcProduct(a.productId);
      if (p && !p.serialTracked && !String(a.assetRef ?? '').trim()) return `${row}: enter the asset number.`;
      if (!a.siteSameAsCustomer && (!String(a.siteAddress ?? '').trim() || !String(a.siteState ?? '').trim())) {
        return `${row}: enter the installation address and its state.`;
      }
      if (num(a.rentAmount) <= 0 && !a.meters.length) return `${row}: give it a rent or at least one meter.`;
      for (const [j, m] of a.meters.entries()) {
        if (!m.meterDefId) return `${row}, meter ${j + 1}: pick the meter type.`;
        if (!m.chargeProductId) return `${row}, meter ${j + 1}: pick the charge item.`;
        const r = this.lcRate(m);
        if (!r.slabs.length && r.rate === null) return `${row}, meter ${j + 1}: enter the rate (or slabs).`;
        for (const [k, s] of r.slabs.entries()) {
          if (s.fromQty === null || s.slabRate === null) return `${row}, meter ${j + 1}, slab ${k + 1}: enter "from" and the rate.`;
          if (s.toQty === null && k < r.slabs.length - 1) return `${row}, meter ${j + 1}: only the last slab can be open-ended.`;
        }
      }
    }
    return null;
  }

  private lcRequest(): LeaseContractRequest {
    const h = this.lcHeader();
    const edit = this.lcEditing();
    return {
      customerId: this.lcCustomerId() ?? edit?.customerId ?? null,
      startDate: toIso(h.startDate) ?? edit?.startDate ?? null,
      endDate: toIso(h.endDate),
      billingCycle: h.billingCycle,
      billingMode: h.billingMode,
      securityDeposit: num(h.securityDeposit),
      escalationPct: num(h.escalationPct),
      pooledFreeUnits: edit?.pooledFreeUnits ?? false,
      minChargeScope: edit?.minChargeScope ?? 'meter',
      contractMinCharge: edit?.contractMinCharge ?? 0,
      remarks: h.remarks.trim() || null,
      segmentId: this.currentSegmentId ?? null,
      assets: this.lcAssets().map(a => ({
        ...a,
        assetRef: String(a.assetRef ?? '').trim() || null,
        rentAmount: num(a.rentAmount),
        meters: a.meters.map(m => ({
          ...m,
          openingReading: num(m.openingReading),
          rates: m.rates.map(r => ({
            ...r,
            rate: num(r.rate), freeQty: num(r.freeQty), minCharge: num(r.minCharge),
            slabs: r.slabs.map(s => ({ fromQty: num(s.fromQty), toQty: s.toQty === null || (s.toQty as any) === '' ? null : Number(s.toQty), slabRate: num(s.slabRate) }))
          }))
        }))
      }))
    };
  }

  lcSave(activate: boolean): void {
    const problem = this.lcValidate();
    if (problem) { this.lcToast.error(problem); return; }
    const edit = this.lcEditing();
    this.lcSaving.set(true);
    this.lcApi.saveContract(this.lcRequest(), edit?.id).subscribe({
      next: res => {
        const saved = res.data!;
        if (activate && saved.status === 'draft') {
          this.lcApi.setContractStatus(saved.id, 'activate').subscribe({
            next: r2 => this.lcAfterSave(r2.data ?? saved, `Contract ${saved.contractNo} saved and activated.`),
            error: err => { this.lcAfterSave(saved, `Contract ${saved.contractNo} saved as draft.`); this.lcFail(err); }
          });
        } else {
          this.lcAfterSave(saved, res.message || `Contract ${saved.contractNo} saved.`);
        }
      },
      error: err => { this.lcSaving.set(false); this.lcFail(err); }
    });
  }

  private lcAfterSave(saved: LeaseContract, message: string): void {
    this.lcSaving.set(false);
    this.lcToast.success(message);
    this.lcExpanded.update(m => { const n = { ...m }; delete n[saved.id]; return n; });
    this.lcLoadContracts();
    this.lcClear();
  }

  // ── saved contracts ───────────────────────────────────────────────────────
  lcLoadContracts(): void {
    this.lcLoading.set(true);
    this.lcApi.getContracts({ status: this.lcStatusFilter() || undefined }).subscribe({
      next: res => { this.lcLoading.set(false); this.lcContracts.set(res.data ?? []); },
      error: err => { this.lcLoading.set(false); this.lcFail(err); }
    });
  }

  lcToggleExpand(id: number): void {
    const cur = this.lcExpanded();
    if (cur[id]) {
      this.lcExpanded.update(m => { const n = { ...m }; delete n[id]; return n; });
      return;
    }
    this.lcExpanded.update(m => ({ ...m, [id]: 'loading' }));
    this.lcApi.getContract(id).subscribe({
      next: res => this.lcExpanded.update(m => ({ ...m, [id]: res.data! })),
      error: err => { this.lcExpanded.update(m => { const n = { ...m }; delete n[id]; return n; }); this.lcFail(err); }
    });
  }

  lcExpandedContract(id: number): LeaseContract | null {
    const v = this.lcExpanded()[id];
    return v && v !== 'loading' ? v : null;
  }

  lcIsExpanding(id: number): boolean { return this.lcExpanded()[id] === 'loading'; }

  lcRateText(m: LeaseMeter): string {
    const r = m.rates[m.rates.length - 1];
    if (!r) return '-';
    const parts: string[] = [];
    if (r.slabs.length) {
      parts.push(r.slabs.map(s => `${s.fromQty}–${s.toQty ?? '∞'} @ ${s.slabRate}`).join(', '));
    } else {
      parts.push(`@ ${r.rate} per ${m.unitName ?? 'unit'}`);
    }
    if (num(r.freeQty) > 0) parts.push(`${r.freeQty} free`);
    if (num(r.minCharge) > 0) parts.push(`min ₹${r.minCharge}`);
    return parts.join(' · ');
  }

  lcStatusAction(c: { id: number; contractNo: string }, action: LeaseStatusAction): void {
    let extra: { date?: string; reason?: string } | undefined;
    if (action === 'suspend') {
      const reason = window.prompt(`Reason for suspending ${c.contractNo}:`);
      if (!reason?.trim()) return;
      extra = { reason: reason.trim(), date: toIso(new Date())! };
    } else if (action === 'resume') {
      if (!window.confirm(`Resume ${c.contractNo} from today?`)) return;
      extra = { date: toIso(new Date())! };
    } else if (action === 'cancel') {
      const reason = window.prompt(`Cancel draft ${c.contractNo}? Reason:`);
      if (reason === null) return;
      extra = { reason: reason.trim() };
    } else if (!window.confirm(`Activate ${c.contractNo}?`)) {
      return;
    }
    this.lcApi.setContractStatus(c.id, action, extra).subscribe({
      next: res => {
        this.lcToast.success(res.message || `${c.contractNo} updated.`);
        this.lcExpanded.update(m => { const n = { ...m }; delete n[c.id]; return n; });
        this.lcLoadContracts();
        if (this.lcEditing()?.id === c.id) this.lcEdit(c.id);
      },
      error: err => this.lcFail(err)
    });
  }

  lcStatusClass(status: string): string {
    return ({ active: 'badge-success', on_lease: 'badge-success', draft: 'badge-info', planned: 'badge-info',
      suspended: 'badge-warning', under_repair: 'badge-warning', expired: 'badge-warning' } as Record<string, string>)[status] ?? '';
  }

  lcDate(v: string | null | undefined): string {
    const d = fromIso(v);
    return d ? d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-') : '-';
  }
}