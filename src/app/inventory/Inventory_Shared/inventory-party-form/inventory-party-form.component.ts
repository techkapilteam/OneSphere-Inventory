import { CommonModule } from '@angular/common';
import { Component, Input, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NgSelectModule } from '@ng-select/ng-select';
import { InventoryBankDetailsComponent } from '../inventory-bank-details/inventory-bank-details.component';
import { InventoryConfigService, InternalBranchItem } from '../inventory-config.service';
import { InventoryGstinListComponent } from '../inventory-gstin-list/inventory-gstin-list.component';

// Items 24/25: the single Vendor/Customer field set, shared between the
// real Master screens (vendor-master.html/customer-master.html) and the
// quick-add modal's Vendor/Customer branches, which previously hand-
// maintained a reduced, drifted-apart copy (missing Payment Terms,
// structured Bank Details, Shipping Address, Contact Person Mapping).
// Thin-wrapper convention like app-inventory-bank-details: reads/writes
// the host screen's own formValues()/collectFormField() rather than a
// private FormGroup, so both a Master screen and a transaction screen's
// quick-add modal can embed it identically.
@Component({
  selector: 'app-inventory-party-form',
  standalone: true,
  imports: [CommonModule, FormsModule, NgSelectModule, InventoryGstinListComponent, InventoryBankDetailsComponent],
  templateUrl: './inventory-party-form.component.html'
})
export class InventoryPartyFormComponent implements OnInit {
  private readonly configService = inject(InventoryConfigService);

  @Input({ required: true }) host!: any;
  @Input({ required: true }) partyKind!: 'vendor' | 'customer' | 'channelPartner';
  @Input() partyLabel = 'Vendor';
  // '' on Master (unprefixed keys, matches today's saved data exactly);
  // 'quickVendor'/'quickCustomer' inside the quick-add modal, so this
  // shares the host transaction screen's own formValues() bag without
  // colliding with its top-level fields (e.g. Sales Order's own
  // 'customer' field vs this component's pfx('name')).
  @Input() keyPrefix = '';
  // Master binds Name/Code through formValues() (no separate free-text
  // Name field -- picking a Global Contact IS how Name gets set); quick-add
  // binds through the shared quickAddName()/quickAddCode() signals used by
  // every other quick-add master type, plus its own free-text Name input
  // for genuinely new parties not yet in Global Contact.
  @Input() nameCodeMode: 'formValues' | 'quickAddSignals' = 'formValues';

  private readonly categoryOptionsByKind: Record<'vendor' | 'customer' | 'channelPartner', string[]> = {
    vendor: ['Supplier', 'Service Provider', 'Contractor', 'Manufacturer', 'Broker', 'Channel Partner', 'Food Supplier', 'Beverage Supplier'],
    customer: ['Dealer', 'Corporate Client', 'Tenant', 'Property Buyer', 'Project Client', 'Restaurant Guest', 'Banquet Client', 'Hotel Guest'],
    channelPartner: ['Referral Partner', 'Broker', 'Dealer', 'Affiliate', 'Channel Partner', 'Distributor']
  };

  get categoryOptions(): string[] {
    return this.categoryOptionsByKind[this.partyKind];
  }

  // Quick-add Vendor (the (+) beside Party / Vendor on transaction screens):
  // PAN, address State and at least one GSTIN / State row are mandatory -- enforced in
  // host.saveQuickVendor(); this only drives the asterisks.
  get taxIdsRequired(): boolean {
    return this.nameCodeMode === 'quickAddSignals' && this.partyKind === 'vendor';
  }

  // Quick-add Vendor and Customer: address State is mandatory -- enforced in
  // host.saveQuickVendor()/saveQuickCustomer(); this only drives the asterisk.
  get stateRequired(): boolean {
    return this.nameCodeMode === 'quickAddSignals' && (this.partyKind === 'vendor' || this.partyKind === 'customer');
  }

  get showPriceList(): boolean {
    return this.partyKind === 'customer';
  }

  // 324 (user 2026-12-01): Customer Master only - "Internal" checkbox; when
  // ticked a mandatory "Region" text box shows (Dues List "Region Wise").
  get showInternalRegion(): boolean {
    return this.partyKind === 'customer' && !this.keyPrefix && this.nameCodeMode === 'formValues';
  }

  get isInternal(): boolean {
    return !!this.host.formValues()['isInternal'];
  }

  setInternal(checked: boolean): void {
    this.host.collectFormField('isInternal', checked);
    // Unticking clears Cluster, Region and Branch, so a non-internal customer keeps none.
    // Previous: if (!checked) this.host.collectFormField('region', '');
    if (!checked) {
      this.host.collectFormField('internalCluster', '');
      this.host.collectFormField('region', '');
      this.host.collectFormField('internalBranch', '');
      this.host.collectFormField('internalBranchId', null);
    }
  }

  // Previous (324/325): Region / Branch were free-text boxes with suggestions
  // taken from other customers (regionSuggestions / branchSuggestions).
  // 351 (user 2026-12-19): Cluster -> Region -> Branch dropdowns from the
  // Internal Branch master, with '+' to add a missing branch to that master.
  readonly internalBranches = signal<InternalBranchItem[]>([]);

  ngOnInit(): void {
    if (this.showInternalRegion) this.loadInternalBranches();
  }

  private loadInternalBranches(): void {
    this.configService.getInternalBranches().subscribe({
      next: res => this.internalBranches.set(res.data ?? []),
      error: () => this.internalBranches.set([])
    });
  }

  private static same(a: unknown, b: unknown): boolean {
    return String(a ?? '').trim().toUpperCase() === String(b ?? '').trim().toUpperCase();
  }

  private static distinct(values: string[]): string[] {
    const seen = new Map<string, string>();
    values.forEach(v => {
      const value = String(v ?? '').trim();
      if (value && !seen.has(value.toUpperCase())) seen.set(value.toUpperCase(), value);
    });
    return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
  }

  // Previous: plain getters (selectedBranchId / selectedCluster / selectedRegion /
  // clusterOptions / regionOptions / branchOptions) that built NEW arrays on every
  // change-detection pass. ng-select re-rendered its options on the mouse-down, so a
  // click didn't select (only Enter did) - user 2026-12-19. Now computed signals:
  // same array reference until the list or the form values really change.
  private readonly formValuesSignal = computed(() => (this.host?.formValues?.() ?? {}) as Record<string, any>);

  readonly selectedBranchIdSignal = computed<number | null>(() => {
    const id = Number(this.formValuesSignal()['internalBranchId']);
    return id > 0 ? id : null;
  });

  private readonly selectedBranchRow = computed<InternalBranchItem | undefined>(() => {
    const id = this.selectedBranchIdSignal();
    return id ? this.internalBranches().find(b => b.id === id) : undefined;
  });

  // Cluster / Region shown in the dropdowns: what was picked, else taken from the saved branch.
  readonly selectedClusterSignal = computed<string | null>(() =>
    this.formValuesSignal()['internalCluster'] || this.selectedBranchRow()?.cluster_name || null);

  readonly selectedRegionSignal = computed<string | null>(() =>
    this.formValuesSignal()['region'] || this.selectedBranchRow()?.region_name || null);

  readonly clusterOptions = computed(() =>
    InventoryPartyFormComponent.distinct(this.internalBranches().map(b => b.cluster_name)));

  // Each dropdown works on its own (user 2026-12-19: "only Region and Branch, no Cluster").
  // A picked Cluster narrows Region and Branch; a picked Region narrows Branch.
  readonly regionOptions = computed(() => {
    const cluster = this.selectedClusterSignal();
    return InventoryPartyFormComponent.distinct(this.internalBranches()
      .filter(b => !cluster || InventoryPartyFormComponent.same(b.cluster_name, cluster))
      .map(b => b.region_name));
  });

  readonly branchOptions = computed<Array<InternalBranchItem & { label: string }>>(() => {
    const cluster = this.selectedClusterSignal();
    const region = this.selectedRegionSignal();
    return this.internalBranches()
      .filter(b => (!cluster || InventoryPartyFormComponent.same(b.cluster_name, cluster))
        && (!region || InventoryPartyFormComponent.same(b.region_name, region)))
      .map(b => ({ ...b, label: InventoryPartyFormComponent.branchLabel(b) }));
  });

  // Kept for openAddBranch() and the template's plain reads.
  get selectedBranchId(): number | null { return this.selectedBranchIdSignal(); }
  get selectedCluster(): string | null { return this.selectedClusterSignal(); }
  get selectedRegion(): string | null { return this.selectedRegionSignal(); }

  // "010101 - GANDHIROAD"; whatever is filled when code or name is empty.
  private static branchLabel(b: InternalBranchItem): string {
    const code = String(b.branch_code ?? '').trim();
    const name = String(b.branch_name ?? '').trim();
    if (code && name) return `${code} - ${name}`;
    return code || name || [b.region_name, b.cluster_name].map(v => String(v ?? '').trim()).filter(Boolean).join(' / ') || `#${b.id}`;
  }

  // Previous: changing Cluster always cleared Region + Branch, and changing Region always
  // cleared Branch. Now a pick is kept unless it no longer fits (user 2026-12-19: each
  // dropdown separate; Cluster can be left empty).
  onClusterChange(cluster: string | null): void {
    const same = InventoryPartyFormComponent.same;
    this.host.collectFormField('internalCluster', cluster || '');
    if (!cluster) return;
    const region = this.selectedRegion;
    if (region && !this.internalBranches().some(b => same(b.cluster_name, cluster) && same(b.region_name, region))) {
      this.host.collectFormField('region', '');
    }
    const branch = this.selectedBranchRow();
    if (branch && !same(branch.cluster_name, cluster)) this.clearBranch();
  }

  onRegionChange(region: string | null): void {
    this.host.collectFormField('region', region || '');
    if (!region) return;
    const branch = this.selectedBranchRow();
    if (branch && !InventoryPartyFormComponent.same(branch.region_name, region)) this.clearBranch();
  }

  onBranchChange(branchId: number | null): void {
    const row = this.internalBranches().find(b => b.id === Number(branchId));
    if (!row) { this.clearBranch(); return; }
    this.host.collectFormField('internalBranchId', row.id);
    this.host.collectFormField('internalBranch', row.branch_name || '');
    this.host.collectFormField('region', row.region_name || '');
    this.host.collectFormField('internalCluster', row.cluster_name || '');
  }

  private clearBranch(): void {
    this.host.collectFormField('internalBranchId', null);
    this.host.collectFormField('internalBranch', '');
  }

  // ── '+' popup: add a branch (new Cluster / Region allowed) ──────────────
  readonly addBranchOpen = signal(false);
  readonly addCluster = signal('');
  readonly addRegion = signal('');
  readonly addCode = signal('');
  readonly addName = signal('');
  readonly addError = signal('');
  readonly addSaving = signal(false);
  private addCodeTouched = false;

  get addRegionOptions(): string[] {
    const cluster = this.addCluster().trim();
    return InventoryPartyFormComponent.distinct(this.internalBranches()
      .filter(b => !cluster || InventoryPartyFormComponent.same(b.cluster_name, cluster))
      .map(b => b.region_name));
  }

  openAddBranch(): void {
    this.addCluster.set(this.selectedCluster || '');
    this.addRegion.set(this.selectedRegion || '');
    this.addName.set('');
    this.addError.set('');
    this.addCodeTouched = false;
    this.addCode.set(this.suggestBranchCode());
    this.addBranchOpen.set(true);
  }

  closeAddBranch(): void {
    if (this.addSaving()) return;
    this.addBranchOpen.set(false);
  }

  setAddCluster(value: string): void {
    this.addCluster.set(value ?? '');
    if (!this.addCodeTouched) this.addCode.set(this.suggestBranchCode());
  }

  setAddRegion(value: string): void {
    this.addRegion.set(value ?? '');
    if (!this.addCodeTouched) this.addCode.set(this.suggestBranchCode());
  }

  setAddCode(value: string): void {
    this.addCodeTouched = true;
    this.addCode.set(value ?? '');
  }

  // Codes follow CC RR BB (cluster, region, branch), e.g. 010206:
  //  existing region  -> last branch code in it + 1      (010206 -> 010207)
  //  new region       -> cluster prefix + next region + 01 (0103 + 01)
  //  new cluster      -> next cluster + 0101             (030101)
  // Returns '' when the saved codes don't follow that pattern; the user types it then.
  private suggestBranchCode(): string {
    const rows = this.internalBranches().filter(b => /^\d{6}$/.test(String(b.branch_code ?? '').trim()));
    if (!rows.length) return '';
    const cluster = this.addCluster().trim();
    const region = this.addRegion().trim();
    const pad = (n: number) => String(n).padStart(2, '0');
    const code = (b: InternalBranchItem) => String(b.branch_code).trim();
    const max = (values: number[]) => values.length ? Math.max(...values) : 0;
    const same = InventoryPartyFormComponent.same;

    const inCluster = cluster ? rows.filter(b => same(b.cluster_name, cluster)) : [];
    if (!inCluster.length) {
      const next = max(rows.map(b => Number(code(b).slice(0, 2)))) + 1;
      return next > 99 ? '' : `${pad(next)}0101`;
    }
    const clusterPrefix = code(inCluster[0]).slice(0, 2);
    const inRegion = region ? inCluster.filter(b => same(b.region_name, region)) : [];
    if (!inRegion.length) {
      const next = max(inCluster.map(b => Number(code(b).slice(2, 4)))) + 1;
      return next > 99 ? '' : `${clusterPrefix}${pad(next)}01`;
    }
    const regionPrefix = code(inRegion[0]).slice(0, 4);
    const next = max(inRegion.map(b => Number(code(b).slice(4, 6)))) + 1;
    return next > 99 ? '' : `${regionPrefix}${pad(next)}`;
  }

  saveAddBranch(): void {
    const payload = {
      cluster_name: this.addCluster().trim(),
      region_name: this.addRegion().trim(),
      branch_code: this.addCode().trim(),
      branch_name: this.addName().trim()
    };
    // Previous: each of the four was required. User 2026-12-19: all optional -
    // only a completely empty row is refused.
    if (!payload.cluster_name && !payload.region_name && !payload.branch_code && !payload.branch_name) {
      this.addError.set('Enter at least one of Cluster, Region, Branch Code or Branch Name.');
      return;
    }

    this.addError.set('');
    this.addSaving.set(true);
    this.configService.createInternalBranch(payload).subscribe({
      next: res => {
        this.addSaving.set(false);
        const row = res.data;
        if (!row || !(row.id > 0)) { this.addError.set(res.message || 'Could not add the branch.'); return; }
        this.internalBranches.update(list => [...list, row]);
        this.onBranchChange(row.id);
        this.addBranchOpen.set(false);
      },
      error: err => {
        this.addSaving.set(false);
        const e = err?.error;
        this.addError.set(e?.message || e?.detail || e?.title || 'Could not add the branch.');
      }
    });
  }

  pfx(field: string): string {
    return this.keyPrefix ? this.keyPrefix + field[0].toUpperCase() + field.slice(1) : field;
  }

  // Master kept its historical, party-kind-specific key ('vendorCategory'
  // vs 'customerCategory', a pre-existing quirk from before this
  // component existed) so existing saved data needs no migration;
  // quick-add never had a Category field before this rebuild, so it gets
  // a clean prefixed key instead.
  categoryKey(): string {
    if (this.keyPrefix) return this.pfx('category');
    if (this.partyKind === 'vendor') return 'vendorCategory';
    if (this.partyKind === 'channelPartner') return 'partnerCategory';
    return 'customerCategory';
  }

  selectedContact(): any {
    if (this.nameCodeMode === 'quickAddSignals') {
      if (this.partyKind === 'vendor') return this.host.quickVendorLinkedContact();
      if (this.partyKind === 'channelPartner') return this.host.quickChannelPartnerLinkedContact();
      return this.host.quickCustomerLinkedContact();
    }
    return this.host.selectedPartyContact();
  }

  onContactChange(contact: any): void {
    if (this.nameCodeMode === 'quickAddSignals') {
      if (this.partyKind === 'vendor') this.host.selectQuickVendorContact(contact);
      else if (this.partyKind === 'channelPartner') this.host.selectQuickChannelPartnerContact(contact);
      else this.host.selectQuickCustomerContact(contact);
    } else {
      this.host.selectPartyContact(contact);
    }
  }
}
