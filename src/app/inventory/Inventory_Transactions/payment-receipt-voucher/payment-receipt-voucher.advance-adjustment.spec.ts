import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { ActivatedRoute } from '@angular/router';
import { of } from 'rxjs';

import { PaymentReceiptVoucherComponent } from './payment-receipt-voucher';
import { PaymentsService } from '../../Inventory_Shared/payments.service';
import { defaultPaymentModeValue } from '../../../shared/payment-mode-selector/payment-mode-selector.component';

// Customer Receipt > Advance Adjustment: a receipt already in the customer's
// ledger (e.g. a General Receipt made in Accounts) is adjusted against the
// invoice. It goes to the API as `advances`, never as a mode, so nothing is
// posted to Accounts a second time.
describe('PaymentReceiptVoucherComponent — Advance Adjustment', () => {
  let fixture: ComponentFixture<PaymentReceiptVoucherComponent>;
  let component: PaymentReceiptVoucherComponent;
  let savePayloads: any[];

  const invoice = { invoice_type: 'sales_invoice', invoice_id: 190, invoice_number: 'INVCP00190/26-27', subtotal_amount: 7347, tax_amount: 0, total_amount: 7347, paid_amount: 0, outstanding: 7347, has_service_item: false };
  const advance = { source_no: 'RJV1566/26-27', source_date: '2026-12-13', source: 'accounts', received: 7347, adjusted: 0, available: 7347 };

  function build(mode: 'pay' | 'receipt'): void {
    savePayloads = [];
    const stub: Partial<PaymentsService> = {
      getPaymentVouchers: () => of({ success: true, data: [] }) as any,
      getOutstandingInvoices: () => of({ success: true, data: [invoice] }) as any,
      getPartyLedgerBalance: () => of({ success: true, data: 0 }) as any,
      getTdsCodes: () => of({ success: true, data: [] }) as any,
      getVendorFyPurchaseSummary: () => of({ success: true, data: null }) as any,
      getAvailableNotes: () => of({ success: true, data: [] }) as any,
      getCustomerAdvances: () => of({ success: true, data: [advance] }) as any,
      getPaymentVoucherAccountSetup: () => of({ banks: [], depositBanks: [], onlinePaymentTypes: [] }) as any,
      getPaymentVoucherBankDetails: () => of({ chequeNumbers: [], upiNames: [] }) as any,
      savePaymentVoucher: (payload: any) => { savePayloads.push(payload); return of({ success: true, data: { voucher_number: 'RCT-SS-26-00001' } }) as any; }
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
    component.parties.set([{ id: 7, customer_name: 'KAUSALYA AVENUES' } as any]);
  }

  function pickAdvance(idx: number, amount?: number): void {
    if (amount !== undefined) component.setModeAmount(idx, String(amount));
    component.setModeDetails(idx, { ...defaultPaymentModeValue(), mode: 'ADVANCE', modeKey: 'advance', advanceNo: 'RJV1566/26-27', summary: 'Advance Adjustment · RJV1566/26-27', isValid: true });
  }

  afterEach(() => TestBed.resetTestingModule());

  it('offers the customer\'s advances on Customer Receipt only', () => {
    build('receipt');
    component.onPartyChange(7);
    component.addMode();
    const options = component.advanceOptionsFor(component.modeRows()[0]);
    expect(options?.map(o => o.id)).toEqual(['RJV1566/26-27']);
    expect(options?.[0].available).toBe(7347);
    // Same array every call, so the selector does not re-render in a loop.
    expect(component.advanceOptionsFor(component.modeRows()[0])).toBe(options);

    TestBed.resetTestingModule();
    build('pay');
    component.onPartyChange(7);
    component.addMode();
    expect(component.advanceOptionsFor(component.modeRows()[0])).toBeNull();
  });

  it('saves an advance-only receipt with the advance and no modes', () => {
    build('receipt');
    component.onPartyChange(7);
    component.toggleInvoice(component.outstandingInvoices()[0], true);
    component.addMode();
    pickAdvance(0);

    expect(component.advanceTotal()).toBe(7347);
    expect(component.netAmount()).toBe(0);

    component.save();
    expect(savePayloads.length).toBe(1);
    expect(savePayloads[0].modes).toEqual([]);
    expect(savePayloads[0].advances).toEqual([{ sourceNo: 'RJV1566/26-27', amount: 7347 }]);
  });

  it('caps the amount at what is left on the advance when it is picked', () => {
    build('receipt');
    component.onPartyChange(7);
    component.addMode();
    pickAdvance(0, 9000);
    expect(component.modeRows()[0].amount).toBe(7347);
  });

  it('blocks the same advance in two rows', () => {
    build('receipt');
    component.onPartyChange(7);
    component.toggleInvoice(component.outstandingInvoices()[0], true);
    component.addMode();
    component.addMode();
    pickAdvance(0, 3000);
    pickAdvance(1, 3000);
    component.save();
    expect(savePayloads.length).toBe(0);
    expect(component.saveError()).toContain('picked in two rows');
  });

  it('blocks adjusting more than the invoices allocated', () => {
    build('receipt');
    component.onPartyChange(7);
    component.toggleInvoice(component.outstandingInvoices()[0], true);
    component.setAlloc(component.outstandingInvoices()[0], '5000');
    component.addMode();
    pickAdvance(0, 7000);
    component.save();
    expect(savePayloads.length).toBe(0);
    expect(component.saveError()).toContain('more than the invoices allocated');
  });
});
