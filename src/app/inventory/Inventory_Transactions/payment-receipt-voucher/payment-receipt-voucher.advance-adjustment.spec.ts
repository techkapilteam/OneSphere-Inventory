import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { ActivatedRoute } from '@angular/router';
import { of } from 'rxjs';

import { PaymentReceiptVoucherComponent } from './payment-receipt-voucher';
import { CustomerAdvance, PaymentsService } from '../../Inventory_Shared/payments.service';
import { defaultPaymentModeValue } from '../../../shared/payment-mode-selector/payment-mode-selector.component';

// Customer Receipt > Advance Adjustment: an advance already received in Accounts
// is adjusted against the invoice. It goes to the API as `advances`, never as a
// mode. All data below is made up for the test; amounts derive from INVOICE_TOTAL.
describe('PaymentReceiptVoucherComponent — Advance Adjustment', () => {
  let fixture: ComponentFixture<PaymentReceiptVoucherComponent>;
  let component: PaymentReceiptVoucherComponent;
  let savePayloads: any[];
  let advancesFromApi: CustomerAdvance[];

  const CUSTOMER = { id: 1, customer_name: 'TEST CUSTOMER' };
  const INVOICE_TOTAL = 1000;
  const invoice = {
    invoice_type: 'sales_invoice', invoice_id: 1, invoice_number: 'TEST-INV-1',
    subtotal_amount: INVOICE_TOTAL, tax_amount: 0, total_amount: INVOICE_TOTAL,
    paid_amount: 0, outstanding: INVOICE_TOTAL, has_service_item: false
  };
  // an advance that exactly covers the invoice
  const advance: CustomerAdvance = {
    source_no: 'TEST-RCPT-1', source_date: '2026-01-01', source: 'accounts',
    received: INVOICE_TOTAL, adjusted: 0, available: INVOICE_TOTAL
  };
  // an advance on a differently named advance ledger, smaller than the invoice
  const ledgerAdvance: CustomerAdvance = {
    ...advance, source_no: 'TEST-JV-1', available: INVOICE_TOTAL / 2,
    account_id: 11, ledger_name: 'TEST ADVANCE LEDGER'
  };
  // The dropdown id is whatever the component made for that advance; the test
  // takes it from the options (same order as the API list), not a copied format.
  const keyOf = (a: CustomerAdvance) => component.advanceOptionsByParty()[CUSTOMER.id]?.[advancesFromApi.indexOf(a)]?.id;

  let advanceCalls: ('customer' | 'vendor')[];

  function build(mode: 'pay' | 'receipt', advances: CustomerAdvance[] = [advance]): void {
    savePayloads = [];
    advanceCalls = [];
    advancesFromApi = advances;
    const stub: Partial<PaymentsService> = {
      getPaymentVouchers: () => of({ success: true, data: [] }) as any,
      getOutstandingInvoices: () => of({ success: true, data: [invoice] }) as any,
      getPartyLedgerBalance: () => of({ success: true, data: 0 }) as any,
      getTdsCodes: () => of({ success: true, data: [] }) as any,
      getVendorFyPurchaseSummary: () => of({ success: true, data: null }) as any,
      getAvailableNotes: () => of({ success: true, data: [] }) as any,
      getCustomerAdvances: () => { advanceCalls.push('customer'); return of({ success: true, data: advancesFromApi }) as any; },
      getVendorAdvances: () => { advanceCalls.push('vendor'); return of({ success: true, data: advancesFromApi }) as any; },
      getPaymentVoucherAccountSetup: () => of({ banks: [], depositBanks: [], onlinePaymentTypes: [] }) as any,
      getPaymentVoucherBankDetails: () => of({ chequeNumbers: [], upiNames: [] }) as any,
      savePaymentVoucher: (payload: any) => { savePayloads.push(payload); return of({ success: true, data: { voucher_number: 'TEST-RCT-1' } }) as any; }
    };
    TestBed.configureTestingModule({
      imports: [PaymentReceiptVoucherComponent],
      providers: [
        provideHttpClient(),
        { provide: ActivatedRoute, useValue: { data: of({ mode }) } },
        { provide: PaymentsService, useValue: stub }
      ]
    }).compileComponents();
    fixture = TestBed.createComponent(PaymentReceiptVoucherComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    component.parties.set([CUSTOMER as any]);
  }

  function pickAdvance(idx: number, adv: CustomerAdvance = advance, amount?: number): void {
    if (amount !== undefined) component.setModeAmount(idx, String(amount));
    component.setModeDetails(idx, { ...defaultPaymentModeValue(), mode: 'ADVANCE', modeKey: 'advance', advanceNo: keyOf(adv), summary: '', isValid: true });
  }

  afterEach(() => TestBed.resetTestingModule());

  // Previous: 'offers advances on Customer Receipt only' (Vendor Payment returned null)
  it('offers customer advances on Customer Receipt and vendor advances on Vendor Payment', () => {
    build('receipt');
    component.onPartyChange(CUSTOMER.id);
    component.addMode();
    const options = component.advanceOptionsFor(component.modeRows()[0]);
    expect(advanceCalls).toEqual(['customer']);
    expect(options?.length).toBe(advancesFromApi.length);
    expect(options?.[0].label).toContain(advance.source_no);
    expect(options?.[0].available).toBe(advance.available);
    // Same array every call, so the selector does not re-render in a loop.
    expect(component.advanceOptionsFor(component.modeRows()[0])).toBe(options);

    TestBed.resetTestingModule();
    build('pay');
    component.onPartyChange(CUSTOMER.id);
    component.addMode();
    expect(advanceCalls).toEqual(['vendor']);
    expect(component.advanceOptionsFor(component.modeRows()[0])?.length).toBe(advancesFromApi.length);
  });

  it('saves an advance-only vendor payment with the advance and no modes', () => {
    build('pay');
    component.onPartyChange(CUSTOMER.id);
    component.toggleInvoice(component.outstandingInvoices()[0], true);
    component.addMode();
    pickAdvance(0);
    component.save();
    expect(savePayloads.length).toBe(1);
    expect(savePayloads[0].modes).toEqual([]);
    expect(savePayloads[0].advances).toEqual([{ sourceNo: advance.source_no, amount: INVOICE_TOTAL }]);
  });

  it('saves an advance-only receipt with the advance and no modes', () => {
    build('receipt');
    component.onPartyChange(CUSTOMER.id);
    component.toggleInvoice(component.outstandingInvoices()[0], true);
    component.addMode();
    pickAdvance(0);

    expect(component.advanceTotal()).toBe(INVOICE_TOTAL);
    expect(component.netAmount()).toBe(0);

    component.save();
    expect(savePayloads.length).toBe(1);
    expect(savePayloads[0].modes).toEqual([]);
    expect(savePayloads[0].advances).toEqual([{ sourceNo: advance.source_no, amount: INVOICE_TOTAL }]);
  });

  it('caps the amount at what is left on the advance when it is picked', () => {
    build('receipt');
    component.onPartyChange(CUSTOMER.id);
    component.addMode();
    pickAdvance(0, advance, advance.available * 2);
    expect(component.modeRows()[0].amount).toBe(advance.available);
  });

  it('moves the amount to the second advance when the pick is changed', () => {
    build('receipt', [ledgerAdvance, advance]);
    component.onPartyChange(CUSTOMER.id);
    component.addMode();
    pickAdvance(0, ledgerAdvance);
    expect(component.modeRows()[0].amount).toBe(ledgerAdvance.available);
    pickAdvance(0, advance);
    expect(component.modeRows()[0].amount).toBe(advance.available);
  });

  it('blocks the same advance in two rows', () => {
    build('receipt');
    component.onPartyChange(CUSTOMER.id);
    component.toggleInvoice(component.outstandingInvoices()[0], true);
    component.addMode();
    component.addMode();
    pickAdvance(0, advance, INVOICE_TOTAL / 4);
    pickAdvance(1, advance, INVOICE_TOTAL / 4);
    component.save();
    expect(savePayloads.length).toBe(0);
    expect(component.saveError()).toContain('picked in two rows');
  });

  it('lists an advance ledger with another name and sends the ledger with the receipt', () => {
    build('receipt', [ledgerAdvance]);
    component.onPartyChange(CUSTOMER.id);
    component.toggleInvoice(component.outstandingInvoices()[0], true);
    component.setAlloc(component.outstandingInvoices()[0], String(ledgerAdvance.available));
    component.addMode();
    const options = component.advanceOptionsFor(component.modeRows()[0]);
    expect(options?.length).toBe(advancesFromApi.length);
    expect(options?.[0].label).toContain(ledgerAdvance.ledger_name!);

    pickAdvance(0, ledgerAdvance);
    component.save();
    expect(savePayloads[0].advances).toEqual([
      { sourceNo: ledgerAdvance.source_no, accountId: ledgerAdvance.account_id, amount: ledgerAdvance.available }
    ]);
  });

  it('allocates only what the advance covers, so the rest stays due on the invoice', () => {
    build('receipt', [ledgerAdvance]);
    component.onPartyChange(CUSTOMER.id);
    component.toggleInvoice(component.outstandingInvoices()[0], true);   // full invoice ticked
    component.addMode();
    pickAdvance(0, ledgerAdvance);                                      // covers only part of it
    component.save();
    expect(savePayloads[0].allocations).toEqual([
      expect.objectContaining({ invoiceNumber: invoice.invoice_number, allocatedAmount: ledgerAdvance.available })
    ]);
  });

  it('blocks adjusting more than the invoices allocated', () => {
    build('receipt');
    component.onPartyChange(CUSTOMER.id);
    component.toggleInvoice(component.outstandingInvoices()[0], true);
    component.setAlloc(component.outstandingInvoices()[0], String(INVOICE_TOTAL / 2));
    component.addMode();
    pickAdvance(0, advance, INVOICE_TOTAL * 0.7);
    component.save();
    expect(savePayloads.length).toBe(0);
    expect(component.saveError()).toContain('more than the invoices allocated');
  });
});
