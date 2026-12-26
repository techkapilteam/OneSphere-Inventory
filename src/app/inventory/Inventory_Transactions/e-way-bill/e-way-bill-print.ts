import { CommonModule } from '@angular/common';
import {
  Component, DestroyRef, ElementRef, EventEmitter, Input, OnInit, Output, ViewChild,
  ViewEncapsulation, inject, signal
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { toDataURL } from 'qrcode';
import { InventoryTransactionsService } from '../../Inventory_Shared/inventory-transactions.service';
import { EWayBillPrint, EWayBillPrintItem } from './e-way-bill.models';

export type EWayBillPrintMode = 'slip' | 'detailed';

// One stylesheet for the on-screen preview and the print window, so both look the same.
// Classes are prefixed ewbp- because encapsulation is off (the print window gets plain HTML).
const EWAYBILL_PRINT_CSS = `
.ewbp-modal { width: 96vw; max-width: 900px; }
.ewbp-scroll { max-height: 74vh; overflow: auto; padding: 8px 4px; }
.ewbp-actions { display: flex; gap: 8px; align-items: center; }
.ewbp-state { padding: 32px 12px; }
.ewbp-sheet { font-family: Arial, Helvetica, sans-serif; font-size: 11px; color: #000; background: #fff;
  width: 100%; max-width: 820px; margin: 0 auto; padding: 14px 18px; box-sizing: border-box; position: relative; }
.ewbp-sheet * { box-sizing: border-box; }
.ewbp-sheet table { width: 100%; border-collapse: collapse; }
.ewbp-cancelled { position: absolute; top: 38%; left: 0; right: 0; text-align: center; font-size: 64px; font-weight: bold;
  color: rgba(200, 0, 0, .18); transform: rotate(-24deg); pointer-events: none; letter-spacing: 6px; }

/* Part-A slip */
.ewbp-slip h1 { text-align: center; font-size: 20px; margin: 0 0 8px; }
.ewbp-slip-table { border-top: 3px double #888; border-bottom: 1px solid #aaa; }
.ewbp-slip-table td { border-bottom: 1px solid #aaa; padding: 9px 8px; font-size: 12px; vertical-align: top; }
.ewbp-slip-table td.k { width: 230px; border-right: 2px solid #aaa; }
.ewbp-slip-table td.v { font-weight: bold; }
.ewbp-slip-table td.v.big { font-size: 15px; }
.ewbp-slip-table tr.sec td { font-weight: bold; }
.ewbp-barcode { text-align: center; padding: 8px 0 4px; }
.ewbp-barcode svg { height: 50px; }
.ewbp-barcode div { font-size: 9px; margin-top: 2px; }
.ewbp-slip-note { font-size: 9px; border-top: 1px solid #aaa; border-bottom: 1px solid #aaa; padding: 8px 2px; margin-top: 8px; }

/* Full e-Way Bill */
.ewbp-full-head { display: flex; align-items: flex-start; }
.ewbp-full-head h1 { flex: 1; text-align: center; font-size: 16px; font-weight: normal; margin: 52px 0 0 130px; }
.ewbp-full-head img { width: 130px; height: 130px; }
.ewbp-sec { margin-top: 10px; border-top: 2px solid #000; padding-top: 3px; }
.ewbp-sec-title { font-weight: bold; text-decoration: underline; margin-bottom: 6px; }
.ewbp-grid td { padding: 3px 4px; vertical-align: top; }
.ewbp-grid td.k { white-space: nowrap; width: 1%; }
.ewbp-grid td.c { width: 10px; }
.ewbp-grid td.v { font-weight: bold; }
.ewbp-addr { display: flex; gap: 50px; }
.ewbp-addr > div { flex: 1; }
.ewbp-addr .t { font-weight: bold; margin-bottom: 3px; }
.ewbp-addr .box { border: 1px solid #000; padding: 6px; min-height: 90px; font-size: 10px; line-height: 1.45; }
.ewbp-goods th, .ewbp-goods td { border: 1px solid #000; padding: 3px 5px; }
.ewbp-goods th { text-align: center; }
.ewbp-goods td.n { text-align: right; white-space: nowrap; }
.ewbp-goods td.c { text-align: center; }
.ewbp-totals { display: grid; grid-template-columns: repeat(5, 1fr); gap: 8px 10px; margin: 10px 0 4px; font-size: 10px; }
.ewbp-veh th, .ewbp-veh td { border: 1px solid #000; padding: 3px 5px; text-align: left; vertical-align: top; }
.ewbp-trans { display: flex; gap: 40px; font-size: 10px; }
@media print {
  @page { size: A4; margin: 10mm; }
  body { margin: 0; }
  .ewbp-sheet { max-width: none; }
}
`;

/** Code 128 bar/space widths for values 0-106 (106 = stop). */
const CODE128 = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112'
];

/**
 * Printable e-way bill (Sales > E-Way Bill > Old). Loads GET sales/e-way-bills/{id}/print.
 *   slip     → View: the Part-A slip (EWB no, supplier, recipient, document, value, HSN, transporter).
 *   detailed → View with Details: the full e-Way Bill with QR, addresses, goods, tax rates and vehicle.
 */
@Component({
  selector: 'app-inventory-e-way-bill-print',
  standalone: true,
  imports: [CommonModule],
  encapsulation: ViewEncapsulation.None,
  styles: [EWAYBILL_PRINT_CSS],
  template: `
<div class="inventory-modal-backdrop" (click)="close()">
  <div class="inventory-modal inventory-modal--wide ewbp-modal" (click)="$event.stopPropagation()">
    <div class="inventory-modal-header">
      <h3>{{ mode === 'slip' ? 'E-Way Bill · Part-A Slip' : 'E-Way Bill · Details' }} · {{ invoiceNo }}</h3>
      <div class="ewbp-actions">
        <button type="button" class="erp-btn btn-primary btn-sm" [disabled]="!data() || !ready()" (click)="print()">
          <i class="pi pi-print"></i> Print
        </button>
        <button title="Close" type="button" class="erp-btn btn-white btn-icon btn-sm" (click)="close()">
          <i class="pi pi-times"></i>
        </button>
      </div>
    </div>

    @if (loading()) {
      <div class="text-center ewbp-state"><i class="pi pi-spin pi-spinner"></i> Loading e-way bill…</div>
    } @else if (error()) {
      <div class="text-center text-danger ewbp-state"><i class="pi pi-exclamation-triangle"></i> {{ error() }}</div>
    } @else if (data(); as d) {
      <div class="ewbp-scroll">
        <div #sheet>
          <div class="ewbp-sheet">
            @if (d.status === 'cancelled') { <div class="ewbp-cancelled">CANCELLED</div> }

            @if (mode === 'slip') {
              <!-- Part-A slip -->
              <div class="ewbp-slip">
                <h1>Part - A Slip</h1>
                <table class="ewbp-slip-table">
                  <tr><td class="k">Unique No.</td><td class="v big">{{ ewbNo(d.ewbNo) }}</td></tr>
                  <tr><td class="k">Entered Date</td><td class="v">{{ dateTime(d.ewbDate) }}</td></tr>
                  <tr><td class="k">Entered By</td><td class="v">{{ d.sellerGstin }} - {{ d.sellerName }}</td></tr>
                  <tr><td class="k">Valid From</td><td class="v">{{ validFrom(d) }}</td></tr>
                  <tr><td class="k">Valid Until</td><td class="v">{{ d.validUpto ? dateTime(d.validUpto) : '-' }}</td></tr>
                  <tr class="sec"><td colspan="2">Part - A</td></tr>
                  <tr><td class="k">GSTIN of Supplier</td><td class="v">{{ d.sellerGstin }},{{ d.sellerName }}</td></tr>
                  <tr><td class="k">Place of Dispatch</td><td class="v">{{ place(d.sellerPlace, d.sellerState, d.sellerPincode) }}</td></tr>
                  <tr><td class="k">GSTIN of Recipient</td><td class="v">{{ d.buyerGstin || 'URP' }} ,{{ d.buyerName }}</td></tr>
                  <tr><td class="k">Place of Delivery</td><td class="v">{{ place(d.shipToPlace, d.shipToState, d.shipToPincode) }}</td></tr>
                  <tr><td class="k">Document No.</td><td class="v">{{ d.invoiceNo }}</td></tr>
                  <tr><td class="k">Document Date</td><td class="v">{{ date(d.invoiceDate) }}</td></tr>
                  <tr><td class="k">Transaction Type:</td><td class="v">{{ d.transactionType }}</td></tr>
                  <tr><td class="k">Value of Goods</td><td class="v">{{ num(d.totalInvoiceAmount) }}</td></tr>
                  <tr><td class="k">HSN Code</td><td class="v">{{ hsnSummary(d.items) }}</td></tr>
                  <tr><td class="k">Reason for Transportation</td><td class="v">{{ d.supplyType }} - {{ d.subSupplyType }}</td></tr>
                  <tr><td class="k">Transporter</td><td class="v">{{ transporter(d) }}</td></tr>
                  @if (d.status === 'cancelled') {
                    <tr><td class="k">Cancelled</td><td class="v">{{ dateTime(d.cancelledAt) }} {{ d.cancelReason ? '- ' + d.cancelReason : '' }}</td></tr>
                  }
                </table>
                <ng-container *ngTemplateOutlet="barcodeTpl" />
                <div class="ewbp-slip-note">Note*: If any discrepancy in information please try after sometimes.</div>
              </div>
            } @else {
              <!-- Full e-Way Bill with goods -->
              <div class="ewbp-full-head">
                <h1>e-Way Bill</h1>
                @if (qrSrc()) { <img [src]="qrSrc()" alt="E-way bill QR code" /> }
              </div>

              <div class="ewbp-sec">
                <div class="ewbp-sec-title">1. E-WAY BILL Details</div>
                <table class="ewbp-grid">
                  <tr>
                    <td class="k">eWay Bill No</td><td class="c">:</td><td class="v">{{ d.ewbNo }}</td>
                    <td class="k">Generated Date</td><td class="c">:</td><td class="v">{{ dateTime(d.ewbDate) }}</td>
                    <td class="k">Generated By</td><td class="c">:</td><td class="v">{{ d.sellerGstin }}</td>
                  </tr>
                  <tr>
                    <td class="k">Mode</td><td class="c">:</td><td class="v">{{ d.transMode || '-' }}</td>
                    <td class="k">Approx Distance</td><td class="c">:</td><td class="v">{{ d.distanceKm ?? 0 }} Km</td>
                    <td class="k">Transaction type</td><td class="c">:</td><td class="v">{{ d.transactionType }}</td>
                  </tr>
                  <tr>
                    <td class="k">Type</td><td class="c">:</td><td class="v">{{ d.supplyType }} - {{ d.subSupplyType }}</td>
                    <td class="k">Document Details</td><td class="c">:</td><td class="v">{{ d.docType }} - {{ d.invoiceNo }} - {{ date(d.invoiceDate) }}</td>
                    <td class="k">Valid Upto</td><td class="c">:</td><td class="v">{{ d.validUpto ? dateTime(d.validUpto) : '-' }}</td>
                  </tr>
                  @if (d.irn) {
                    <tr><td class="k">IRN</td><td class="c">:</td><td class="v" colspan="7" style="word-break: break-all">{{ d.irn }}</td></tr>
                  }
                </table>
              </div>

              <div class="ewbp-sec">
                <div class="ewbp-sec-title">2. Address Details</div>
                <div class="ewbp-addr">
                  <div>
                    <div class="t">From</div>
                    <div class="box">
                      GSTIN : {{ d.sellerGstin }}<br />
                      {{ d.sellerName }}<br />
                      {{ upper(d.sellerState) }}<br /><br />
                      :: Dispatch From ::<br />
                      {{ address(d.sellerAddress, d.sellerPlace, d.sellerState, d.sellerPincode) }}
                    </div>
                  </div>
                  <div>
                    <div class="t">To</div>
                    <div class="box">
                      GSTIN : {{ d.buyerGstin || 'URP' }}<br />
                      {{ d.buyerName }}<br />
                      {{ upper(d.buyerState) }}<br /><br />
                      :: Ship To ::<br />
                      {{ address(d.shipToAddress, d.shipToPlace, d.shipToState, d.shipToPincode) }}
                    </div>
                  </div>
                </div>
              </div>

              <div class="ewbp-sec">
                <div class="ewbp-sec-title">3. Goods Details</div>
                <table class="ewbp-goods">
                  <tr>
                    <th>HSN Code</th>
                    <th>Product Description</th>
                    <th>Quantity UOM</th>
                    <th>Taxable Amount Rs.</th>
                    <th>Tax rate (C+S+I+Cess+Cess Non.Advol)</th>
                  </tr>
                  @for (item of d.items; track $index) {
                    <tr>
                      <td>{{ item.hsnCode }}</td>
                      <td>{{ item.productName }}</td>
                      <td>{{ qty(item.qty) }} {{ item.uom }}</td>
                      <td class="n">{{ num(item.taxableAmount) }}</td>
                      <td class="c">{{ rates(item) }}</td>
                    </tr>
                  }
                </table>
                <div class="ewbp-totals">
                  <div>Total Taxable Amt : {{ num(d.taxableAmount) }}</div>
                  <div>CGST Amount : {{ num(d.cgstAmount) }}</div>
                  <div>SGST Amount : {{ num(d.sgstAmount) }}</div>
                  <div>IGST Amount : {{ num(d.igstAmount) }}</div>
                  <div>CESS Amount : {{ num(d.cessAmount) }}</div>
                  <div>Cess Non.Advol Amt : {{ num(d.cessNonAdvolAmount) }}</div>
                  <div>Other Amt : {{ num(d.otherAmount) }}</div>
                  <div>Total Inv. Amt : {{ num(d.totalInvoiceAmount) }}</div>
                </div>
              </div>

              <div class="ewbp-sec">
                <div class="ewbp-sec-title">4. Transportation Details</div>
                <div class="ewbp-trans">
                  <div>Transporter ID &amp; Name : <strong>{{ transporter(d) }}</strong></div>
                  <div>Transporter Doc. No &amp; Date : <strong>{{ transDoc(d) }}</strong></div>
                </div>
              </div>

              <div class="ewbp-sec">
                <div class="ewbp-sec-title">5. Vehicle Details</div>
                <table class="ewbp-veh">
                  <tr>
                    <th>Mode</th>
                    <th>Vehicle / Trans Doc No &amp; Dt</th>
                    <th>From</th>
                    <th>Entered Date</th>
                    <th>Entered By</th>
                    <th>CEWB No (If any)</th>
                    <th>Multi Veh.Info (If any)</th>
                  </tr>
                  <tr>
                    <td>{{ d.transMode || '-' }}</td>
                    <td>{{ d.vehicleNo || transDoc(d) }}</td>
                    <td>{{ d.sellerPlace || '-' }}</td>
                    <td>{{ dateTime(d.ewbDate) }}</td>
                    <td>{{ d.sellerGstin }}</td>
                    <td>-</td>
                    <td>-</td>
                  </tr>
                </table>
              </div>

              <ng-container *ngTemplateOutlet="barcodeTpl" />
            }
          </div>
        </div>
      </div>

      <ng-template #barcodeTpl>
        @if (bars().length) {
          <div class="ewbp-barcode">
            <svg xmlns="http://www.w3.org/2000/svg" [attr.viewBox]="'0 0 ' + barWidth() + ' 50'" [attr.width]="barWidth() * 1.6" height="50" preserveAspectRatio="none">
              @for (b of bars(); track $index) {
                <rect [attr.x]="b.x" y="0" [attr.width]="b.w" height="50" fill="#000" />
              }
            </svg>
            <div>{{ d.ewbNo }}</div>
          </div>
        }
      </ng-template>
    }
  </div>
</div>
`
})
export class InventoryEWayBillPrintComponent implements OnInit {
  private readonly transactions = inject(InventoryTransactionsService);
  private readonly destroyRef = inject(DestroyRef);

  @Input({ required: true }) invoiceId!: number;
  @Input() invoiceNo = '';
  @Input() mode: EWayBillPrintMode = 'slip';
  @Output() closed = new EventEmitter<void>();

  @ViewChild('sheet') sheetRef?: ElementRef<HTMLElement>;

  readonly data = signal<EWayBillPrint | null>(null);
  readonly loading = signal(true);
  readonly error = signal('');
  readonly qrSrc = signal('');
  readonly ready = signal(false);
  readonly bars = signal<{ x: number; w: number }[]>([]);
  readonly barWidth = signal(0);

  ngOnInit(): void {
    this.transactions.getEWayBillPrint(this.invoiceId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: res => {
          const d = res.data ?? null;
          this.data.set(d);
          this.loading.set(false);
          if (!d) { this.error.set(res.message || 'E-way bill not found.'); return; }
          this.buildBarcode(d.ewbNo || '');
          this.buildQr(d);
        },
        error: err => {
          this.loading.set(false);
          this.error.set(err?.error?.message || 'Unable to load the e-way bill.');
        }
      });
  }

  close(): void {
    this.closed.emit();
  }

  /** Prints only the e-way bill: its HTML + the same stylesheet in a new window. */
  print(): void {
    const sheet = this.sheetRef?.nativeElement;
    if (!sheet) return;
    const win = window.open('', '_blank', 'width=1000,height=900');
    if (!win) {
      this.error.set('Allow pop-ups for this site to print the e-way bill.');
      return;
    }
    const title = `E-Way Bill ${this.data()?.ewbNo ?? ''}`.replace(/[<>&"]/g, '');
    win.document.open();
    win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>`
      + `<style>body{margin:12px;background:#fff}${EWAYBILL_PRINT_CSS}</style></head>`
      + `<body>${sheet.innerHTML}</body></html>`);
    win.document.close();
    const run = () => { win.focus(); win.print(); };
    if (win.document.readyState === 'complete') setTimeout(run, 300);
    else win.addEventListener('load', () => setTimeout(run, 300));
  }

  /** QR as on the portal's e-way bill: EWB no / generator GSTIN / generated date-time. */
  private buildQr(d: EWayBillPrint): void {
    if (this.mode !== 'detailed' || !d.ewbNo) { this.ready.set(true); return; }
    const text = `${d.ewbNo}/${d.sellerGstin ?? ''}/${this.dateTime(d.ewbDate, true)}`;
    toDataURL(text, { errorCorrectionLevel: 'M', margin: 1, width: 260 })
      .then(url => this.qrSrc.set(url))
      .catch(() => this.qrSrc.set(''))
      .finally(() => this.ready.set(true));
  }

  /** Code 128 of the EWB number: set C (digit pairs) for an even run of digits, else set B. */
  private buildBarcode(value: string): void {
    const text = value.trim();
    if (!text) return;
    const codes: number[] = [];
    if (/^\d+$/.test(text) && text.length % 2 === 0) {
      codes.push(105);
      for (let i = 0; i < text.length; i += 2) codes.push(+text.substring(i, i + 2));
    } else {
      codes.push(104);
      for (const ch of text) {
        const c = ch.charCodeAt(0) - 32;
        if (c < 0 || c > 94) return;
        codes.push(c);
      }
    }
    const check = codes.reduce((sum, c, i) => sum + c * (i === 0 ? 1 : i), 0) % 103;
    codes.push(check, 106);

    const bars: { x: number; w: number }[] = [];
    let x = 10; // quiet zone
    for (const code of codes) {
      const widths = CODE128[code];
      for (let i = 0; i < widths.length; i++) {
        const w = +widths[i];
        if (i % 2 === 0) bars.push({ x, w });
        x += w;
      }
    }
    this.bars.set(bars);
    this.barWidth.set(x + 10);
  }

  // ── Formatting ─────────────────────────────────────────────────────────────

  /** 172630322271 → 1726 3032 2271 */
  ewbNo(value: string | null): string {
    return value ? value.replace(/(\d{4})(?=\d)/g, '$1 ') : '-';
  }

  /** 2026-11-30T18:28:00 → 30/11/2026 06:28 PM (with seconds for the QR text). */
  dateTime(value: string | null, seconds = false): string {
    if (!value) return '-';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return value;
    const p = (n: number) => String(n).padStart(2, '0');
    const h = d.getHours() % 12 || 12;
    const time = `${p(h)}:${p(d.getMinutes())}${seconds ? ':' + p(d.getSeconds()) : ''} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
    return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${time}`;
  }

  /** 2026-11-30 → 30/11/2026 */
  date(value: string | null): string {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || '');
    return m ? `${m[3]}/${m[2]}/${m[1]}` : (value || '-');
  }

  validFrom(d: EWayBillPrint): string {
    const km = `[${d.distanceKm ?? 0}Kms]`;
    return d.vehicleNo || d.transMode !== 'Road'
      ? `${this.dateTime(d.ewbDate)} ${km}`
      : `Not Valid for Movement as Part B is not entered ${km}`;
  }

  /** Kadapa,ANDHRA PRADESH-516002 */
  place(place: string | null, state: string | null, pin: string | null): string {
    const text = [place, this.upper(state)].map(s => (s || '').trim()).filter(Boolean).join(',');
    return pin ? `${text}-${pin}` : (text || '-');
  }

  /** Street, City, STATE - PIN (empty parts skipped, no repeats). */
  address(street: string | null, place: string | null, state: string | null, pin: string | null): string {
    const parts = [street, place, this.upper(state)]
      .map(s => (s || '').trim())
      .filter((s, i, all) => s && all.indexOf(s) === i);
    const text = parts.join(', ');
    return pin && !text.includes(pin) ? `${text} - ${pin}` : (text || '-');
  }

  /** First HSN with its description, and how many more lines: "482010 - SURETY FORM( +8 )". */
  hsnSummary(items: EWayBillPrintItem[]): string {
    if (!items.length) return '-';
    const first = `${items[0].hsnCode ?? ''} - ${items[0].productName ?? ''}`;
    return items.length > 1 ? `${first}( +${items.length - 1} )` : first;
  }

  transporter(d: EWayBillPrint): string {
    const parts = [d.transporterId, d.transporterName].filter(Boolean);
    return parts.length ? parts.join(' & ') : '-';
  }

  transDoc(d: EWayBillPrint): string {
    return d.transDocNo ? `${d.transDocNo} & ${this.date(d.transDocDate)}` : '-';
  }

  /** C+S+I+Cess+Cess Non.Advol, e.g. 9+9+0+0+0 */
  rates(i: EWayBillPrintItem): string {
    return [i.cgstRate, i.sgstRate, i.igstRate, i.cessRate, i.cessNonAdvolRate]
      .map(r => String(+Number(r ?? 0).toFixed(3))).join('+');
  }

  qty(value: number): string {
    return Number(value ?? 0).toFixed(3);
  }

  num(value: number | null | undefined): string {
    return Number(value ?? 0).toFixed(2);
  }

  upper(value: string | null): string {
    return (value || '').trim().toUpperCase();
  }
}
