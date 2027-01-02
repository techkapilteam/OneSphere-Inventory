import { CommonModule } from '@angular/common';
import { Component, OnInit,ViewChild, computed, inject, signal } from '@angular/core';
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
  LeaseMeter, LeaseRate, LeaseSlab, LeaseStatusAction, LeaseAmendment,LeaseAmendmentRequest,LEASE_DEPOSIT_TYPE_LABELS,LeaseDepositEntry,LeaseDepositType
} from '../shared/lease.models';
import { LeaseContractAttachmentsComponent } from './lease-contract-attachments.component';
import { InventoryExportDocument, InventoryExportService } from '../../Inventory_Shared/inventory-export.service';
import { LeaseExportMode, exportLeaseList, leaseFileDate, leaseMoney } from '../shared/lease-list-export';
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
  escalationEveryYears: number | null;
  remarks: string;
}

const BLANK_HEADER = (): LcHeader => ({
  startDate: null, endDate: null, billingCycle: 'monthly', billingMode: 'arrears',
  securityDeposit: 0, escalationPct: 0, escalationEveryYears: 1, remarks: ''
});

const blankRate = (): LeaseRate => ({ effectiveFrom: null, rate: null, freeQty: 0, minCharge: 0, slabs: [] });
const blankMeter = (): LeaseMeter => ({ chargeProductId: null, openingReading: 0, rates: [blankRate()] });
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
/** Phase 6: Terminate / Extend / Close dialog. */
interface LcEndDialog {
  action: 'terminate' | 'extend' | 'close';
  contract: LeaseContractListItem;
  date: Date | null;       // terminate: termination date; extend: new end date
  reason: string;
  charge: number | null;   // terminate only
  saving: boolean;
}
/** Phase 6b: Renew dialog. */
interface LcRenewDialog {
  contract: LeaseContract;
  endDate: Date | null;
  escalationPct: number | null;
  escalationEveryYears: number | null;
  securityDeposit: number | null;
  remarks: string;
  rents: { leaseAssetId: number; label: string; current: number; rent: number | null }[];
  saving: boolean;
}

/** Phase 6c: Amend dialog. */
interface LcAmendSlab { fromQty: number | null; toQty: number | null; slabRate: number | null; }
interface LcAmendDialog {
  contract: LeaseContract;
  date: Date | null;
  reason: string;
  rents: { leaseAssetId: number; label: string; current: number; rent: number | null }[];
  meters: {
    leaseMeterId: number; label: string; unit: string;
    current: { rate: number; freeQty: number; minCharge: number; slabs: LcAmendSlab[] };
    rate: number | null; freeQty: number | null; minCharge: number | null; slabs: LcAmendSlab[];
  }[];
  saving: boolean;
}
/** Phase 6d: Deposit dialog. */
interface LcDepositDialog {
  contract: LeaseContractListItem;
  entryType: LeaseDepositType;
  date: Date | null;
  amount: number | null;
  voucherNo: string;
  remarks: string;
  saving: boolean;
}

@Component({
  selector: 'app-inventory-lease-contract',
  standalone: true,
  imports: [CommonModule, FormsModule, NgSelectModule, DatePickerModule, InventoryScreenShell, InventoryQuickAddModalComponent,LeaseContractAttachmentsComponent],
  templateUrl: './lease-contract.html',
  styleUrl: './lease-contract.scss'
})
export class InventoryLeaseContractComponent extends InventoryScreenShell implements OnInit {
  override readonly config = leaseContractConfig;

  private readonly lcApi = inject(LeaseService);
  private readonly lcExport = inject(InventoryExportService);
  private readonly lcToast = createInventoryToast();

  readonly lcCycleOptions = LEASE_CYCLE_OPTIONS;
  readonly lcModeOptions = LEASE_MODE_OPTIONS;
  readonly lcStatusLabels = LEASE_STATUS_LABELS;

  // ── lookups ───────────────────────────────────────────────────────────────
  readonly lcLeasable = signal<LeasableAsset[]>([]);
  readonly lcChargeItems = signal<LeaseChargeItem[]>([]);
  /** 359: meters = metered services; rent items = the other services. */
  readonly lcMeteredServices = computed(() => this.lcChargeItems().filter(c => c.isMetered));
  readonly lcRentItems = computed(() => this.lcChargeItems().filter(c => !c.isMetered));

  // ── form ──────────────────────────────────────────────────────────────────
  readonly lcEditing = signal<LeaseContract | null>(null);
  readonly lcHeader = signal<LcHeader>(BLANK_HEADER());
  readonly lcAssets = signal<LeaseAsset[]>([]);
  /** Asset row whose meters panel is open. */
  readonly lcOpenMeters = signal<number | null>(null);
  /** "asset-meter" whose slab editor is open. */
  readonly lcOpenSlabs = signal<string | null>(null);
  readonly lcSaving = signal(false);
  readonly lcEndDialog = signal<LcEndDialog | null>(null);
  /** Draft (or new): everything editable. Active / suspended: header locked, only new assets. */
  readonly lcRenewDialog = signal<LcRenewDialog | null>(null);
  readonly lcAmendDialog = signal<LcAmendDialog | null>(null);
  readonly lcDepositDialog = signal<LcDepositDialog | null>(null);
  readonly lcDepositLabels = LEASE_DEPOSIT_TYPE_LABELS;
  readonly lcDepositTypeOptions: { value: LeaseDepositType; label: string }[] =
    (['received', 'refunded', 'adjusted'] as LeaseDepositType[]).map(value => ({ value, label: LEASE_DEPOSIT_TYPE_LABELS[value] }));
  readonly lcToday = new Date();
  readonly lcFullEdit = computed(() => !this.lcEditing() || this.lcEditing()!.status === 'draft');
  readonly lcReadOnly = computed(() => !!this.lcEditing() && !['draft', 'active', 'suspended'].includes(this.lcEditing()!.status));

    /** Serial options per asset row, rebuilt only when the rows or the leasable list change
   *  (ng-select loses a pick when its list is a new array on every refresh). */
  readonly lcSerialOptionsByRow = computed(() => this.lcAssets().map((_, i) => this.lcSerialOptions(i)));

  /** Metered-service options per asset row and meter (a service is one meter per machine). */
  readonly lcMeterOptionsByRow = computed(() =>
    this.lcAssets().map((a, i) => a.meters.map((_, j) => this.lcMeterOptions(i, j))));
  /** Rent item options per asset row (non-metered services). */
  readonly lcRentOptionsByRow = computed(() => this.lcAssets().map(a => this.lcRentOptions(a)));

    /** 367: the contract file box in the form (not the read-only ones in the list). */
  @ViewChild('lcFilesRef') private lcFiles?: LeaseContractAttachmentsComponent;

  // ── saved contracts ───────────────────────────────────────────────────────
  readonly lcContracts = signal<LeaseContractListItem[]>([]);
  readonly lcStatusFilter = signal('');
  readonly lcSearch = signal('');
    /** The contract row clicked in the list: Print / PDF / Excel then give that contract (Sales / Procurement style). */
  readonly lcSelectedId = signal<number | null>(null);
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

  /** Metered services not yet used on this asset; a saved meter whose service is no longer offered stays shown. */
  lcMeterOptions(index: number, meterIndex: number): LeaseChargeItem[] {
    const meters = this.lcAssets()[index]?.meters ?? [];
    const used = new Set(meters.filter((_, j) => j !== meterIndex).map(m => m.chargeProductId));
    const list = this.lcMeteredServices().filter(c => !used.has(c.productId));
    const cur = meters[meterIndex];
    if (cur?.chargeProductId && !list.some(c => c.productId === cur.chargeProductId)) {
      list.unshift({ productId: cur.chargeProductId, productName: cur.meterName || cur.chargeProductName || 'Meter',
                     productCode: null, hsnSacCode: null, gstRate: null, isMetered: true, unitName: cur.unitName ?? null });
    }
    return list;
  }

  /** Rent item picker: non-metered services, plus a saved choice no longer offered. */
  lcRentOptions(asset: LeaseAsset): LeaseChargeItem[] {
    const list = this.lcRentItems();
    if (asset.rentProductId && !list.some(c => c.productId === asset.rentProductId)) {
      return [{ productId: asset.rentProductId, productName: asset.rentProductName || 'Rent item', productCode: null,
                hsnSacCode: null, gstRate: null, isMetered: false, unitName: null }, ...list];
    }
    return list;
  }

  /** Another meter can be added: a metered service is still free for this machine. */
  lcCanAddMeter(index: number): boolean {
    return this.lcMeterOptions(index, -1).length > 0;
  }

  /** Picking the metered service also sets the meter's name and unit (shown at once). */
  lcPickMeterService(index: number, m: number, productId: number | null): void {
    const svc = this.lcMeteredServices().find(c => c.productId === productId);
    this.lcPatchMeter(index, m, {
      chargeProductId: productId,
      chargeProductName: svc?.productName ?? null,
      meterName: svc?.productName ?? null,
      unitName: svc?.unitName ?? null
    });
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
    return asset.meters.map(m => this.lcChargeItems().find(c => c.productId === m.chargeProductId)?.productName ?? m.meterName ?? 'Meter').join(', ');
  }

  // ── form actions ──────────────────────────────────────────────────────────
  lcClear(): void {
    this.lcEditing.set(null);
    this.lcHeader.set(BLANK_HEADER());
    this.lcAssets.set([]);
    this.lcOpenMeters.set(null);
    this.lcFiles?.reset();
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
          securityDeposit: c.securityDeposit, escalationPct: c.escalationPct, escalationEveryYears: c.escalationEveryYears ?? 1, remarks: c.remarks ?? ''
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
      const every = num(h.escalationEveryYears);
      if (!Number.isInteger(every) || every < 1 || every > 10) return 'Escalation applies every 1 to 10 years.';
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
        if (!m.chargeProductId) return `${row}, meter ${j + 1}: pick the metered service (e.g. B/W Copy Charges).`;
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
      escalationEveryYears: Math.trunc(num(h.escalationEveryYears)) || 1,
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
    const files = this.lcFiles;
    if (files?.isBusy()) { this.lcToast.error('The contract file is still uploading. Please wait.'); return; }
    const edit = this.lcEditing();
    // 367: a contract is activated only with its signed contract file
    if (activate && (!edit || edit.status === 'draft') && files && !files.hasAny()) {
      files.markMissing(true);
      this.lcToast.error('Attach the signed contract file before activating.');
      return;
    }
    this.lcSaving.set(true);
    this.lcApi.saveContract(this.lcRequest(), edit?.id).subscribe({
      next: res => {
        const saved = res.data!;
        const finish = () => {
          if (activate && saved.status === 'draft') {
            this.lcApi.setContractStatus(saved.id, 'activate').subscribe({
              next: r2 => this.lcAfterSave(r2.data ?? saved, `Contract ${saved.contractNo} saved and activated.`),
              error: err => { this.lcAfterSave(saved, `Contract ${saved.contractNo} saved as draft.`); this.lcFail(err); }
            });
          } else {
            this.lcAfterSave(saved, res.message || `Contract ${saved.contractNo} saved.`);
          }
        };
        if (files?.hasPending()) {
          files.uploadPending(saved.id).subscribe({
            next: () => finish(),
            error: (err:unknown) => {
              // contract saved, a file did not upload: keep the form open on the saved contract to retry
              this.lcSaving.set(false);
              this.lcFail(err);
              this.lcToast.error(`Contract ${saved.contractNo} saved, but the file did not upload. Click Update to try again.`);
              this.lcLoadContracts();
              this.lcEdit(saved.id);
            }
          });
        } else {
          finish();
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
    this.lcSelectedId.set(null);
    this.lcLoading.set(true);
    this.lcApi.getContracts({ status: this.lcStatusFilter() || undefined }).subscribe({
      next: res => { this.lcLoading.set(false); this.lcContracts.set(res.data ?? []); },
      error: err => { this.lcLoading.set(false); this.lcFail(err); }
    });
  }

    /** Print / PDF / Excel of the contracts shown (status filter + search applied). */
    /** Print / PDF / Excel: the selected contract, or else the contracts shown (status filter + search applied). */
  lcExportList(mode: LeaseExportMode): void {
    const selected = this.lcSelectedId();
    if (selected && this.lcFilteredContracts().some(c => c.id === selected)) {
      this.lcExportOne(selected, mode);
      return;
    }
    const list = this.lcFilteredContracts();
    const status = this.lcStatusFilter();
    const ok = exportLeaseList(this.lcExport, mode, {
      title: 'Lease Contracts',
      orientation: 'landscape',
      fields: [
        ['Status', status ? (this.lcStatusLabels[status as keyof typeof this.lcStatusLabels] ?? status) : 'All'],
        ['Search', this.lcSearch().trim() || '-']
      ],
      columns: ['#', 'Contract', 'Date', 'Customer', 'Leased Items', 'Period', 'Billing', 'Rent / cycle', 'Assets', 'Deposit held', 'Status'],
      rows: list.map((c, i) => [
        String(i + 1),
        c.contractNo + (c.renewedFromNo ? `\nRenewal of ${c.renewedFromNo}` : ''),
        this.lcDate(c.contractDate),
        c.customerName ?? '',
        c.leaseItems ?? '',
        `${this.lcDate(c.startDate)} to ${c.endDate ? this.lcDate(c.endDate) : 'open'}`,
        `${c.billingCycle} / ${c.billingMode}`,
        leaseMoney(c.rentTotal),
        `${c.onLeaseCount} / ${c.assetCount} on lease · ${c.meterCount} meters`,
        leaseMoney(c.depositBalance),
        this.lcStatusLabels[c.status] ?? c.status
      ]),
      summary: [
        ['Contracts', String(list.length)],
        ['Rent / cycle (total)', leaseMoney(list.reduce((s, c) => s + Number(c.rentTotal ?? 0), 0))]
      ],
      fileName: `Lease_Contracts_${leaseFileDate()}`
    });
    if (!ok) this.lcToast.error('No contracts to export.');
  }

  /** One contract as a document: details, assets with their meters and current rates. */
  private lcExportOne(id: number, mode: LeaseExportMode): void {
    const cached = this.lcExpanded()[id];
    if (cached && cached !== 'loading') { this.lcExportContractDoc(cached, mode); return; }
    this.lcApi.getContract(id).subscribe({
      next: res => res.data ? this.lcExportContractDoc(res.data, mode) : this.lcToast.error('Contract not found.'),
      error: err => this.lcFail(err)
    });
  }

  private lcExportContractDoc(d: LeaseContract, mode: LeaseExportMode): void {
    const today = toIso(new Date()) ?? '';
    const qty = (v: number | null | undefined) => Number(v ?? 0).toLocaleString('en-IN');
    const addr = d.customerAddress;
    const address = [addr?.address, addr?.city, addr?.district, addr?.state, addr?.pincode].filter(Boolean).join(', ');
    const every = Number(d.escalationEveryYears ?? 1) || 1;

    // the rate in force today (else the first one), as "0.50 / Copies · free 100 · min 500" or its slabs
    const rateText = (m: LeaseMeter): string => {
      const rates = [...(m.rates ?? [])].sort((a, b) => String(a.effectiveFrom ?? '').localeCompare(String(b.effectiveFrom ?? '')));
      const r = rates.filter(x => !x.effectiveFrom || x.effectiveFrom <= today).pop() ?? rates[0];
      if (!r) return 'no rate';
      const unit = m.unitName || 'unit';
      const main = r.slabs?.length
        ? r.slabs.map(s => `${qty(s.fromQty)}-${s.toQty === null || s.toQty === undefined ? 'above' : qty(s.toQty)} @ ${s.slabRate}`).join(', ')
        : `${r.rate} / ${unit}`;
      const extra = [Number(r.freeQty) ? `free ${qty(r.freeQty)}` : '', Number(r.minCharge) ? `min ${leaseMoney(r.minCharge)}` : '']
        .filter(Boolean).join(' · ');
      return main + (extra ? ` · ${extra}` : '');
    };
    const metersText = (a: LeaseAsset) => (a.meters ?? []).map(m =>
      `${m.meterName ?? 'Meter'}: opening ${qty(m.openingReading)} · ${rateText(m)}`).join('\n') || '-';

    const assets = d.assets ?? [];
    const fields: Array<[string, string]> = [
      ['Contract Date', this.lcDate(d.contractDate)],
      ['Status', this.lcStatusLabels[d.status] ?? d.status],
      ['Customer', d.customerName ?? ''],
      ['Customer GSTIN', d.customerGstin || '-'],
      ['Address', address || '-'],
      ['Branch', d.branchName || '-'],
      ['Period', `${this.lcDate(d.startDate)} to ${d.endDate ? this.lcDate(d.endDate) : 'open'}`],
      ['Billing', `${d.billingCycle} / ${d.billingMode}`],
      ['Escalation', Number(d.escalationPct) ? `${Number(d.escalationPct)}% every ${every === 1 ? 'year' : every + ' years'} (compound)` : 'None'],
      ['Security Deposit', `Agreed ${leaseMoney(d.securityDeposit)} · Held ${leaseMoney(d.deposit?.balance)}`],
      ...(d.renewedFromNo ? [['Renewal of', d.renewedFromNo] as [string, string]] : [])
    ];

    exportLeaseList(this.lcExport, mode, {
      title: `Lease Contract - ${d.contractNo}`,
      orientation: 'portrait',
      fields,
      columns: ['#', 'Asset', 'Serial / Asset No', 'Installation Site', 'Rent / cycle', 'Meters & Rates'],
      rows: assets.map((a, i) => [
        String(i + 1),
        `${a.productName ?? ''}${a.rentProductName ? '\n(' + a.rentProductName + ')' : ''}`,
        a.serialNo || a.assetRef || '-',
        a.siteSameAsCustomer ? "Customer's address" : [a.siteAddress, a.siteCity, a.siteState].filter(Boolean).join(', '),
        leaseMoney(a.rentAmount),
        metersText(a)
      ]),
      summary: [
        ['Assets', String(assets.length)],
        ['Rent / cycle (total)', leaseMoney(assets.reduce((s, a) => s + Number(a.rentAmount ?? 0), 0))]
      ],
      notes: d.remarks || '',
      notesLabel: 'Remarks',
      fileName: `Lease_Contract_${d.contractNo}`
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

    /** Click a row to select it for Print / PDF / Excel; click again to clear. Buttons in the row don't select it. */
  lcSelectRow(id: number, event: MouseEvent): void {
    if ((event.target as HTMLElement).closest('button, a, input, select, ng-select')) return;
    this.lcSelectedId.set(this.lcSelectedId() === id ? null : id);
  }

    /** Contract no of the selected row, for the toolbar badge. */
  lcSelectedNo(): string {
    return this.lcContracts().find(c => c.id === this.lcSelectedId())?.contractNo ?? '';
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

  lcStatusAction(c: LeaseContractListItem, action: LeaseStatusAction): void {
    if (action === 'terminate' || action === 'extend' || action === 'close') {
      this.lcOpenEndDialog(c, action);
      return;
    }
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

    // ── phase 6: terminate / extend / close ────────────────────────────────────
  lcOpenEndDialog(c: LeaseContractListItem, action: 'terminate' | 'extend' | 'close'): void {
    this.lcEndDialog.set({ action, contract: c, date: action === 'terminate' ? new Date() : null, reason: '', charge: null, saving: false });
  }

  lcPatchEndDialog(patch: Partial<LcEndDialog>): void {
    this.lcEndDialog.update(d => (d ? { ...d, ...patch } : d));
  }

  /** Earliest date the dialog may pick: termination after the last billed day; extension after the current end. */
  lcEndDialogMinDate(d: LcEndDialog): Date | null {
    const c = d.contract;
    if (d.action === 'terminate') {
      const base = fromIso(c.lastBilledTo) ?? fromIso(c.startDate);
      if (!base) return null;
      const next = new Date(base);
      if (c.lastBilledTo) next.setDate(next.getDate() + 1);
      return next;
    }
    if (d.action === 'extend') {
      const end = fromIso(c.endDate);
      if (!end) return null;
      const next = new Date(end); next.setDate(next.getDate() + 1);
      return next;
    }
    return null;
  }

  lcEndDialogMaxDate(d: LcEndDialog): Date | null {
    return d.action === 'terminate' ? fromIso(d.contract.endDate) : null;
  }

  lcConfirmEndDialog(): void {
    const d = this.lcEndDialog();
    if (!d || d.saving) return;
    const extra: { date?: string; reason?: string; charge?: number; endDate?: string } = {};
    if (d.action === 'terminate') {
      if (!d.date) { this.lcToast.error('Enter the termination date.'); return; }
      if (!d.reason.trim()) { this.lcToast.error('Enter the reason for the termination.'); return; }
      if (num(d.charge) < 0) { this.lcToast.error('The termination charge cannot be negative.'); return; }
      extra.date = toIso(d.date)!;
      extra.reason = d.reason.trim();
      extra.charge = num(d.charge);
    } else if (d.action === 'extend') {
      if (!d.date) { this.lcToast.error('Enter the new end date.'); return; }
      extra.endDate = toIso(d.date)!;
      if (d.reason.trim()) extra.reason = d.reason.trim();
    } else if (d.reason.trim()) {
      extra.reason = d.reason.trim();
    }
    this.lcPatchEndDialog({ saving: true });
    this.lcApi.setContractStatus(d.contract.id, d.action, extra).subscribe({
      next: res => {
        this.lcEndDialog.set(null);
        this.lcToast.success(res.message || `${d.contract.contractNo} updated.`);
        this.lcExpanded.update(m => { const n = { ...m }; delete n[d.contract.id]; return n; });
        this.lcLoadContracts();
        if (this.lcEditing()?.id === d.contract.id) this.lcClear();
      },
      error: err => { this.lcPatchEndDialog({ saving: false }); this.lcFail(err); }
    });
  }

  /** Next rent escalation (each contract anniversary), when the contract escalates. */
   /** Next rent escalation (every N contract anniversaries), when the contract escalates. */
  lcNextEscalation(c: LeaseContract): string | null {
    if (!num(c.escalationPct)) return null;
    const start = fromIso(c.startDate);
    if (!start) return null;
    const every = Math.max(1, Math.trunc(num(c.escalationEveryYears)) || 1);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const next = new Date(start);
    while (next <= today) next.setFullYear(next.getFullYear() + every);
    const end = fromIso(c.terminatedOn) ?? fromIso(c.endDate);
    return end && next > end ? null : this.lcDate(toIso(next));
  }

    // ── phase 6b: renew ───────────────────────────────────────────────────────
  /** Renew is offered for an active / expired contract with an end date, not yet renewed. */
  lcCanRenew(c: LeaseContractListItem): boolean {
    return ['active', 'expired'].includes(c.status) && !!c.endDate && !c.renewedToNo;
  }

  lcOpenRenew(c: LeaseContractListItem): void {
    this.lcApi.getContract(c.id).subscribe({
      next: res => {
        const d = res.data;
        if (!d) return;
        const onLease = d.assets.filter(a => a.status === 'on_lease');
        if (!onLease.length) { this.lcToast.error(`${d.contractNo} has nothing on lease to carry over; make a new contract instead.`); return; }
        // default: one more period of the same length, counted in months (a leap year doesn't shift it)
        const start = fromIso(d.startDate)!, end = fromIso(d.endDate)!;
        const next = new Date(end);
        next.setDate(next.getDate() + 1);
        let months = (next.getFullYear() - start.getFullYear()) * 12 + (next.getMonth() - start.getMonth());
        if (months <= 0) months = 12;
        const newEnd = new Date(next.getFullYear(), next.getMonth() + months, next.getDate() - 1);
        this.lcRenewDialog.set({
          contract: d, endDate: newEnd, escalationPct: d.escalationPct,escalationEveryYears: d.escalationEveryYears ?? 1, securityDeposit: d.securityDeposit, remarks: '',
          rents: onLease.map(a => ({
            leaseAssetId: a.id!, label: `${a.productName ?? ''} ${a.serialNo || a.assetRef || ''}`.trim(),
            current: num(a.rentAmount), rent: num(a.rentAmount)
          })),
          saving: false
        });
      },
      error: err => this.lcFail(err)
    });
  }

  lcPatchRenew(patch: Partial<LcRenewDialog>): void {
    this.lcRenewDialog.update(d => (d ? { ...d, ...patch } : d));
  }

  lcPatchRenewRent(i: number, rent: number | null): void {
    this.lcRenewDialog.update(d => (d ? { ...d, rents: d.rents.map((r, k) => (k === i ? { ...r, rent } : r)) } : d));
  }

  /** The renewal starts the day after the old end date. */
  lcRenewStart(d: LcRenewDialog): Date | null {
    const end = fromIso(d.contract.endDate);
    if (!end) return null;
    const s = new Date(end); s.setDate(s.getDate() + 1);
    return s;
  }

  lcConfirmRenew(): void {
    const d = this.lcRenewDialog();
    if (!d || d.saving) return;
    const start = this.lcRenewStart(d);
    if (d.endDate && start && d.endDate < start) { this.lcToast.error('The new end date cannot be before the renewal starts.'); return; }
    if (d.rents.some(r => num(r.rent) < 0)) { this.lcToast.error('Rent cannot be negative.'); return; }
    if (num(d.escalationPct) < 0 || num(d.escalationPct) > 100) { this.lcToast.error('Escalation is a percentage between 0 and 100.'); return; }
    const renEvery = num(d.escalationEveryYears);
    if (!Number.isInteger(renEvery) || renEvery < 1 || renEvery > 10) { this.lcToast.error('Escalation applies every 1 to 10 years.'); return; }
    this.lcPatchRenew({ saving: true });
    this.lcApi.renewContract(d.contract.id, {
      endDate: toIso(d.endDate),
      escalationPct: num(d.escalationPct),
      escalationEveryYears: renEvery,
      securityDeposit: num(d.securityDeposit),
      remarks: d.remarks.trim() || null,
      assets: d.rents.map(r => ({ leaseAssetId: r.leaseAssetId, rentAmount: num(r.rent) }))
    }).subscribe({
      next: res => {
        this.lcRenewDialog.set(null);
        this.lcToast.success(res.message || 'Contract renewed.');
        this.lcExpanded.update(m => { const n = { ...m }; delete n[d.contract.id]; return n; });
        this.lcLoadContracts();
        if (this.lcEditing()?.id === d.contract.id) this.lcClear();
      },
      error: err => { this.lcPatchRenew({ saving: false }); this.lcFail(err); }
    });
  }

    // ── phase 6c: amendments ──────────────────────────────────────────────────
  /** Rent of an asset in force on a date: the latest active rent change up to that date, else the contract rent. */
  lcRentOn(c: LeaseContract, a: LeaseAsset, on: string): number {
    const change = (c.amendments ?? [])
      .filter(x => x.status === 'active' && x.amendmentType === 'rent' && x.leaseAssetId === a.id && x.effectiveFrom <= on)
      .sort((x, y) => (x.effectiveFrom < y.effectiveFrom ? 1 : x.effectiveFrom > y.effectiveFrom ? -1 : y.id - x.id))[0];
    return change ? num(change.newRent) : num(a.rentAmount);
  }

  /** Rate plan of a meter in force on a date. */
  lcRateOn(m: LeaseMeter, on: string): LeaseRate | null {
    return [...m.rates].filter(r => !r.effectiveFrom || r.effectiveFrom <= on)
      .sort((x, y) => String(y.effectiveFrom ?? '').localeCompare(String(x.effectiveFrom ?? '')))[0] ?? m.rates[0] ?? null;
  }

  lcOpenAmend(c: LeaseContractListItem): void {
    this.lcApi.getContract(c.id).subscribe({
      next: res => {
        const d = res.data;
        if (!d) return;
        const from = d.nextAmendmentFrom ?? d.startDate;
        const assets = d.assets.filter(a => ['planned', 'on_lease', 'under_repair'].includes(a.status ?? 'planned'));
        this.lcAmendDialog.set({
          contract: d, date: fromIso(from), reason: '',
          rents: assets.map(a => {
            const cur = this.lcRentOn(d, a, from);
            return { leaseAssetId: a.id!, label: `${a.productName ?? ''} ${a.serialNo || a.assetRef || ''}`.trim(), current: cur, rent: cur };
          }),
          meters: assets.flatMap(a => a.meters.filter(m => (m.status ?? 'active') === 'active').map(m => {
            const r = this.lcRateOn(m, from);
            const slabs = (r?.slabs ?? []).map(s => ({ fromQty: s.fromQty, toQty: s.toQty, slabRate: s.slabRate }));
            const current = { rate: num(r?.rate), freeQty: num(r?.freeQty), minCharge: num(r?.minCharge), slabs };
            return {
              leaseMeterId: m.id!, label: `${a.productName ?? ''} ${a.serialNo || a.assetRef || ''} - ${m.meterName ?? 'Meter'}`.trim(),
              unit: m.unitName ?? 'unit', current,
              rate: current.rate, freeQty: current.freeQty, minCharge: current.minCharge, slabs: slabs.map(s => ({ ...s }))
            };
          })),
          saving: false
        });
      },
      error: err => this.lcFail(err)
    });
  }

  lcPatchAmend(patch: Partial<LcAmendDialog>): void {
    this.lcAmendDialog.update(d => (d ? { ...d, ...patch } : d));
  }

  lcPatchAmendRent(i: number, rent: number | null): void {
    this.lcAmendDialog.update(d => (d ? { ...d, rents: d.rents.map((r, k) => (k === i ? { ...r, rent } : r)) } : d));
  }

  lcPatchAmendMeter(i: number, patch: Partial<LcAmendDialog['meters'][number]>): void {
    this.lcAmendDialog.update(d => (d ? { ...d, meters: d.meters.map((m, k) => (k === i ? { ...m, ...patch } : m)) } : d));
  }

  lcAddAmendSlab(i: number): void {
    const m = this.lcAmendDialog()?.meters[i];
    if (!m) return;
    const last = m.slabs[m.slabs.length - 1];
    this.lcPatchAmendMeter(i, { slabs: [...m.slabs, { fromQty: last?.toQty ?? (m.slabs.length ? null : 0), toQty: null, slabRate: null }] });
  }

  lcPatchAmendSlab(i: number, k: number, patch: Partial<LcAmendSlab>): void {
    const m = this.lcAmendDialog()?.meters[i];
    if (!m) return;
    this.lcPatchAmendMeter(i, { slabs: m.slabs.map((s, j) => (j === k ? { ...s, ...patch } : s)) });
  }

  lcRemoveAmendSlab(i: number, k: number): void {
    const m = this.lcAmendDialog()?.meters[i];
    if (m) this.lcPatchAmendMeter(i, { slabs: m.slabs.filter((_, j) => j !== k) });
  }

  private lcSlabsKey(slabs: LcAmendSlab[]): string {
    return JSON.stringify(slabs.map(s => [num(s.fromQty), s.toQty === null || (s.toQty as any) === '' ? null : Number(s.toQty), num(s.slabRate)]));
  }

  /** Did this meter's terms change in the dialog? */
  lcAmendMeterChanged(m: LcAmendDialog['meters'][number]): boolean {
    return num(m.rate) !== m.current.rate || num(m.freeQty) !== m.current.freeQty || num(m.minCharge) !== m.current.minCharge
      || this.lcSlabsKey(m.slabs) !== this.lcSlabsKey(m.current.slabs);
  }

  lcConfirmAmend(): void {
    const d = this.lcAmendDialog();
    if (!d || d.saving) return;
    if (!d.date) { this.lcToast.error('Enter the date the change applies from.'); return; }
    if (!d.reason.trim()) { this.lcToast.error('Enter the reason for the change.'); return; }
    const changes: LeaseAmendmentRequest['changes'] = [];
    for (const r of d.rents) {
      if (num(r.rent) < 0) { this.lcToast.error(`${r.label}: rent cannot be negative.`); return; }
      if (num(r.rent) !== r.current) changes.push({ type: 'rent', leaseAssetId: r.leaseAssetId, rentAmount: num(r.rent) });
    }
    for (const m of d.meters) {
      if (!this.lcAmendMeterChanged(m)) continue;
      for (const [k, s] of m.slabs.entries()) {
        if (s.fromQty === null || s.slabRate === null) { this.lcToast.error(`${m.label}, slab ${k + 1}: enter "from" and the rate.`); return; }
        if ((s.toQty === null || (s.toQty as any) === '') && k < m.slabs.length - 1) { this.lcToast.error(`${m.label}: only the last slab can be open-ended.`); return; }
      }
      changes.push({
        type: 'rate', leaseMeterId: m.leaseMeterId, rate: num(m.rate), freeQty: num(m.freeQty), minCharge: num(m.minCharge),
        slabs: m.slabs.map(s => ({ fromQty: num(s.fromQty), toQty: s.toQty === null || (s.toQty as any) === '' ? null : Number(s.toQty), slabRate: num(s.slabRate) }))
      });
    }
    if (!changes.length) { this.lcToast.error('Nothing changed: enter a new rent or new meter terms.'); return; }
    this.lcPatchAmend({ saving: true });
    this.lcApi.saveAmendment(d.contract.id, { effectiveFrom: toIso(d.date)!, reason: d.reason.trim(), changes }).subscribe({
      next: res => {
        this.lcAmendDialog.set(null);
        this.lcToast.success(res.message || 'Change saved.');
        this.lcExpanded.update(m => { const n = { ...m }; delete n[d.contract.id]; return n; });
        this.lcLoadContracts();
      },
      error: err => { this.lcPatchAmend({ saving: false }); this.lcFail(err); }
    });
  }

  lcCancelAmendment(contractId: number, a: LeaseAmendment): void {
    if (!window.confirm(`Cancel the ${a.amendmentType} change from ${this.lcDate(a.effectiveFrom)}?`)) return;
    this.lcApi.cancelAmendment(a.id).subscribe({
      next: res => {
        this.lcToast.success(res.message || 'Change cancelled.');
        this.lcExpanded.update(m => { const n = { ...m }; delete n[contractId]; return n; });
        this.lcToggleExpand(contractId);
        this.lcLoadContracts();
      },
      error: err => this.lcFail(err)
    });
  }

  /** One history line: "Rent 1,600 → 1,800" or "Rate 0.50 / 1000 free → 0.45 / 1200 free". */
  lcAmendmentText(a: LeaseAmendment): string {
    if (a.amendmentType === 'rent') return `Rent ${num(a.oldRent).toFixed(2)} → ${num(a.newRent).toFixed(2)}`;
    const t = (x: LeaseAmendment['oldTerms']) => !x ? '-' : (x.slabs?.length
      ? x.slabs.map(s => `${s.from_qty}–${s.to_qty ?? '∞'} @ ${s.slab_rate}`).join(', ')
      : `@ ${x.rate}`) + (num(x.free_qty) ? `, ${x.free_qty} free` : '') + (num(x.min_charge) ? `, min ₹${x.min_charge}` : '');
    return `Rate ${t(a.oldTerms)} → ${t(a.newTerms)}`;
  }

    // ── phase 6d: security deposit ────────────────────────────────────────────
  lcCanDeposit(c: LeaseContractListItem): boolean {
    return !['draft', 'cancelled'].includes(c.status);
  }

  lcOpenDeposit(c: LeaseContractListItem): void {
    // a new deposit is usually received first; with money held, the next step is usually a refund
    this.lcDepositDialog.set({
      contract: c, entryType: num(c.depositBalance) > 0 ? 'refunded' : 'received', date: new Date(),
      amount: num(c.depositBalance) > 0 ? num(c.depositBalance) : (num(c.securityDeposit) || null),
      voucherNo: '', remarks: '', saving: false
    });
  }

  lcPatchDeposit(patch: Partial<LcDepositDialog>): void {
    this.lcDepositDialog.update(d => (d ? { ...d, ...patch } : d));
  }

  lcConfirmDeposit(): void {
    const d = this.lcDepositDialog();
    if (!d || d.saving) return;
    if (num(d.amount) <= 0) { this.lcToast.error('Enter an amount above zero.'); return; }
    if (d.entryType !== 'received' && num(d.amount) > num(d.contract.depositBalance)) {
      this.lcToast.error(`Only ${num(d.contract.depositBalance).toFixed(2)} of the deposit is held.`); return;
    }
    if (d.entryType !== 'adjusted' && !d.voucherNo.trim()) {
      this.lcToast.error(`Enter the ${d.entryType === 'received' ? 'Receipt' : 'Payment'} voucher no.`); return;
    }
    this.lcPatchDeposit({ saving: true });
    this.lcApi.saveDeposit(d.contract.id, {
      entryType: d.entryType, entryDate: toIso(d.date), amount: num(d.amount),
      voucherNo: d.entryType === 'adjusted' ? null : d.voucherNo.trim(), remarks: d.remarks.trim() || null
    }).subscribe({
      next: res => {
        this.lcDepositDialog.set(null);
        this.lcToast.success(res.message || 'Deposit saved.');
        this.lcExpanded.update(m => { const n = { ...m }; delete n[d.contract.id]; return n; });
        this.lcLoadContracts();
      },
      error: err => { this.lcPatchDeposit({ saving: false }); this.lcFail(err); }
    });
  }

  lcCancelDeposit(contractId: number, e: LeaseDepositEntry): void {
    const what = `${this.lcDepositLabels[e.entryType].toLowerCase()} ₹${num(e.amount).toFixed(2)} of ${this.lcDate(e.entryDate)}`;
    if (!window.confirm(`Cancel the deposit entry: ${what}?${e.entryType === 'adjusted' ? ' Its journal entry is reversed.' : ''}`)) return;
    this.lcApi.cancelDeposit(e.id).subscribe({
      next: res => {
        this.lcToast.success(res.message || 'Entry cancelled.');
        this.lcExpanded.update(m => { const n = { ...m }; delete n[contractId]; return n; });
        this.lcToggleExpand(contractId);
        this.lcLoadContracts();
      },
      error: err => this.lcFail(err)
    });
  }

  lcStatusClass(status: string): string {
    return ({ active: 'badge-success', on_lease: 'badge-success', draft: 'badge-info', planned: 'badge-info',
      suspended: 'badge-warning', under_repair: 'badge-warning', expired: 'badge-warning',
      terminated: 'badge-danger', closed: 'badge-secondary',renewed: 'badge-secondary' } as Record<string, string>)[status] ?? '';
  }

  lcDate(v: string | null | undefined): string {
    const d = fromIso(v);
    return d ? d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-') : '-';
  }

  toIsoDate(d: Date | null): string | null { return toIso(d); }
    fromIsoDate(v: string | null | undefined): Date | null { return fromIso(v); }
}