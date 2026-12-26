import { CommonModule, formatDate } from '@angular/common';
import { Component, computed, effect, inject, signal, ViewChild, ViewChildren, QueryList } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterModule } from '@angular/router';
import { NgSelectModule } from '@ng-select/ng-select';
import { DatePickerModule } from 'primeng/datepicker';
import { ToastModule } from 'primeng/toast';
import { MessageService } from 'primeng/api';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DestroyRef } from '@angular/core';
import { InventoryConfigService, VendorItem, CustomerItem } from '../../Inventory_Shared/inventory-config.service';
import { AvailableNote, CustomerAdvance, OutstandingInvoice, PaymentVoucher, PaymentVoucherAdvance, PaymentsService, TdsCode, VendorFyPurchaseSummary } from '../../Inventory_Shared/payments.service';
import { StickyFooterOffsetService } from '../../../core/services/Common/sticky-footer-offset.service';
import { customerReceiptConfig, vendorPaymentConfig } from '../../Inventory_Shared/inventory-screen.model';
import { InventoryScreenShell } from '../../Inventory_Shared/inventory-screen-shell/inventory-screen-shell';
import { InventoryTransactionsService } from '../../Inventory_Shared/inventory-transactions.service';
import { AttachmentTarget, InventoryAttachmentsComponent } from '../../Inventory_Shared/inventory-attachments/inventory-attachments.component';
import { InventoryExportDocument, InventoryExportService } from '../../Inventory_Shared/inventory-export.service';
import { PaymentModeOption, PaymentModeSelectorComponent, PaymentModeSelectorValue, defaultBankPaymentModeValue } from '../../../shared/payment-mode-selector/payment-mode-selector.component';

type VoucherMode = 'pay' | 'receipt';
// Item 19: mode-of-payment capture now lives in the shared
// <app-payment-mode-selector> (same Cash/Bank -> Cheque/Online/Debit
// Card/Credit Card UX as Accounts' General Receipt) -- this row just pairs
// its output with the amount split across this mode, same as before.
// partyId: which customer this mode pays for when Customer Receipt has more
// than one customer selected (one voucher is posted per customer).
type ModeRow = { details: PaymentModeSelectorValue; amount: number; partyId: number | null };

type PartySummary = { id: number; name: string; previousBalance: number; allocated: number; remainingDue: number; notes: number; reference: number; modeTotal: number; cashTotal: number; diff: number };

// Item 21: fallback only, used if the live taxation.tds_codes fetch (see
// tdsCodes signal) comes back empty — mirrors migration 149's seed values
// exactly so the fallback path still computes a correct amount, not just a
// section label. The real rates should always come from the server; this
// only covers the gap before that seed has ever run.
const TDS_SECTIONS_FALLBACK: { value: string; label: string; rate: number }[] = [
  { value: '194C',  label: '194C — Contractors/Sub-contractors (Individual/HUF)', rate: 1 },
  { value: '194H',  label: '194H — Commission/Brokerage', rate: 2 },
  { value: '194I',  label: '194I — Rent (Land/Building/Furniture)', rate: 10 },
  { value: '194J',  label: '194J — Professional/Technical Fees', rate: 10 },
  { value: '194JA', label: '194JA — Professional Fees (Individual/HUF)', rate: 2 },
  { value: '194R',  label: '194R — Benefits/Perquisites', rate: 10 },
];

const CASH_PAYMENT_LIMIT = 9999;
const CASH_RECEIPT_LIMIT = 199000;

const NO_BANK_OPTIONS: PaymentModeOption[] = [];

// Mode key the payment-mode selector gives an Advance Adjustment row.
const ADVANCE_MODE_KEY = 'advance';
// Whole-rupee round off allowed when an advance is checked against the invoices.
const ADVANCE_OVER_INVOICE_TOLERANCE = 0.5;

// An advance = advance ledger + receipt number (the same receipt number can sit
// on two ledgers), so the dropdown id joins both. The id is only ever matched
// back to the advance it came from (findAdvance), never taken apart.
// Previous: `${a.account_id}|${a.source_no}` plus splitAdvanceKey() parsing it back.
function advanceKey(a: CustomerAdvance): string {
  return JSON.stringify([a.account_id ?? null, a.source_no]);
}

@Component({
  selector: 'app-payment-receipt-voucher',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule, NgSelectModule, DatePickerModule, ToastModule, InventoryScreenShell, PaymentModeSelectorComponent, InventoryAttachmentsComponent],
  providers: [MessageService],
  templateUrl: './payment-receipt-voucher.html',
  styleUrl: './payment-receipt-voucher.scss'
})
export class PaymentReceiptVoucherComponent {
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  private readonly inventoryConfigService = inject(InventoryConfigService);
  private readonly paymentsService = inject(PaymentsService);
  private readonly footerOffset = inject(StickyFooterOffsetService);
  private readonly messageService = inject(MessageService);
  private readonly exportService = inject(InventoryExportService);

  @ViewChildren(PaymentModeSelectorComponent) modeSelectors!: QueryList<PaymentModeSelectorComponent>;

  private readonly txService = inject(InventoryTransactionsService);
  /** Number this voucher will get; labels the picked files (MV58/26-27/1). */
  readonly nextVoucherNumber = signal('');
  // Bumped after a save, when the next number has moved on.
  private readonly voucherNumberRefresh = signal(0);
  // Receipts are numbered separately for Cash and Bank; an advance or
  // settlement only voucher is not posted in Accounts and has its own number.
  private readonly voucherNumberMode = computed<'cash' | 'bank' | 'none'>(() => {
    if (this.settlementMode()) return 'none';
    const rows = this.modeRows();
    const entered = rows.filter(r => r.amount > 0);
    const used = entered.length ? entered : rows;
    const money = used.find(r => r.details.modeKey !== ADVANCE_MODE_KEY);
    if (money) return money.details.modeKey === 'cash' ? 'cash' : 'bank';
    return used.length ? 'none' : 'bank';
  });

  // Files of the voucher being entered (not the saved-voucher popup's box).
  @ViewChild('voucherFiles') private voucherFiles?: InventoryAttachmentsComponent;
  /** Saved voucher whose files popup is open. */
  readonly filesVoucher = signal<PaymentVoucher | null>(null);
  /** Saved vouchers that have files; null when that could not be loaded. */
  private readonly voucherIdsWithFiles = signal<Set<number> | null>(new Set());
  readonly attachmentDocType = computed(() => this.mode() === 'pay' ? 'vendor_payment' as const : 'customer_receipt' as const);

  readonly Math = Math;

  // Item 21: live section/rate master, fetched once (mode-independent — TDS
  // codes aren't per-vendor/customer). Falls back to the hardcoded list only
  // if the server ever returns nothing (e.g. before 149's seed has run).
  //
  // Option `value` is a composite "sectionCode|deducteeType" key, not just
  // the section code — 194C alone has two different live rates (1% for
  // Individual/HUF, 2% for Company/Firm/Others), so section code alone
  // can't uniquely resolve a rate. `tdsSectionCode()` below strips the
  // composite back down to the plain code for the save payload/backend,
  // which only ever stored a bare section string.
  readonly tdsCodes = signal<TdsCode[]>([]);
  readonly tdsSectionOptions = computed(() => {
    const live = this.tdsCodes();
    if (live.length) {
      return live.map(c => ({
        value: `${c.section_code}|${c.deductee_type || ''}`,
        label: `${c.section_code} — ${c.description || ''}${c.deductee_type ? ` (${c.deductee_type})` : ''}`.trim()
      }));
    }
    return TDS_SECTIONS_FALLBACK.map(s => ({ value: s.value, label: s.label }));
  });

  readonly mode = signal<VoucherMode>('pay');
  readonly parties = signal<(VendorItem | CustomerItem)[]>([]);
  readonly loadingParties = signal(false);
  // Vendor Payment selects one vendor; Customer Receipt can select several
  // customers, and Save posts one receipt voucher per customer.
  readonly selectedPartyIds = signal<number[]>([]);
  // Which selected party each loaded invoice / note belongs to.
  private readonly invoicePartyIds = signal<Record<number, number>>({});
  private readonly notePartyIds = signal<Record<number, number>>({});
  // Bumped on every full reset so responses for an earlier selection are ignored.
  private partyLoadSeq = 0;
  private invoiceLoadsPending = 0;

  // Item 22: TCS — vendor-level FY-cumulative-purchases threshold, Vendor
  // Payment only. Unlike TDS's per-invoice Service gate, this is fetched
  // once per selected vendor (not per invoice) since it depends on the
  // vendor's whole-year purchase history, not what's on this voucher.
  readonly vendorFySummary = signal<VendorFyPurchaseSummary | null>(null);
  readonly tcsPercentageInput = signal<string>('');

  readonly outstandingInvoices = signal<OutstandingInvoice[]>([]);
  // Accounts ledger closing balance per selected party (party id -> balance).
  readonly ledgerBalances = signal<Record<number, number>>({});
  readonly loadingInvoices = signal(false);
  readonly selectedInvoiceIds = signal<Set<number>>(new Set());
  readonly allocAmounts = signal<Record<number, number>>({});
  readonly quickAmount = signal<number>(0);

  readonly availableNotes = signal<AvailableNote[]>([]);
  readonly selectedNoteIds = signal<Set<number>>(new Set());
  readonly noteApplyAmounts = signal<Record<number, number>>({});

  readonly modeRows = signal<ModeRow[]>([]);

  // Customer Receipt > Advance Adjustment: receipts already in each selected
  // customer's ledger (party id -> list). Turned into dropdown options once
  // here, so every mode row gets the same array back (the selector keeps it
  // in a signal; a fresh array per change-detection pass would loop).
  readonly customerAdvances = signal<Record<number, CustomerAdvance[]>>({});
  readonly advanceOptionsByParty = computed<Record<number, PaymentModeOption[]>>(() => {
    const out: Record<number, PaymentModeOption[]> = {};
    for (const [partyId, list] of Object.entries(this.customerAdvances())) {
      // Previous: { id: a.source_no, label: `${a.source_no} · ${date} · Available ${amt}` }
      // ADVANCES ledger names rarely match the customer, so the ledger is part of the label.
      out[+partyId] = list.map(a => {
        // summary = what the row shows once picked; label adds the amount left.
        // One option per ADVANCES ledger, as in the Account Summary.
        // Previous: [a.ledger_name, a.source_no, this.fmtDate(a.source_date)].filter(Boolean).join(' · ')
        const summary = a.ledger_name || a.source_no;
        return { id: advanceKey(a), label: `${summary} · Available ${this.fmt(a.available)}`, summary, available: a.available };
      });
    }
    return out;
  });

  readonly accountBankOptions = signal<PaymentModeOption[]>([]);
  readonly accountDepositBankOptions = signal<PaymentModeOption[]>([]);
  readonly accountOnlinePaymentTypes = signal<PaymentModeOption[]>([]);
  // "Bank Name" means different things on the two sides, so it is fed
  // differently:
  //   Payment — the cheque is drawn on OUR account, so offer the banks
  //             configured in Accounts and let the primary one pre-select.
  //   Receipt — the customer pays from THEIR OWN bank, which is not one of our
  //             ledger accounts. Offering our configured banks here would stamp
  //             our account as the payer's, so the field is left as free text
  //             (bank name, branch and account number are all the customer's).
  //             Where the money lands is captured separately as the Deposited
  //             Bank, and that is what reaches our Bank Book.
  readonly bankOptionsForMode = computed<PaymentModeOption[]>(() =>
    this.mode() === 'pay' ? this.accountBankOptions() : NO_BANK_OPTIONS);

  // Cheque-book leaves / UPI handles per bank account, keyed by bank id and
  // fetched lazily the first time a row selects that bank (they are per-bank
  // master data, unlike the bank list itself which is per company/branch).
  readonly bankDetailsByBankId = signal<Record<string, { chequeNumbers: PaymentModeOption[]; upiNames: PaymentModeOption[] }>>({});
  private readonly bankDetailsRequested = new Set<string>();
  readonly narration = signal('');
  // Matches the Accounts payment voucher narration column (varchar(250)).
  readonly narrationMaxLength = 250;
  readonly tdsSection = signal<string>('');
  // Stored as a local-date 'YYYY-MM-DD' string (what the save API expects).
  // p-datepicker can't parse that string against dateFormat="dd-M-yy" and
  // rendered blank, so the template binds voucherDateValue() (a real Date)
  // and writes back through onVoucherDateChange(). toISOString() was also
  // avoided because it is UTC and gave yesterday's date before 05:30 IST.
  readonly voucherDate = signal<string>(this.toLocalIsoDate(new Date()));
  readonly voucherDateValue = computed<Date | null>(() => {
    const [y, m, d] = (this.voucherDate() || '').split('-').map(Number);
    return y && m && d ? new Date(y, m - 1, d) : null;
  });
  // Bug fix (2026-09-20): this screen renders its own Voucher Date picker
  // instead of going through the shared shell's transactionDateField()/
  // transactionDateValue()/maxTransactionDate machinery (it isn't a
  // config-driven field render at all -- see payment-receipt-voucher.html),
  // so it never picked up the "no future transaction dates" rule every other
  // Inventory transaction screen enforces via [maxDate]="maxTransactionDate".
  // Backdating stays unrestricted (no minDate), matching every other screen.
  // Previous: readonly maxVoucherDate = new Date();
  // 2026-12-21: the template also binds [minDate] to lock Voucher Date to
  // today. new Date() carries the current time, so today 00:00 fell below
  // minDate and PrimeNG rendered the field blank. Both bounds are now pinned
  // to today's midnight so the auto-filled date always shows.
  maxVoucherDate = this.todayMidnight();
  minVoucherDate = this.todayMidnight();
  private todayMidnight(): Date { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()); }
  // Voucher Date always opens as today (on load, mode switch, after save).
  private resetVoucherDateToToday(): void {
    this.maxVoucherDate = this.todayMidnight();
    this.minVoucherDate = this.todayMidnight();
    this.voucherDate.set(this.toLocalIsoDate(new Date()));
  }

  readonly drawerInvoice = signal<OutstandingInvoice | null>(null);
  readonly drawerHistory = signal<{ voucherNumber: string; date?: string; amount: number; status?: { text: string; cls: string; title?: string } }[]>([]);
  readonly drawerParty = computed(() => {
    const inv = this.drawerInvoice();
    const partyId = inv ? this.partyOfInvoice(inv.invoice_id) : null;
    return partyId == null ? null : this.parties().find(p => p.id === partyId) ?? null;
  });

  readonly vouchers = signal<PaymentVoucher[]>([]);
  readonly loadingVouchers = signal(false);

  readonly isSaving = signal(false);
  readonly saveMsg = signal('');
  readonly saveError = signal('');

  /** Keeps the toast above the sticky Save bar. */
  readonly toastBottom = computed(() => (this.footerOffset.offsetPx() + 24) + 'px');

  // Settlement: net invoices against credit / debit notes with no cash or bank mode (same screen, same save).
  readonly settlementMode = signal(false);

  /** Error / info messages: kept in the signals and shown as a bottom-right toast with a timer and an X. */
  private notifyError(message: string): void {
    this.saveError.set(message);
    this.messageService.add({ severity: 'error', summary: 'Error', detail: message, life: 7000 });
  }
  private notifyInfo(message: string): void {
    this.saveMsg.set(message);
    this.messageService.add({ severity: 'info', summary: 'Info', detail: message, life: 5000 });
  }

  readonly partyType = computed<'vendor' | 'customer'>(() => this.mode() === 'pay' ? 'vendor' : 'customer');
  readonly partyLabel = computed(() => this.mode() === 'pay' ? 'Vendor' : 'Customer');
  readonly docLabel = computed(() => this.mode() === 'pay' ? 'Purchase Invoice' : 'Sales Invoice');
  readonly invoiceTypeKey = computed<'purchase_invoice' | 'sales_invoice'>(() => this.mode() === 'pay' ? 'purchase_invoice' : 'sales_invoice');
  readonly guideConfig = computed(() => this.mode() === 'pay' ? vendorPaymentConfig : customerReceiptConfig);
  readonly cashLimit = computed(() => this.mode() === 'pay' ? CASH_PAYMENT_LIMIT : CASH_RECEIPT_LIMIT);

  // One customer / vendor per voucher on both Customer Receipt and Vendor Payment. (The per-party multi-voucher
  // handling below is kept but is no longer reachable from the picker.)
  readonly multiPartySelect = computed(() => false);
  readonly partySelectModel = computed(() =>
    this.multiPartySelect() ? this.selectedPartyIds() : (this.selectedPartyIds()[0] ?? null));

  readonly selectedParties = computed(() => {
    const all = this.parties();
    return this.selectedPartyIds()
      .map(id => all.find(p => p.id === id))
      .filter((p): p is VendorItem | CustomerItem => !!p);
  });
  readonly hasParty = computed(() => this.selectedParties().length > 0);
  readonly isMultiParty = computed(() => this.selectedParties().length > 1);
  // The one selected party, or null when none / several are selected.
  readonly selectedParty = computed(() => this.selectedParties().length === 1 ? this.selectedParties()[0] : null);

  readonly partyName = (p: VendorItem | CustomerItem): string => (p as VendorItem).vendor_name ?? (p as CustomerItem).customer_name ?? '';

  readonly partyOptions = computed(() => this.parties().map(p => ({ id: p.id, name: this.partyName(p) })));
  readonly selectedPartyOptions = computed(() => this.selectedParties().map(p => ({ id: p.id, name: this.partyName(p) })));
  private readonly partyNameById = computed(() => new Map(this.parties().map(p => [p.id, this.partyName(p)])));

  readonly totalOutstanding = computed(() => this.outstandingInvoices().reduce((s, i) => s + i.outstanding, 0));
  readonly overdueTotal = computed(() => {
    const today = this.today();
    return this.outstandingInvoices()
      .filter(i => i.due_date && this.daysBetween(i.due_date, today) > 0)
      .reduce((s, i) => s + i.outstanding, 0);
  });

  readonly totalAllocated = computed(() => {
    const alloc = this.allocAmounts();
    let sum = 0;
    for (const id of this.selectedInvoiceIds()) sum += alloc[id] || 0;
    return sum;
  });

  // Previous Balance = the party's closing balance in the Accounts ledger,
  // not just the unpaid invoices listed below (those leave out opening
  // balance, on-account advances and unapplied notes).
  readonly previousBalance = computed(() => {
    const balances = this.ledgerBalances();
    return this.selectedPartyIds().reduce((s, id) => s + (balances[id] || 0), 0);
  });

  // Balance that will still be outstanding for this party once this voucher is posted.
  // Only the amount paid (+ TDS on a payment) reaches the party's ledger; an
  // applied Debit/Credit Note was already posted by its return, so taking the
  // invoice allocation off would count the note twice.
  // Previous: Math.max(0, this.totalOutstanding() - this.totalAllocated())
  // Previous: Math.max(0, this.previousBalance() - this.totalAllocated())
  // Previous: this.previousBalance() - this.modeTotal() - ...
  // Previous: this.previousBalance() - this.receivedTotal() - ...
  // (an adjusted advance was left out). The advance sits under ADVANCES, and the
  // JV posted on save credits the customer's ledger, so it reduces the due too.
  readonly remainingOutstanding = computed(() => Math.max(0,
    this.previousBalance() - this.modeTotal() - (this.mode() === 'pay' ? this.tdsAmount() : 0)));

  // GST embedded in the amount currently allocated to selected invoices,
  // split proportionally per invoice (an invoice's own tax_amount / total_amount ratio).
  readonly gstInAllocated = computed(() => {
    const alloc = this.allocAmounts();
    const ids = this.selectedInvoiceIds();
    let gst = 0;
    for (const inv of this.outstandingInvoices()) {
      if (!ids.has(inv.invoice_id) || !inv.tax_amount || !inv.total_amount) continue;
      gst += (alloc[inv.invoice_id] || 0) * (inv.tax_amount / inv.total_amount);
    }
    return gst;
  });
  readonly taxableInAllocated = computed(() => Math.max(0, this.totalAllocated() - this.gstInAllocated()));

  // Item 21: TDS only applies to a Vendor Payment (mode 'pay'), and only
  // when at least one selected invoice carries a Service line item —
  // sp_get_outstanding_invoices now returns has_service_item per invoice
  // for exactly this gate.
  readonly hasServiceAllocation = computed(() => {
    if (this.mode() !== 'pay') return false;
    const ids = this.selectedInvoiceIds();
    return this.outstandingInvoices().some(inv => ids.has(inv.invoice_id) && inv.has_service_item);
  });

  // Kept as its own name (rather than inlining hasServiceAllocation()
  // everywhere) since the template and save() already read it as
  // "is TDS applicable" — it's just no longer independently settable.
  readonly tdsApplicable = computed(() => this.hasServiceAllocation());

  // Real TDS base excludes GST (CBDT circular) — taxableInAllocated() is
  // exactly that once invoices are selected; before any invoice is picked
  // there's no GST split available yet, so quickAmount() is used as-is.
  // Previous: this.selectedInvoiceIds().size > 0 ? this.taxableInAllocated() : this.quickAmount()
  // The part paid by Advance Adjustment carries no TDS (it was deducted when the
  // advance was paid), so only the share left for cash / bank is the base.
  readonly tdsBaseAmount = computed(() =>
    this.selectedInvoiceIds().size > 0 ? this.taxableInAllocated() * this.shareNotFromAdvance() : this.quickAmount()
  );
  // Share of the invoices allocated that is not paid by an advance (1 = no advance).
  readonly shareNotFromAdvance = computed(() => {
    const allocated = this.totalAllocated();
    return allocated > 0 ? Math.max(0, 1 - this.advanceTotal() / allocated) : 1;
  });

  readonly tdsSectionCode = computed(() => this.tdsSection().split('|')[0] || '');
  readonly tdsDeducteeType = computed(() => this.tdsSection().split('|')[1] || '');

  readonly tdsRate = computed(() => {
    const [code, deductee] = this.tdsSection().split('|');
    if (!code) return 0;
    const live = this.tdsCodes();
    if (live.length) {
      const match = live.find(c => c.section_code === code && (c.deductee_type || '') === (deductee || ''));
      return match?.rate ?? 0;
    }
    return TDS_SECTIONS_FALLBACK.find(s => s.value === code)?.rate ?? 0;
  });

  // Auto-computed, not manually typed — item 21's "shown automatically with
  // the percentage and amount" requirement. Zero unless TDS is applicable
  // AND a section has actually been picked (rate otherwise unknown).
  readonly tdsAmount = computed(() =>
    // A settlement pays nothing, so no TDS; it is deducted when the balance is paid.
    !this.settlementMode() && this.tdsApplicable() && this.tdsSection() && this.tdsRate() > 0
      // Whole rupees (Previous: Math.round(this.tdsBaseAmount() * this.tdsRate() / 100 * 100) / 100)
      ? Math.round(this.tdsBaseAmount() * this.tdsRate() / 100)
      : 0
  );

  // Item 22: TCS applicability is a Vendor Payment / Purchase-only, vendor-
  // level gate — "enabled" once this vendor's FY-cumulative posted Purchase
  // Invoice total has crossed ₹50L, independent of what's on THIS voucher
  // (unlike TDS's per-invoice Service check).
  readonly tcsThresholdCrossed = computed(() =>
    this.mode() === 'pay' && !!this.vendorFySummary()?.threshold_crossed
  );

  readonly tcsPercentage = computed(() => this.parseAmt(this.tcsPercentageInput()));

  // No rate master for TCS (per the user's own spec: "provide a small text
  // box to enter the percentage") — a manually-typed rate applied to the
  // same "amount of this payment" base referenceTotal() already represents
  // (GST-inclusive, unlike TDS's taxableInAllocated() base — no CBDT
  // GST-exclusion circular applies to TCS the way it does to TDS).
  readonly tcsAmount = computed(() =>
    !this.settlementMode() && this.tcsThresholdCrossed() && this.tcsPercentage() > 0
      // Whole rupees (Previous: Math.round(this.referenceTotal() * this.tcsPercentage() / 100 * 100) / 100)
      // Previous: Math.round(this.referenceTotal() * this.tcsPercentage() / 100)
      // (the part paid by an advance was charged when the advance was paid)
      ? Math.round(Math.max(0, this.referenceTotal() - this.advanceTotal()) * this.tcsPercentage() / 100)
      : 0
  );

  // Debit/Credit Note value applied against this voucher — nets off the
  // invoice total, so cash/bank modes only need to cover what's left.
  readonly totalNotesApplied = computed(() => {
    const amounts = this.noteApplyAmounts();
    let sum = 0;
    for (const id of this.selectedNoteIds()) sum += amounts[id] || 0;
    return sum;
  });

  readonly modeTotal = computed(() => this.modeRows().reduce((s, r) => s + (r.amount || 0), 0));
  // Advance Adjustment rows cover invoices like any mode, but bring in no money.
  readonly advanceTotal = computed(() => this.modeRows()
    .filter(r => r.details.modeKey === ADVANCE_MODE_KEY)
    .reduce((s, r) => s + (r.amount || 0), 0));
  readonly receivedTotal = computed(() => this.modeTotal() - this.advanceTotal());
  readonly cashModeTotal = computed(() => this.modeRows()
    .filter(r => r.details.modeKey === 'cash')
    .reduce((s, r) => s + (r.amount || 0), 0));
  // With several customers the cash limit applies to each customer's receipt.
  readonly cashLimitExceeded = computed(() => this.isMultiParty()
    ? this.partySummaries().some(s => s.cashTotal > this.cashLimit() + 0.005)
    : this.cashModeTotal() > this.cashLimit() + 0.005);
  readonly cashLimitMessage = computed(() =>
    `Total cash ${this.mode() === 'pay' ? 'payment against Purchase Invoice' : 'receipt against Sales Invoice'} cannot exceed ${this.fmt(this.cashLimit())}.`
  );

  readonly onAccountAmount = computed(() => Math.max(0, this.modeTotal() + this.totalNotesApplied() + this.tdsAmount() - this.tcsAmount() - this.totalAllocated()));
  // Previous: Math.max(0, this.modeTotal())
  readonly netAmount = computed(() => Math.max(0, this.receivedTotal()));

  // What the mode-total should match: the selected invoices' allocated total
  // once any are ticked, otherwise the quick "amount to pay/receive" figure
  // typed at the top before any invoice is picked — minus whatever's been
  // netted off via an applied Debit/Credit Note.
  readonly referenceTotal = computed(() => Math.max(0,
    (this.selectedInvoiceIds().size > 0 ? this.totalAllocated() : this.quickAmount()) - this.totalNotesApplied()
  ));
  readonly modeDiff = computed(() => this.modeTotal() - (this.referenceTotal() - this.tdsAmount() + this.tcsAmount()));
  // A difference under 50 paise rounds to ₹ 0, so it counts as matched
  // (only older invoices still carry paise). Previous: this.modeDiff() < -0.005
  readonly modeShort = computed(() => this.modeDiff() <= -0.5);

  // Per-customer totals — each one becomes its own voucher on Save.
  readonly partySummaries = computed<PartySummary[]>(() => {
    const multi = this.isMultiParty();
    const alloc = this.allocAmounts();
    const invoiceIds = this.selectedInvoiceIds();
    const noteAmounts = this.noteApplyAmounts();
    const noteIds = this.selectedNoteIds();
    return this.selectedParties().map(p => {
      let allocated = 0;
      for (const id of invoiceIds) if (this.partyOfInvoice(id) === p.id) allocated += alloc[id] || 0;
      let notes = 0;
      for (const id of noteIds) if (this.partyOfNote(id) === p.id) notes += noteAmounts[id] || 0;
      const rows = this.modeRows().filter(r => this.rowParty(r) === p.id);
      const modeTotal = rows.reduce((s, r) => s + (r.amount || 0), 0);
      const cashTotal = rows.filter(r => r.details.modeKey === 'cash').reduce((s, r) => s + (r.amount || 0), 0);
      // Previous: sum of this customer's outstanding invoices
      // const previousBalance = this.outstandingInvoices()
      //   .filter(inv => this.partyOfInvoice(inv.invoice_id) === p.id)
      //   .reduce((s, inv) => s + inv.outstanding, 0);
      const previousBalance = this.ledgerBalances()[p.id] || 0;
      // Previous: Math.max(0, previousBalance - allocated)
      const tds = !multi && this.mode() === 'pay' ? this.tdsAmount() : 0;
      // Previous: Math.max(0, previousBalance - (modeTotal - advance) - tds)
      // modeTotal includes the advance rows: their JV credits the customer's ledger.
      const remainingDue = Math.max(0, previousBalance - modeTotal - tds);
      const reference = multi ? Math.max(0, allocated - notes) : this.referenceTotal();
      return { id: p.id, name: this.partyName(p), previousBalance, allocated, remainingDue, notes, reference, modeTotal, cashTotal, diff: modeTotal - reference };
    });
  });

  readonly canSave = computed(() =>
    this.hasParty() && (this.totalAllocated() > 0 || this.modeTotal() > 0 || this.totalNotesApplied() > 0) && !this.isSaving()
  );

  /** Settlement button: only the settlement controls are shown (no payment / receipt modes). */
  toggleSettlement(): void {
    const on = !this.settlementMode();
    this.settlementMode.set(on);
    this.saveError.set('');
    if (on) this.modeRows.set([]);
  }

  /** Settles the ticked invoices against the ticked notes; nothing goes through cash or bank. */
  settle(): void {
    this.saveError.set(''); this.saveMsg.set('');
    const rows = this.partySummaries().filter(s => s.allocated > 0.005 || s.notes > 0.005);
    const doc = this.docLabel().toLowerCase();
    const note = this.mode() === 'pay' ? 'debit note' : 'credit note';
    if (!rows.length) { this.notifyError(`Tick the ${doc}s to settle and the ${note}s to apply.`); return; }
    for (const s of rows) {
      const who = this.isMultiParty() ? `${s.name}: ` : '';
      if (s.allocated <= 0.005) { this.notifyError(`${who}tick at least one ${doc} to settle.`); return; }
      if (s.notes <= 0.005) { this.notifyError(`${who}tick the ${note} to settle with.`); return; }
      if (s.notes > s.allocated + 0.5) { this.notifyError(`${who}the ${note}s applied (${this.fmt(s.notes)}) are more than the ${doc}s (${this.fmt(s.allocated)}). Reduce the Apply Amount to ${this.fmt(s.allocated)}.`); return; }
      // Previous: if (s.reference >= 0.5) -> error, the notes had to cover the invoices in full.
      // Part settlement is allowed now: save() allocates only the note value (oldest
      // invoice first) and the balance stays outstanding.
    }
    this.save();
  }

  private singlePartyId(): number | null {
    const ids = this.selectedPartyIds();
    return ids.length === 1 ? ids[0] : null;
  }
  partyOfInvoice(invoiceId: number): number | null { return this.invoicePartyIds()[invoiceId] ?? this.singlePartyId(); }
  partyOfNote(noteId: number): number | null { return this.notePartyIds()[noteId] ?? this.singlePartyId(); }
  private rowParty(row: ModeRow): number | null { return this.isMultiParty() ? row.partyId : this.singlePartyId(); }
  partyNameOf(partyId: number | null): string { return partyId == null ? '' : this.partyNameById().get(partyId) ?? ''; }

  constructor() {
    this.route.data.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(data => {
      const initialMode = (data['mode'] === 'receipt' ? 'receipt' : 'pay') as VoucherMode;
      this.setMode(initialMode);
    });

    // Push the global SOS button up above this page's own sticky footer while it's visible.
    effect(() => this.footerOffset.set(this.hasParty() ? 100 : 0));
    this.destroyRef.onDestroy(() => this.footerOffset.clear());

    // Item 21: clear a stale section pick the moment the Service condition
    // that justified it stops holding (e.g. the user un-ticks the one
    // Service invoice) — tdsApplicable itself is now just an alias for
    // hasServiceAllocation() (see its getter below), no separate manual
    // toggle to keep in sync.
    effect(() => { if (!this.hasServiceAllocation()) this.tdsSection.set(''); });
    // Keep the number shown against picked files in step with the mode and date.
    effect(onCleanup => {
      this.voucherNumberRefresh();
      const sub = this.txService
        .peekVoucherNumber(this.mode() === 'pay' ? 'payment' : 'receipt', this.voucherNumberMode(), this.voucherDate())
        .subscribe({
          next: res => this.nextVoucherNumber.set(res.data ?? ''),
          error: () => this.nextVoucherNumber.set('') // only a label: files show as "File 1"
        });
      onCleanup(() => sub.unsubscribe());
    });
    effect(() => { if (this.settlementMode() && !this.availableNotes().length) this.settlementMode.set(false); });

    this.paymentsService.getTdsCodes().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: res => this.tdsCodes.set(res.data ?? []),
      error: () => this.tdsCodes.set([])
    });

    this.loadPaymentAccountSetup();
  }

  today(): string { return this.toLocalIsoDate(new Date()); }
  onVoucherDateChange(value: Date | null): void {
    // Previous: this.voucherDate.set(value instanceof Date && !isNaN(value.getTime()) ? this.toLocalIsoDate(value) : '');
    // 2026-12-21: never let Voucher Date go blank; fall back to today.
    this.voucherDate.set(value instanceof Date && !isNaN(value.getTime()) ? this.toLocalIsoDate(value) : this.toLocalIsoDate(new Date()));
  }
  private toLocalIsoDate(d: Date): string {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  daysBetween(a: string, b: string): number { return Math.round((new Date(b).getTime() - new Date(a).getTime()) / 86400000); }
  fmtDate(d?: string): string { return d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'; }
  // Amounts on this screen are whole rupees (231.8942 -> 232).
  // Previous: fmt(n: number | undefined): string { return '₹ ' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  fmt(n: number | undefined): string { return '₹ ' + Math.round(Number(n || 0)).toLocaleString('en-IN'); }

  // Value shown in an amount input box: whole rupees, blank for 0.
  rupeeInput(n: number): string { return n ? String(Math.round(n)) : ''; }

  agingLabel(inv: OutstandingInvoice): { text: string; cls: string } {
    if (!inv.due_date) return { text: 'Not set', cls: 'badge-success' };
    const od = this.daysBetween(inv.due_date, this.today());
    const partPaid = inv.paid_amount > 0;
    if (od > 0) return { text: `Overdue ${od}d${partPaid ? ' · Part-paid' : ''}`, cls: 'badge-danger' };
    if (partPaid) return { text: 'Part-paid', cls: 'badge-info' };
    if (od > -7) return { text: `Due in ${-od}d`, cls: 'badge-warning' };
    return { text: 'Not set', cls: 'badge-success' };
  }

  // Several customers = one voucher each, so every voucher gets the files.
  private uploadVoucherFiles(targets: AttachmentTarget[]): void {
    const count = this.voucherFiles?.pending().length ?? 0;
    if (!count) return;
    this.voucherFiles!.uploadPendingTo(targets).subscribe(failed => {
      if (failed) {
        this.messageService.add({
          severity: 'error', summary: 'File upload failed', life: 10000,
          detail: `The voucher is saved, but ${failed} file(s) were not uploaded. Click Retry under Attachments.`
        });
        return;
      }
      this.messageService.add({ severity: 'success', summary: 'Files attached', detail: targets.map(t => t.number).join(', '), life: 4000 });
    });
  }

  setMode(mode: VoucherMode): void {
    this.mode.set(mode);
    this.filesVoucher.set(null);
    this.voucherIdsWithFiles.set(new Set());
    this.resetVoucherDateToToday();
    this.selectedPartyIds.set([]);
    this.partyLoadSeq++;
    this.invoiceLoadsPending = 0;
    this.loadingInvoices.set(false);
    this.outstandingInvoices.set([]);
    this.ledgerBalances.set({});
    this.invoicePartyIds.set({});
    this.selectedInvoiceIds.set(new Set());
    this.allocAmounts.set({});
    this.availableNotes.set([]);
    this.notePartyIds.set({});
    this.selectedNoteIds.set(new Set());
    this.noteApplyAmounts.set({});
    this.customerAdvances.set({});
    this.quickAmount.set(0);
    this.modeRows.set([]);
    this.narration.set('');
    this.tdsSection.set('');
    this.vendorFySummary.set(null);
    this.tcsPercentageInput.set('');
    this.saveMsg.set('');
    this.saveError.set('');
    this.loadParties();
    this.loadVouchers();
  }

  private loadParties(): void {
    this.loadingParties.set(true);
    const onNext = (res: { data?: (VendorItem | CustomerItem)[] }) => { this.parties.set(res.data ?? []); this.loadingParties.set(false); };
    const onError = () => { this.parties.set([]); this.loadingParties.set(false); };
    if (this.mode() === 'pay') {
      this.inventoryConfigService.getVendors(null, false).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({ next: onNext, error: onError });
    } else {
      this.inventoryConfigService.getCustomers(null, false).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({ next: onNext, error: onError });
    }
  }

  hasFiles(v: PaymentVoucher): boolean { return this.voucherIdsWithFiles()?.has(Number(v.id)) ?? true; }

  loadVoucherIdsWithFiles(): void {
    const docType = this.attachmentDocType();
    this.txService.getDocIdsWithAttachments(docType)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: res => { if (docType === this.attachmentDocType()) this.voucherIdsWithFiles.set(new Set((res.data ?? []).map(Number))); },
        // Unknown: show the icon on every row rather than hide files that exist.
        error: () => { if (docType === this.attachmentDocType()) this.voucherIdsWithFiles.set(null); }
      });
  }

  private loadVouchers(): void {
    this.loadVoucherIdsWithFiles();
    this.loadingVouchers.set(true);
    this.paymentsService.getPaymentVouchers(this.mode() === 'pay' ? 'payment' : 'receipt')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: res => { this.vouchers.set(res.data ?? []); this.loadingVouchers.set(false); },
        error: () => { this.vouchers.set([]); this.loadingVouchers.set(false); }
      });
  }

  private loadPaymentAccountSetup(): void {
    this.paymentsService.getPaymentVoucherAccountSetup()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: setup => {
          this.accountBankOptions.set(setup.banks ?? []);
          this.accountDepositBankOptions.set(setup.depositBanks ?? []);
          this.accountOnlinePaymentTypes.set(setup.onlinePaymentTypes ?? []);
        },
        error: () => {
          this.accountBankOptions.set([]);
          this.accountDepositBankOptions.set([]);
          this.accountOnlinePaymentTypes.set([]);
        }
      });
  }

  // ng-select hands back a single id (Vendor Payment) or an id array
  // (Customer Receipt, multi-select).
  onPartyChange(value: number | number[] | null): void {
    const next = value == null ? [] : (Array.isArray(value) ? value : [value]);
    const prev = this.selectedPartyIds();
    this.selectedPartyIds.set(next);
    const kept = next.filter(id => prev.includes(id));
    if (!kept.length) {
      // A completely different selection: start over, same as before.
      this.resetPartyData();
      this.fetchPartyData(next);
      return;
    }
    // Customers added to / removed from the selection: keep what was already
    // ticked for the customers that stay.
    const removed = prev.filter(id => !next.includes(id));
    if (removed.length) this.dropPartyData(removed);
    this.fetchPartyData(next.filter(id => !prev.includes(id)));
  }

  private reloadSelectedParties(): void {
    this.resetPartyData();
    this.fetchPartyData(this.selectedPartyIds());
  }

  private resetPartyData(): void {
    this.partyLoadSeq++;
    this.invoiceLoadsPending = 0;
    this.loadingInvoices.set(false);
    // Drop the previous vendor's invoice numbers from the narration before
    // its invoice list is cleared.
    this.setSelectedInvoices(new Set());
    this.outstandingInvoices.set([]);
    this.ledgerBalances.set({});
    this.invoicePartyIds.set({});
    this.allocAmounts.set({});
    this.availableNotes.set([]);
    this.notePartyIds.set({});
    this.selectedNoteIds.set(new Set());
    this.noteApplyAmounts.set({});
    this.customerAdvances.set({});
    this.quickAmount.set(0);
    this.modeRows.set([]);
    this.vendorFySummary.set(null);
    this.tcsPercentageInput.set('');
  }

  private dropPartyData(partyIds: number[]): void {
    const gone = new Set(partyIds);
    const invoiceParty = this.invoicePartyIds();
    const goneInvoices = new Set(this.outstandingInvoices().filter(i => gone.has(invoiceParty[i.invoice_id])).map(i => i.invoice_id));
    this.setSelectedInvoices(new Set([...this.selectedInvoiceIds()].filter(id => !goneInvoices.has(id))));
    this.outstandingInvoices.update(rows => rows.filter(i => !goneInvoices.has(i.invoice_id)));
    this.allocAmounts.update(a => Object.fromEntries(Object.entries(a).filter(([id]) => !goneInvoices.has(+id))));
    this.invoicePartyIds.update(m => Object.fromEntries(Object.entries(m).filter(([, p]) => !gone.has(p))));
    this.ledgerBalances.update(b => Object.fromEntries(Object.entries(b).filter(([id]) => !gone.has(+id))));

    const noteParty = this.notePartyIds();
    const goneNotes = new Set(this.availableNotes().filter(n => gone.has(noteParty[n.note_id])).map(n => n.note_id));
    this.selectedNoteIds.update(ids => new Set([...ids].filter(id => !goneNotes.has(id))));
    this.availableNotes.update(rows => rows.filter(n => !goneNotes.has(n.note_id)));
    this.noteApplyAmounts.update(a => Object.fromEntries(Object.entries(a).filter(([id]) => !goneNotes.has(+id))));
    this.notePartyIds.update(m => Object.fromEntries(Object.entries(m).filter(([, p]) => !gone.has(p))));
    this.customerAdvances.update(m => Object.fromEntries(Object.entries(m).filter(([id]) => !gone.has(+id))));

    this.modeRows.update(rows => rows.filter(r => r.partyId == null || !gone.has(r.partyId)));
  }

  private fetchPartyData(partyIds: number[]): void {
    const seq = this.partyLoadSeq;
    const isCurrent = (partyId: number) => seq === this.partyLoadSeq && this.selectedPartyIds().includes(partyId);
    const loadDone = () => {
      if (seq !== this.partyLoadSeq) return;
      this.invoiceLoadsPending = Math.max(0, this.invoiceLoadsPending - 1);
      this.loadingInvoices.set(this.invoiceLoadsPending > 0);
    };
    for (const partyId of partyIds) {
      this.invoiceLoadsPending++;
      this.loadingInvoices.set(true);
      this.paymentsService.getOutstandingInvoices(this.partyType(), partyId)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: res => { if (isCurrent(partyId)) this.appendInvoices(partyId, res.data ?? []); loadDone(); },
          error: () => loadDone()
        });
      this.paymentsService.getPartyLedgerBalance(this.partyType(), partyId)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: res => { if (isCurrent(partyId)) this.ledgerBalances.update(b => ({ ...b, [partyId]: res.data ?? 0 })); },
          error: () => {}
        });
      this.paymentsService.getAvailableNotes(this.partyType(), partyId)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: res => { if (isCurrent(partyId)) this.appendNotes(partyId, res.data ?? []); },
          error: () => {}
        });
      // Previous: Customer Receipt only (getCustomerAdvances). Vendor Payment lists the
      // advances paid to the vendor (debit balances under ADVANCES, migration 346).
      const advances$ = this.mode() === 'receipt'
        ? this.paymentsService.getCustomerAdvances(partyId)
        : this.paymentsService.getVendorAdvances(partyId);
      advances$
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: res => { if (isCurrent(partyId)) this.customerAdvances.update(m => ({ ...m, [partyId]: res.data ?? [] })); },
          error: () => {}
        });
      // Item 22: vendor-level FY threshold check, Vendor Payment only.
      if (this.mode() === 'pay') {
        this.paymentsService.getVendorFyPurchaseSummary(partyId)
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe({
            next: res => { if (isCurrent(partyId)) this.vendorFySummary.set(res.data ?? null); },
            error: () => { if (isCurrent(partyId)) this.vendorFySummary.set(null); }
          });
      }
    }
  }

  private appendInvoices(partyId: number, rows: OutstandingInvoice[]): void {
    const have = new Set(this.outstandingInvoices().map(i => i.invoice_id));
    const fresh = rows.filter(r => !have.has(r.invoice_id));
    this.outstandingInvoices.update(list => [...list, ...fresh]);
    this.invoicePartyIds.update(m => ({ ...m, ...Object.fromEntries(fresh.map(r => [r.invoice_id, partyId])) }));
  }

  private appendNotes(partyId: number, rows: AvailableNote[]): void {
    const have = new Set(this.availableNotes().map(n => n.note_id));
    const fresh = rows.filter(r => !have.has(r.note_id));
    this.availableNotes.update(list => [...list, ...fresh]);
    this.notePartyIds.update(m => ({ ...m, ...Object.fromEntries(fresh.map(r => [r.note_id, partyId])) }));
  }

  setTcsPercentage(value: string): void { this.tcsPercentageInput.set(value); }

  toggleInvoice(inv: OutstandingInvoice, checked: boolean): void {
    const ids = new Set(this.selectedInvoiceIds());
    const alloc = { ...this.allocAmounts() };
    if (checked) {
      ids.add(inv.invoice_id);
      if (!alloc[inv.invoice_id]) alloc[inv.invoice_id] = inv.outstanding;
    } else {
      ids.delete(inv.invoice_id);
      alloc[inv.invoice_id] = 0;
    }
    this.setSelectedInvoices(ids);
    this.allocAmounts.set(alloc);
  }

  // Vendor Payment / Customer Receipt: keep the selected Purchase / Sales
  // Invoice numbers bound into the narration — added on check, removed on
  // uncheck — without touching any text the user typed around them.
  private setSelectedInvoices(next: Set<number>): void {
    {
      const prev = this.selectedInvoiceIds();
      const numberOf = new Map(this.outstandingInvoices().map(i => [i.invoice_id, i.invoice_number]));
      let text = this.narration();
      for (const id of prev) {
        const no = numberOf.get(id);
        if (no && !next.has(id)) text = this.removeNarrationToken(text, no);
      }
      let skipped = 0;
      for (const id of next) {
        const no = numberOf.get(id);
        if (!no || prev.has(id) || this.findNarrationToken(text, no)) continue;
        const candidate = text.trim() ? `${text.trim()}, ${no}` : no;
        // Accounts tbl_trans_payment_voucher.narration is varchar(250);
        // stop binding numbers once the narration would overflow it.
        if (candidate.length > this.narrationMaxLength) { skipped++; continue; }
        text = candidate;
      }
      this.narration.set(text);
      if (skipped > 0) {
        this.notifyInfo(`Narration limit (${this.narrationMaxLength} characters) reached — ${skipped} invoice number(s) not added to narration.`);
      }
    }
    this.selectedInvoiceIds.set(next);
  }

  private narrationTokenRegex(no: string): RegExp {
    const esc = no.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|,\\s*)${esc}(?![\\w/-])`);
  }

  private findNarrationToken(text: string, no: string): boolean { return this.narrationTokenRegex(no).test(text); }

  private removeNarrationToken(text: string, no: string): string {
    return text.replace(this.narrationTokenRegex(no), '').replace(/^\s*,\s*/, '').trim();
  }

  isSelected(inv: OutstandingInvoice): boolean { return this.selectedInvoiceIds().has(inv.invoice_id); }
  allocFor(inv: OutstandingInvoice): number { return this.allocAmounts()[inv.invoice_id] || 0; }

  setAlloc(inv: OutstandingInvoice, value: string): void {
    // Previous: let v = this.parseAmt(value);
    let v = this.parseRupees(value);
    // Capped at the exact outstanding, so an older invoice with paise still
    // settles in full when its rounded figure is typed.
    if (v > inv.outstanding) v = inv.outstanding;
    this.allocAmounts.update(a => ({ ...a, [inv.invoice_id]: v }));
  }

  allocExceeds(inv: OutstandingInvoice): boolean { return this.allocFor(inv) > inv.outstanding + 0.005; }

  fullAlloc(inv: OutstandingInvoice): void {
    const ids = new Set(this.selectedInvoiceIds());
    ids.add(inv.invoice_id);
    this.setSelectedInvoices(ids);
    this.allocAmounts.update(a => ({ ...a, [inv.invoice_id]: inv.outstanding }));
  }

  selectAll(on: boolean): void {
    const ids = new Set<number>();
    const alloc: Record<number, number> = {};
    for (const inv of this.outstandingInvoices()) {
      if (on) { ids.add(inv.invoice_id); alloc[inv.invoice_id] = inv.outstanding; }
      else alloc[inv.invoice_id] = 0;
    }
    this.setSelectedInvoices(ids);
    this.allocAmounts.set(alloc);
  }

  allSelected(): boolean {
    const rows = this.outstandingInvoices();
    return rows.length > 0 && rows.every(r => this.isSelected(r));
  }

  toggleNote(note: AvailableNote, checked: boolean): void {
    const ids = new Set(this.selectedNoteIds());
    const amounts = { ...this.noteApplyAmounts() };
    if (checked) {
      ids.add(note.note_id);
      if (!amounts[note.note_id]) amounts[note.note_id] = note.outstanding;
    } else {
      ids.delete(note.note_id);
      amounts[note.note_id] = 0;
    }
    this.selectedNoteIds.set(ids);
    this.noteApplyAmounts.set(amounts);
  }

  isNoteSelected(note: AvailableNote): boolean { return this.selectedNoteIds().has(note.note_id); }
  noteApplyFor(note: AvailableNote): number { return this.noteApplyAmounts()[note.note_id] || 0; }

  setNoteApply(note: AvailableNote, value: string): void {
    // Previous: let v = this.parseAmt(value);
    let v = this.parseRupees(value);
    if (v > note.outstanding) v = note.outstanding;
    this.noteApplyAmounts.update(a => ({ ...a, [note.note_id]: v }));
  }

  noteApplyExceeds(note: AvailableNote): boolean { return this.noteApplyFor(note) > note.outstanding + 0.005; }

  clearAllocations(): void {
    this.setSelectedInvoices(new Set());
    this.allocAmounts.set({});
    this.selectedNoteIds.set(new Set());
    this.noteApplyAmounts.set({});
    this.quickAmount.set(0);
    this.modeRows.set([]);
    this.tdsSection.set('');
  }

  setTdsSection(value: string): void { this.tdsSection.set(value); }

  parseAmt(v: string): number {
    const n = parseFloat(String(v).replace(/[^0-9.]/g, ''));
    return isNaN(n) ? 0 : n;
  }

  // Typed amounts are whole rupees; parseAmt() stays for percentages (TCS %).
  parseRupees(v: string): number { return Math.round(this.parseAmt(v)); }

  autoAllocate(): void {
    let amt = this.quickAmount();
    if (amt <= 0) { this.notifyError('Enter an amount to auto-allocate.'); return; }
    const sorted = [...this.outstandingInvoices()].sort((a, b) =>
      new Date(a.due_date || a.invoice_date || '').getTime() - new Date(b.due_date || b.invoice_date || '').getTime());
    const ids = new Set<number>();
    const alloc: Record<number, number> = {};
    for (const inv of sorted) {
      if (amt <= 0) { alloc[inv.invoice_id] = 0; continue; }
      const take = Math.min(inv.outstanding, amt);
      ids.add(inv.invoice_id);
      alloc[inv.invoice_id] = take;
      amt -= take;
    }
    this.setSelectedInvoices(ids);
    this.allocAmounts.set(alloc);
    this.saveError.set('');
    if (amt > 0.005) this.notifyInfo(`${this.fmt(amt)} left unallocated after auto-allocating.`);
  }

  addMode(): void {
    if (this.isMultiParty()) {
      // Default the new row to the first customer still short of receipts.
      const short = this.partySummaries().find(s => s.diff < -0.005);
      // Previous: amount: short ? -short.diff : 0
      // Previous: details: defaultPaymentModeValue() (Cash highlighted by default)
      this.modeRows.update(rows => [...rows, { details: defaultBankPaymentModeValue(), amount: short ? Math.round(-short.diff) : 0, partyId: short?.id ?? null }]);
      return;
    }
    // Previous: const remain = Math.max(0, this.referenceTotal() - this.modeTotal());
    const remain = Math.max(0, Math.round(this.referenceTotal() - this.modeTotal()));
    // Previous: details: defaultPaymentModeValue() (Cash highlighted by default)
    this.modeRows.update(rows => [...rows, { details: defaultBankPaymentModeValue(), amount: remain, partyId: this.singlePartyId() }]);
  }
  setModeParty(idx: number, partyId: number | null): void {
    this.modeRows.update(rows => rows.map((r, i) => i === idx ? { ...r, partyId } : r));
  }
  removeMode(idx: number): void { this.modeRows.update(rows => rows.filter((_, i) => i !== idx)); }
  setModeAmount(idx: number, value: string): void {
    // Previous: const v = this.parseAmt(value);
    const v = this.parseRupees(value);
    this.modeRows.update(rows => rows.map((r, i) => i === idx ? { ...r, amount: v } : r));
  }
  setModeDetails(idx: number, details: PaymentModeSelectorValue): void {
    this.modeRows.update(rows => rows.map((r, i) => {
      if (i !== idx) return r;
      // Picking an advance: don't ask for more than is left on it.
      if (details.modeKey === ADVANCE_MODE_KEY && details.advanceNo && details.advanceNo !== r.details.advanceNo) {
        const left = this.advanceLeft(this.rowParty(r), details.advanceNo);
        // Previous: return { ...r, details, amount: Math.min(r.amount || left, left) };
        // (switching to a second advance kept the first advance's amount)
        // An amount that was filled in from the previous advance follows the new
        // one; an amount the user typed is kept, capped at what is left.
        const prevLeft = r.details.advanceNo ? this.advanceLeft(this.rowParty(r), r.details.advanceNo) : 0;
        const autoFilled = !r.amount || (prevLeft > 0 && r.amount === prevLeft);
        return { ...r, details, amount: autoFilled ? left : Math.min(r.amount, left) };
      }
      return { ...r, details };
    }));
    this.loadBankDetails(details.bankId);
  }

  // Previous: null (option hidden) on Vendor Payment. Both screens offer it now.
  advanceOptionsFor(row: ModeRow): PaymentModeOption[] | null {
    const partyId = this.rowParty(row);
    return (partyId != null ? this.advanceOptionsByParty()[partyId] : undefined) ?? NO_BANK_OPTIONS;
  }

  private findAdvance(partyId: number | null, key: string): CustomerAdvance | undefined {
    if (partyId == null) return undefined;
    return this.customerAdvances()[partyId]?.find(a => advanceKey(a) === key);
  }

  private advanceLeft(partyId: number | null, key: string): number {
    return this.findAdvance(partyId, key)?.available ?? 0;
  }

  private loadBankDetails(bankId: any): void {
    const key = this.bankKey(bankId);
    if (!key || this.bankDetailsRequested.has(key)) return;
    this.bankDetailsRequested.add(key);
    this.paymentsService.getPaymentVoucherBankDetails(bankId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(details => this.bankDetailsByBankId.update(map => ({ ...map, [key]: details })));
  }

  private bankKey(bankId: any): string {
    return bankId === null || bankId === undefined ? '' : String(bankId);
  }

  // Both are called from the template, so they hand back a shared empty array
  // rather than a fresh [] per change-detection pass.
  chequeNumbersFor(row: ModeRow): PaymentModeOption[] {
    return this.bankDetailsByBankId()[this.bankKey(row.details.bankId)]?.chequeNumbers ?? NO_BANK_OPTIONS;
  }

  upiNamesFor(row: ModeRow): PaymentModeOption[] {
    return this.bankDetailsByBankId()[this.bankKey(row.details.bankId)]?.upiNames ?? NO_BANK_OPTIONS;
  }

  // Flattens the shared component's rich output into the flat string map
  // `inv_payment_voucher_modes.ref_json` (JSONB) already expects -- no
  // backend/schema changes needed, this just slots the same shape in.
  private buildRefJson(d: PaymentModeSelectorValue): Record<string, string> {
    const json: Record<string, string> = {};
    const put = (k: string, v: string | number | null | undefined) => { if (v !== null && v !== undefined && v !== '') json[k] = String(v); };
    if (d.mode === 'BANK') {
      put('bankSubType', d.bankSubType);
      put('bankId', d.bankId);
      put('bankName', d.bankName);
      put('branchName', d.branchName);
      put('accountNumber', d.accountNumber);
      put(d.bankSubType === 'CHEQUE' ? 'chequeNumber' : 'referenceNumber', d.refNumber);
      put('chequeBookId', d.chequeBookId);
      put(d.bankSubType === 'CHEQUE' ? 'chequeDate' : 'transactionDate', d.refDate);
      put('cardNumber', d.cardNumber);
      put('bankFinancialServices', d.bankFinancialServices);
      put('typeOfPayment', d.typeOfPayment);
      put('upiId', d.upiId);
      put('depositBankId', d.depositBankId);
      put('depositBankName', d.depositBankName);
    }
    put('summary', d.summary);
    return json;
  }

  openDrawer(inv: OutstandingInvoice): void {
    this.drawerInvoice.set(inv);
    const history: { voucherNumber: string; date?: string; amount: number; status?: { text: string; cls: string; title?: string } }[] = [];
    const withStatus = this.mode() === 'receipt';
    for (const v of this.vouchers()) {
      if (v.status !== 'posted') continue;
      for (const a of v.allocations) {
        if (a.invoice_id === inv.invoice_id) history.push({
          voucherNumber: v.voucher_number, date: v.voucher_date, amount: a.allocated_amount,
          status: withStatus ? this.receiptClearStatus(v) : undefined
        });
      }
    }
    this.drawerHistory.set(history);
  }

  // Customer Receipt clearance as Accounts sees it: cash is cleared once saved;
  // a bank receipt stays Pending until its cheque/bank row is cleared in Accounts
  // (clear_status Y), or shows Returned if the cheque bounced (R).
  private receiptClearStatus(v: PaymentVoucher): { text: string; cls: string; title?: string } {
    const cs = (v.clear_status || '').trim().toUpperCase();
    if (cs === 'Y') return { text: 'Cleared', cls: 'badge-success', title: v.clear_date ? `Cleared on ${this.fmtDate(v.clear_date)}` : undefined };
    if (cs === 'R') return { text: 'Returned', cls: 'badge-danger' };
    if (cs === 'N') return { text: 'Pending', cls: 'badge-warning' };
    // Settled only by a credit note — no cash/bank moved, nothing to clear.
    const paidModes = v.modes.filter(m => (m.amount || 0) > 0);
    // Previous: if (!paidModes.length) return { text: 'Adjusted', cls: 'badge-info', title: 'Settled by credit note' };
    if (!paidModes.length) {
      // Previous: .map(a => a.source_no)
      const used = (v.advances || []).map(a => a.ledger_name || a.source_no).join(', ');
      return { text: 'Adjusted', cls: 'badge-info', title: used ? `Adjusted against advance ${used}` : 'Settled by credit note' };
    }
    const isCash = paidModes.every(m => (m.mode_key || '').toLowerCase() === 'cash');
    return isCash ? { text: 'Cleared', cls: 'badge-success' } : { text: 'Pending', cls: 'badge-warning' };
  }
  closeDrawer(): void { this.drawerInvoice.set(null); }

  // Print / PDF / Excel — same Accounts-style output as every other screen.
  // The toolbar exports the saved-vouchers list; the row icons print one
  // voucher in the Accounts voucher layout (header block, S.No / Particulars /
  // Amount, narration, Approved / Verified / Posted By).
  exportVoucherList(action: 'Pdf' | 'Print' | 'Excel'): void {
    const list = this.vouchers();
    if (!list.length) { this.notifyInfo('No rows available for this action.'); return; }
    const title = this.mode() === 'pay' ? 'Vendor Payments' : 'Customer Receipts';
    const exportDoc: InventoryExportDocument = {
      title,
      columns: ['Voucher No', 'Date', this.partyLabel(), 'Cheque No', 'Allocated', 'TDS', 'TCS', 'Net', 'Narration', 'Status'],
      rows: list.map(v => [
        v.voucher_number || '',
        this.pdfDate(v.voucher_date),
        v.party_name || '',
        this.chequeDetails(v).numbers || '-',
        this.pdfAmt(v.total_allocated),
        v.tds_amount ? this.pdfAmt(v.tds_amount) : '-',
        v.tcs_amount ? this.pdfAmt(v.tcs_amount) : '-',
        this.pdfAmt(v.net_amount),
        v.narration || '-',
        v.status ? v.status.charAt(0).toUpperCase() + v.status.slice(1) : ''
      ]),
      // 10 columns would otherwise auto-switch the export to landscape.
      orientation: 'portrait',
      // All 10 widths fixed (sum = 180mm usable A4 portrait) so no-space values
      // like PAY-SS-26-00005, dates, amounts and 'Cancelled' never break mid-word;
      // TDS / TCS only hold '-' or a short amount, so they give up the space.
      pdfColumnWidths: { 0: 27, 1: 18, 2: 28, 3: 14, 4: 19, 5: 10, 6: 10, 7: 19, 8: 20, 9: 15 },
      pdfHeadFontSize: 8,
      fileName: title
    };
    if (action === 'Excel') this.exportService.excel(exportDoc);
    else this.exportService.pdf(exportDoc, action);
  }

  printVoucher(v: PaymentVoucher, action: 'Pdf' | 'Print'): void {
    const isPay = v.voucher_type !== 'receipt';
    // Previous Balance / Remaining Due are stored on the voucher when it is
    // saved, so a reprint shows the balance as it was then. Vouchers saved
    // before the snapshot existed print without them.
    const hasBalance = v.previous_balance != null && v.remaining_due != null;
    const typeLabel: Record<string, string> = {
      purchase_invoice: 'Purchase Invoice', sales_invoice: 'Sales Invoice',
      debit_note: 'Debit Note', credit_note: 'Credit Note'
    };
    const rows = (v.allocations || []).map((a, i) => [
      String(i + 1),
      `${typeLabel[a.invoice_type] || 'Invoice'} ${a.invoice_number || ''}`.trim(),
      this.pdfAmt(a.allocated_amount)
    ]);
    if (!rows.length) rows.push(['1', 'On Account', this.pdfAmt(v.net_amount)]);
    const modes = (v.modes || [])
      .map(m => {
        const label = m.ref_json?.['summary'] || m.mode_key;
        // Customer Receipt prints the mode without its amount, in the Accounts
        // Payment Voucher style: CHEQUE (Ref: 9999, Bank: ICICI BANK, A/c No.: ...).
        // Previous: return isPay ? `${label} (${this.pdfAmt(m.amount)})` : label;
        // Vendor Payment no longer prints the mode amount, e.g. "(2,17,120)".
        // Previous: return isPay ? `${label} (${this.pdfAmt(m.amount)})` : this.accountsStyleMode(m);
        return isPay ? label : this.accountsStyleMode(m);
      })
      // Advances used on a Customer Receipt print as their own mode.
      // Previous: .concat((v.advances || []).map(a => `ADVANCE ADJUSTMENT (Ref: ${a.source_no})`))
      // Previous: `ADVANCE ADJUSTMENT (Ref: ${a.source_no}${a.ledger_name ? `, ${a.ledger_name}` : ''}${a.jv_no ? `, JV: ${a.jv_no}` : ''})`
      // New rows keep the ledger as the advance; older rows still show their receipt number.
      .concat((v.advances || []).map(a => `ADVANCE ADJUSTMENT (${a.ledger_name || `Ref: ${a.source_no}`}${a.jv_no ? `, JV: ${a.jv_no}` : ''})`))
      .join(', ');
    const advanceAdjusted = (v.advances || []).reduce((s, a) => s + (Number(a.amount) || 0), 0);
    const cheque = this.chequeDetails(v);
    const summary: Array<[string, string]> = [];
    // Current Balance = the invoices paid on this voucher (debit/credit notes left out).
    const invoiceLines = (v.allocations || []).filter(a => a.invoice_type !== 'debit_note' && a.invoice_type !== 'credit_note');
    const currentBalance = invoiceLines.reduce((s, a) => s + (Number(a.allocated_amount) || 0), 0);
    // The stored previous_balance already includes this voucher's invoices, so
    // they are taken out -- a vendor's first payment prints Previous Balance 0.
    // An invoice already paid on an earlier posted voucher was part of the
    // stored previous_balance before this one, so only first-time invoices
    // are taken out of Previous Balance; repeat ones are taken off the Total.
    const paidBefore = new Set(this.vouchers()
      .filter(o => o.id < v.id && o.status === 'posted')
      .flatMap(o => (o.allocations || []).map(a => `${a.invoice_type}:${a.invoice_id}`)));
    const repeatAmount = invoiceLines
      .filter(a => paidBefore.has(`${a.invoice_type}:${a.invoice_id}`))
      .reduce((s, a) => s + (Number(a.allocated_amount) || 0), 0);
    // Previous: const newAmount = currentBalance - repeatAmount;
    // A first-time invoice counts at its full amount (falls back to the
    // allocated amount when the list API did not return one), so Previous
    // Balance is what was owed before that invoice -- e.g. R24 prints 0.
    const newAmount = invoiceLines
      .filter(a => !paidBefore.has(`${a.invoice_type}:${a.invoice_id}`))
      .reduce((s, a) => s + (Number(a.invoice_amount) || Number(a.allocated_amount) || 0), 0);
    // Previous: if (hasBalance) summary.push(['Previous Balance', this.pdfAmt(v.previous_balance!)]);
    // Previous: const previousShown = hasBalance ? Math.max(0, v.previous_balance! - currentBalance) : 0;
    // Previous: const previousShown = hasBalance ? Math.max(0, v.previous_balance! - newAmount) : 0;
    // Previous: const previousShown = hasBalance ? v.previous_balance! - newAmount : 0;
    // Previous: if (hasBalance) summary.push(['Previous Balance', this.pdfAmt(previousShown)]);
    // Ledger balance before this voucher's new invoices. A party that owed
    // nothing but has a return/advance credit (MV996: PRT00008 -3,540) prints
    // Previous Balance 0 and the credit on its own "Less" line, so the Total
    // still matches the ledger.
    const previousShown = hasBalance ? v.previous_balance! - newAmount : 0;
    const priorCredit = Math.max(0, -previousShown);
    if (hasBalance) summary.push(['Previous Balance', this.pdfAmt(Math.max(0, previousShown))]);
    // Previous: if (invoiceLines.length) summary.push(['Current Balance', this.pdfAmt(currentBalance)]);
    if (invoiceLines.length) summary.push(['Current Balance', this.pdfAmt(hasBalance ? newAmount + repeatAmount : currentBalance)]);
    if (priorCredit) summary.push([`Less: ${isPay ? 'Purchase' : 'Sales'} Return / Advance`, this.pdfAmt(priorCredit)]);
    // Total Allocated = invoices minus applied debit/credit notes; the stored
    // total_allocated adds the notes on top, so it is only used when the
    // voucher has no allocation lines.
    // Previous: summary.push(['Total Allocated', this.pdfAmt(v.total_allocated)]);
    const allocLines = v.allocations || [];
    const totalAllocated = allocLines.length
      ? allocLines.reduce((s, a) => {
          const isNote = a.invoice_type === 'debit_note' || a.invoice_type === 'credit_note';
          return s + (isNote ? -1 : 1) * (Number(a.allocated_amount) || 0);
        }, 0)
      : v.total_allocated;
    // Total Amount = Previous Balance + Current Balance for a first-time
    // invoice, Previous Balance - Current Balance for one paid before
    // (vouchers without a stored balance keep the allocated total).
    // Previous: summary.push(['Total Amount', this.pdfAmt(totalAllocated)]);
    // Previous: summary.push(['Total Amount', this.pdfAmt(hasBalance ? previousShown + currentBalance : totalAllocated)]);
    // Previous: summary.push(['Total Amount', this.pdfAmt(hasBalance ? Math.max(0, previousShown + newAmount - repeatAmount) : totalAllocated)]);
    summary.push(['Total Amount', this.pdfAmt(hasBalance ? previousShown + newAmount - repeatAmount : totalAllocated)]);
    if (hasBalance) summary.push(['Remaining Due', this.pdfAmt(v.remaining_due!)]);
    if (v.tds_amount) summary.push(['TDS', this.pdfAmt(v.tds_amount)]);
    if (v.tcs_amount) summary.push([`TCS${v.tcs_percentage ? ` (${v.tcs_percentage}%)` : ''}`, this.pdfAmt(v.tcs_amount)]);
    if (advanceAdjusted) summary.push(['Advance Adjusted', this.pdfAmt(advanceAdjusted)]);
    // Customer Receipt labels the net total "Received Amount".
    // Previous: summary.push(['Net Amount', this.pdfAmt(v.net_amount)]);
    summary.push([isPay ? 'Net Amount' : 'Received Amount', this.pdfAmt(v.net_amount)]);
    // Vendor Payment prints only these four. Previous Balance = what was owed
    // before this voucher's first-time invoices (floored at 0, MV996 -> 0);
    // a repeat payment on the same invoice shows the full saved balance.
    // Customer Receipt keeps the layout above.
    if (isPay) {
      summary.length = 0;
      // Previous: if (hasBalance) summary.push(['Previous Balance', this.pdfAmt(v.previous_balance!)]);
      if (hasBalance) summary.push(['Previous Balance', this.pdfAmt(Math.max(0, previousShown))]);
      summary.push(['Total Allocated', this.pdfAmt(totalAllocated)]);
      if (hasBalance) summary.push(['Remaining Due', this.pdfAmt(v.remaining_due!)]);
      summary.push(['Net Amount', this.pdfAmt(v.net_amount)]);
    }
    const title = isPay ? 'Payment Voucher' : 'Customer Receipt';
    // Previous: this.exportService.pdf({
    const exportDoc: InventoryExportDocument = {
      title,
      fields: [
        // Previous: ['Voucher No', v.voucher_number || ''],
        [isPay ? 'Voucher No' : 'Receipt No', v.voucher_number || ''],
        ['Date', this.pdfDate(v.voucher_date)],
        [isPay ? 'Paid To' : 'Received From', v.party_name || ''],
        ['GSTIN', v.party_gstin || ''],
        ['Mode of Payment', modes],
        // Neither Vendor Payment nor Customer Receipt prints a Cheque No line
        // (the cheque number is already in Mode of Payment).
        // Previous: ['Cheque No', cheque.numbers],
        // Previous: ...(isPay ? [['Cheque No', cheque.numbers] as [string, string]] : []),
        ['Cheque Date', cheque.dates],
        // Status line removed from Vendor Payment too (Customer Receipt never had it).
        // Previous: ...(isPay ? [['Status', v.status ? v.status.charAt(0).toUpperCase() + v.status.slice(1) : ''] as [string, string]] : [])
      ],
      columns: ['S.No.', 'Particulars', 'Amount'],
      rows,
      // Customer Receipt prints the particulars (e.g. Sales Invoice INV00001/26-27) in bold.
      boldRows: !isPay,
      // Vendor Payment: Particulars (e.g. Purchase Invoice PI00002/26-27) and the
      // signature captions in bold, same as the Accounts Payment Voucher print.
      // fitOnePage: many invoice lines shrink the text so the voucher stays on one page.
      // Previous: ...(isPay ? { boldColumns: [1], boldSignatures: true } : {}),
      ...(isPay ? { boldColumns: [1], boldSignatures: true, fitOnePage: true } : {}),
      summary,
      amountInWords: this.exportService.amountInWords(v.net_amount),
      amountInWordsPosition: 'below',
      // Always print the Narration line, even when none was entered.
      notes: v.narration || '-',
      notesLabel: 'Narration',
      // Narration printed inside a box (Vendor Payment and Customer Receipt).
      // Previous: notesBoxed: !isPay,
      notesBoxed: true,
      // Payment vouchers and customer receipts both get a receiver's signature
      // slot. It goes first because the export prints signedBy above the LAST
      // caption (Posted By).
      // Customer Receipt no longer prints the (Receiver's Signature) slot.
      // Previous: signatures: ["(Receiver's Signature)", '(Approved By)', '(Verified By)', '(Posted By)'],
      signatures: isPay
        ? ["(Receiver's Signature)", '(Approved By)', '(Verified By)', '(Posted By)']
        : ['(Approved By)', '(Verified By)', '(Posted By)'],
      signedBy: this.exportService.userName(),
      // Signature row in the lower part of the page (Vendor Payment and Customer Receipt).
      // Previous: ...(isPay ? {} : { signaturesAtBottom: true }),
      signaturesAtBottom: true,
      // Vendor Payment: signature row right below Amount in Words, same as the
      // Accounts Payment Voucher reprint. Customer Receipt stays low on the page.
      signaturesBelowContent: isPay,
      // Vendor Payment: empty box above (Receiver's Signature) to sign/stamp in.
      firstSignatureBoxed: isPay,
      orientation: 'portrait',
      fileName: `${title} ${v.voucher_number || ''}`.trim()
    // Previous: }, action);
    };

    // Customer Receipt copy type: the first print of a posted receipt is
    // "Original for Recipient", every later print "Duplicate for Recipient".
    // The count is kept on the voucher (migration 276). Vendor Payment, a
    // non-posted voucher or a failed call prints without a copy type.
    const output = (copyType?: string) => this.exportService.pdf({ ...exportDoc, copyType }, action);
    if (isPay || !v.id || v.status !== 'posted') {
      output();
      return;
    }
    this.paymentsService.markCustomerReceiptPrinted(v.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: res => {
          const data: any = res?.data;
          const previous = data?.previousPrintCount ?? data?.previous_print_count;
          if (previous === null || previous === undefined) {
            output();
            return;
          }
          output(Number(previous) === 0 ? 'Original for Recipient' : 'Duplicate for Recipient');
        },
        error: () => output()
      });
  }

  // One receipt mode as the Accounts Payment Voucher prints it:
  // CASH / CHEQUE (Ref: 9999, Bank: ICICI BANK, A/c No.: 1234) / Online(NEFT) (Ref: ...).
  private accountsStyleMode(m: { mode_key: string; ref_json?: Record<string, any> | null }): string {
    const ref = m.ref_json || {};
    const sub = String(ref['bankSubType'] || '').toUpperCase();
    if (m.mode_key === 'cash' || ref['mode'] === 'CASH') return 'CASH';
    const mode = sub === 'CHEQUE' || m.mode_key === 'cheque' ? 'CHEQUE'
      : sub === 'ONLINE' || m.mode_key === 'online' ? `Online(${ref['typeOfPayment'] || ''})`
        : sub === 'DEBIT_CARD' || m.mode_key === 'debit_card' ? 'DEBIT CARD'
          : sub === 'CREDIT_CARD' || m.mode_key === 'credit_card' ? 'CREDIT CARD'
            : String(m.mode_key || '').toUpperCase();
    // Bank list labels can be "BANK NAME@ACCOUNTNO".
    const [bank, acctFromLabel] = String(ref['bankName'] || '').split('@');
    const accountNo = String(ref['accountNumber'] || acctFromLabel || '').trim();
    const refNo = String(ref['chequeNumber'] || ref['referenceNumber'] || '').trim();
    const parts = [
      refNo ? `Ref: ${refNo}` : '',
      bank?.trim() ? `Bank: ${bank.trim()}` : '',
      accountNo ? `A/c No.: ${accountNo}` : ''
    ].filter(Boolean);
    return parts.length ? `${mode} (${parts.join(', ')})` : mode;
  }

  // Cheque no./date straight from the saved ref_json, so they print even when
  // the mode's summary text is missing (older vouchers).
  private chequeDetails(v: PaymentVoucher): { numbers: string; dates: string } {
    const cheques = (v.modes || []).filter(m => m.mode_key === 'cheque' || m.ref_json?.['bankSubType'] === 'CHEQUE');
    return {
      numbers: cheques.map(m => m.ref_json?.['chequeNumber'] || '').filter(Boolean).join(', '),
      dates: cheques.map(m => this.pdfDate(m.ref_json?.['chequeDate'])).filter(Boolean).join(', ')
    };
  }

  private pdfAmt(n: number | undefined): string {
    // Previous: return Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return Math.round(Number(n || 0)).toLocaleString('en-IN');
  }

  private pdfDate(d?: string): string {
    if (!d) return '';
    const date = new Date(d);
    return isNaN(date.getTime()) ? d : formatDate(date, 'dd-MMM-yyyy', 'en-US');
  }

  save(): void {
    if (this.voucherFiles?.compressing()) { this.notifyError('The PDF is still being compressed. Please wait and save again.'); return; }
    const parties = this.selectedParties();
    if (!parties.length) { this.notifyError('Select a ' + this.partyLabel().toLowerCase() + ' first.'); return; }
    const multi = this.isMultiParty();
    const activeModeRows = this.modeRows().filter(r => r.amount > 0);
    if (this.cashLimitExceeded()) {
      const over = multi ? this.partySummaries().find(s => s.cashTotal > this.cashLimit() + 0.005) : undefined;
      this.notifyError(over ? `${over.name}: ${this.cashLimitMessage()}` : this.cashLimitMessage());
      return;
    }
    const invalidRow = activeModeRows.find(r => !r.details.isValid);
    if (invalidRow) {
      this.notifyError('Complete the required fields for each ' + (this.mode() === 'pay' ? 'payment' : 'receipt') + ' mode before saving.');
      this.modeSelectors?.forEach(c => c.markAllTouched());
      return;
    }
    if (multi && activeModeRows.some(r => r.partyId == null)) {
      this.notifyError(`Select the ${this.partyLabel().toLowerCase()} for each ${this.mode() === 'pay' ? 'payment' : 'receipt'} mode.`);
      return;
    }
    const advanceRows = activeModeRows.filter(r => r.details.modeKey === ADVANCE_MODE_KEY);
    const pickedTwice = advanceRows.find((r, i) => advanceRows.findIndex(o => o.details.advanceNo === r.details.advanceNo) !== i);
    if (pickedTwice) {
      const twice = this.findAdvance(this.rowParty(pickedTwice), pickedTwice.details.advanceNo);
      // Previous: `Advance ${twice?.source_no ?? ''} is picked in two rows. Use one row per advance.`
      this.notifyError(`Advance ${twice?.ledger_name ?? twice?.source_no ?? ''} is picked in two rows. Use one row per advance.`);
      return;
    }
    // A row whose advance is no longer in the list (refreshed / used elsewhere).
    if (advanceRows.some(r => !this.findAdvance(this.rowParty(r), r.details.advanceNo))) {
      this.notifyError('A picked advance is no longer available. Pick it again.');
      return;
    }
    // An advance only pays invoices; adjusting more would leave it on account again.
    const overAdjusted = this.partySummaries().find(s => {
      const adv = advanceRows.filter(r => this.rowParty(r) === s.id).reduce((t, r) => t + r.amount, 0);
      return adv > Math.max(0, s.allocated - s.notes) + ADVANCE_OVER_INVOICE_TOLERANCE;
    });
    if (overAdjusted) {
      this.notifyError(`Advance adjusted is more than the invoices allocated${multi ? ` for ${overAdjusted.name}` : ''}. Reduce the advance amount.`);
      return;
    }

    // One voucher per selected party, carrying only that party's invoices,
    // notes and modes. Parties with nothing entered are skipped.
    const summaries = new Map(this.partySummaries().map(s => [s.id, s]));
    const drafts = parties.map(party => {
      const selectedInvoices = this.outstandingInvoices()
        .filter(inv => this.partyOfInvoice(inv.invoice_id) === party.id && this.isSelected(inv) && this.allocFor(inv) > 0);
      // Previous: allocatedAmount: this.allocFor(inv) for every ticked invoice, even when the
      // receipt brought in less -- a 1,81,800 invoice with an 11,800 advance was saved as fully
      // paid and dropped off the list. Only what was received / paid is allocated now: the
      // short amount stays due on the newest invoices, so they still show their balance.
      // Previous: Customer Receipt only (this.mode() === 'receipt'); Vendor Payment too now.
      // (no mode at all is left to the "Add at least one receipt mode" check below)
      const hasMode = activeModeRows.some(r => this.rowParty(r) === party.id);
      // Previous: const shortBy = hasMode ? this.receiptShortFor(party.id, multi) : 0;
      // Invoice + note ticked and no mode entered = a settlement, from either button:
      // what the notes don't cover stays due on the invoices.
      const settling = !hasMode && (summaries.get(party.id)?.notes ?? 0) > 0;
      const uncovered = summaries.get(party.id)?.reference ?? 0;
      const shortBy = settling ? (uncovered >= 0.5 ? Math.round(uncovered * 100) / 100 : 0)
        : hasMode ? this.receiptShortFor(party.id, multi) : 0;
      const allocated = this.trimAllocations(selectedInvoices, shortBy);
      const allocations = selectedInvoices
        .filter(inv => (allocated.get(inv.invoice_id) ?? 0) > 0)
        .map(inv => ({
          invoiceType: this.invoiceTypeKey(),
          invoiceId: inv.invoice_id,
          invoiceNumber: inv.invoice_number,
          allocatedAmount: allocated.get(inv.invoice_id)!
        }));
      const noteAllocations = this.availableNotes()
        .filter(n => this.partyOfNote(n.note_id) === party.id && this.isNoteSelected(n) && this.noteApplyFor(n) > 0)
        .map(n => ({
          invoiceType: n.note_type,
          invoiceId: n.note_id,
          invoiceNumber: n.note_number,
          allocatedAmount: this.noteApplyFor(n)
        }));
      const rows = activeModeRows.filter(r => this.rowParty(r) === party.id);
      // Previous: const modes = rows.map(r => ({ modeKey: r.details.modeKey, amount: r.amount, refJson: this.buildRefJson(r.details) }));
      // Advance rows are not money in, so they go separately and are never posted to Accounts.
      const modes = rows
        .filter(r => r.details.modeKey !== ADVANCE_MODE_KEY)
        .map(r => ({ modeKey: r.details.modeKey, amount: r.amount, refJson: this.buildRefJson(r.details) }));
      // Previous: .map(r => ({ sourceNo: r.details.advanceNo, amount: r.amount }));
      // receipt no + ledger come from the advance the API sent, not from the dropdown id
      const advances = rows
        .filter(r => r.details.modeKey === ADVANCE_MODE_KEY)
        .map(r => ({ adv: this.findAdvance(this.rowParty(r), r.details.advanceNo), amount: r.amount }))
        .filter((x): x is { adv: CustomerAdvance; amount: number } => !!x.adv)
        .map(x => ({ sourceNo: x.adv.source_no, accountId: x.adv.account_id, amount: x.amount }));
      return { party, allocations, noteAllocations, modes, advances, settling, reference: summaries.get(party.id)?.reference ?? 0, modeTotal: rows.reduce((s, r) => s + r.amount, 0) };
    }).filter(d => d.allocations.length || d.noteAllocations.length || d.modes.length || d.advances.length);

    if (!drafts.length) { this.notifyError('Nothing to save — allocate an amount.'); return; }
    // A note saved without an invoice is used up while the invoice stays due.
    const noteOnly = drafts.find(d => d.noteAllocations.length > 0 && d.allocations.length === 0);
    if (noteOnly) {
      const note = this.mode() === 'pay' ? 'Debit Note' : 'Credit Note';
      this.notifyError(`${multi ? `${this.partyName(noteOnly.party)}: ` : ''}Tick at least one ${this.docLabel()} to use this ${note}.`);
      return;
    }
    // Previous: const noMode = drafts.find(d => d.modes.length === 0 && d.reference > 0.005);
    // Previous: ... (settling ? d.reference >= 0.5 : d.reference > 0.005)
    // Only an invoice ticked (no note): a mode is needed. Invoice + note needs none.
    const noMode = drafts.find(d => !d.settling && d.modes.length === 0 && d.advances.length === 0);
    if (noMode) {
      this.notifyError('Add at least one ' + (this.mode() === 'pay' ? 'payment' : 'receipt') + ' mode' + (multi ? ` for ${this.partyName(noMode.party)}.` : '.'));
      return;
    }
    if (drafts.some(d => !d.settling) && this.mode() === 'pay' && this.tdsApplicable() && !this.tdsSection()) {
      this.notifyError('This payment includes a Service invoice — select the applicable TDS section.');
      return;
    }
    if (this.narration().trim().length > this.narrationMaxLength) {
      this.notifyError(`Narration cannot exceed ${this.narrationMaxLength} characters — shorten it before saving.`);
      return;
    }

    this.isSaving.set(true);
    this.saveMsg.set('');
    this.saveError.set('');
    this.postDrafts(drafts, 0, [], []);
  }

  // How much less this party's modes (cash / bank / advance, plus TDS on a payment)
  // cover than the invoices ticked for them. Under 50 paise is rounding, not short.
  private receiptShortFor(partyId: number, multi: boolean): number {
    const short = multi
      ? -(this.partySummaries().find(s => s.id === partyId)?.diff ?? 0)
      : -this.modeDiff();
    return short >= 0.5 ? Math.round(short * 100) / 100 : 0;
  }

  // Allocation per invoice once the short amount is taken off, newest invoice
  // first, so the oldest invoices are the ones settled.
  private trimAllocations(invoices: OutstandingInvoice[], short: number): Map<number, number> {
    const out = new Map(invoices.map(inv => [inv.invoice_id, this.allocFor(inv)] as [number, number]));
    const when = (inv: OutstandingInvoice) => new Date(inv.invoice_date || inv.due_date || '').getTime() || 0;
    let left = short;
    for (const inv of [...invoices].sort((a, b) => when(b) - when(a) || b.invoice_id - a.invoice_id)) {
      if (left <= 0) break;
      const cut = Math.min(left, out.get(inv.invoice_id) ?? 0);
      out.set(inv.invoice_id, Math.round(((out.get(inv.invoice_id) ?? 0) - cut) * 100) / 100);
      left = Math.round((left - cut) * 100) / 100;
    }
    return out;
  }

  private singleSavedMessage(voucherNo: string, party: VendorItem | CustomerItem, advance: number, jvNos: string[] = []): string {
    const who = this.partyName(party);
    // Previous: `${voucherNo} for ${this.fmt(this.netAmount())} posted successfully against ${who}.`
    if (advance <= 0) return `${voucherNo} for ${this.fmt(this.netAmount())} posted successfully against ${who}.`;
    const jv = jvNos.length ? ` (JV ${jvNos.join(', ')})` : '';
    // Previous: `${voucherNo}: ${this.fmt(advance)} adjusted from advance against ${who}. No new entry in Accounts.`
    if (this.netAmount() <= 0) return `${voucherNo}: ${this.fmt(advance)} adjusted from advance against ${who}${jv}.`;
    return `${voucherNo} for ${this.fmt(this.netAmount())} posted successfully against ${who}, plus ${this.fmt(advance)} adjusted from advance${jv}.`;
  }

  // Posts the per-party vouchers one after another so voucher numbers come out
  // in order; stops at the first failure and reports what was already posted.
  private postDrafts(
    drafts: { party: VendorItem | CustomerItem; allocations: any[]; noteAllocations: any[]; modes: any[]; advances: { sourceNo: string; accountId?: number; amount: number }[]; settling: boolean; modeTotal: number }[],
    index: number,
    posted: string[],
    savedVouchers: AttachmentTarget[]
  ): void {
    const draft = drafts[index];
    const party = draft.party;
    const fail = (msg: string) => {
      this.isSaving.set(false);
      const detail = posted.length ? `${msg} (${posted.join(', ')} already posted; the rest were not saved.)` : msg;
      this.saveError.set(detail);
      this.messageService.add({ severity: 'error', summary: 'Save failed', detail, life: 7000 });
      if (posted.length) {
        this.uploadVoucherFiles(savedVouchers);
        this.voucherNumberRefresh.update(n => n + 1);
        // Posted invoices are no longer outstanding — reload so they can't be posted twice.
        this.loadVouchers();
        this.reloadSelectedParties();
      }
    };
    this.paymentsService.savePaymentVoucher({
      voucherType: this.mode() === 'pay' ? 'payment' : 'receipt',
      voucherDate: this.voucherDate(),
      partyType: this.partyType(),
      partyId: party.id,
      partyName: this.partyName(party),
      partyGstin: (party as VendorItem).gstin,
      narration: this.narration(),
      // A settlement pays nothing, so no TDS / TCS on it.
      tdsAmount: this.mode() === 'pay' && !draft.settling ? this.tdsAmount() : 0,
      tdsSection: this.mode() === 'pay' && !draft.settling ? this.tdsSectionCode() : undefined,
      tcsAmount: this.mode() === 'pay' && !draft.settling ? this.tcsAmount() : 0,
      tcsPercentage: this.mode() === 'pay' && !draft.settling && this.tcsPercentage() > 0 ? this.tcsPercentage() : null,
      allocations: [...draft.allocations, ...draft.noteAllocations],
      modes: draft.modes,
      advances: draft.advances
    }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: res => {
        if (!res.success) { fail(res.message || 'Save failed.'); return; }
        const voucherNo = res.data?.voucher_number || 'Voucher';
        posted.push(voucherNo);
        savedVouchers.push({ id: Number(res.data?.id) || 0, number: voucherNo });
        if (index + 1 < drafts.length) { this.postDrafts(drafts, index + 1, posted, savedVouchers); return; }

        this.isSaving.set(false);
        // Previous: const settled = this.settlementMode();
        const settled = drafts.every(d => d.settling);
        this.saveMsg.set(settled ? `${posted.join(', ')} settled successfully.` : `${posted.join(', ')} posted successfully.`);
        this.messageService.add({
          severity: 'success',
          summary: settled ? 'Settled' : 'Posted',
          detail: settled
            ? `${posted.join(', ')} settled against ${drafts.map(d => this.partyName(d.party)).join(', ')} with no cash or bank entry.`
            : drafts.length === 1
            ? this.singleSavedMessage(voucherNo, party, draft.advances.reduce((s, a) => s + a.amount, 0),
                ((res.data?.advances || []) as PaymentVoucherAdvance[]).map((a: PaymentVoucherAdvance) => a.jv_no ?? '').filter((n: string) => !!n))
            : `${drafts.length} receipts posted successfully: ${drafts.map((d, i) => `${posted[i]} (${this.partyName(d.party)}, ${this.fmt(d.modeTotal)})`).join(', ')}.`,
          life: 5000
        });
        this.uploadVoucherFiles(savedVouchers);
        this.voucherNumberRefresh.update(n => n + 1);
        this.clearAllocations();
        // Re-fetch cheque lists so the leaf just used is no longer offered.
        this.bankDetailsRequested.clear();
        this.bankDetailsByBankId.set({});
        this.modeRows.update(rows => rows.map(r =>
          r.details.bankSubType === 'CHEQUE' ? { ...r, details: { ...r.details, refNumber: '' } } : r));
        this.modeRows().forEach(r => this.loadBankDetails(r.details.bankId));
        this.narration.set('');
        this.resetVoucherDateToToday();
        this.loadVouchers();
        if (this.hasParty()) this.reloadSelectedParties();
      },
      error: err => fail(err?.error?.message || 'Server error. Check connection and try again.')
    });
  }
}
