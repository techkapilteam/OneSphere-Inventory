import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { catchError, map, Observable, throwError } from 'rxjs';
import { CommonService } from '../../../core/services/Common/common.service';
import {
  InventoryReportApiResponse,
  InventoryReportDefinition,
  InventoryReportFilterValue,
  InventoryReportFilters,
  InventoryReportRow
} from './inventory-report.models';

// Backs GET /api/reports/stock-valuation-comparison
// (inventory.sp_get_stock_valuation_comparison, 151_stock_valuation_
// comparison_report.sql) -- a read-only, per-product "what would each
// valuation method say" comparison. Doesn't fit InventoryReportRow's flat
// table shape, so it's a dedicated response type rather than reusing the
// generic report models.
export interface StockValuationCostLayer {
  id: number;
  receivedAt: string;
  receivedQty: number;
  remainingQty: number;
  unitCost: number;
  sourceDocType: string | null;
  sourceDocId: number | null;
}

export interface StockValuationMethodResult {
  costConsumed: number;
  avgRate: number;
  remainingQty: number;
  remainingValue: number;
  shortfallQty: number;
}

export interface StockValuationComparison {
  productId: number;
  productCode: string;
  productName: string;
  valuationMethod: string;
  uom: string | null;
  currentCostPrice: number;
  hypotheticalQty: number;
  totalRemainingQty: number;
  totalRemainingValue: number;
  layers: StockValuationCostLayer[];
  fifo: StockValuationMethodResult;
  lifo: StockValuationMethodResult;
  weightedAverage: StockValuationMethodResult;
}

// Backs GET /api/reports/mis-report (inventory.sp_get_mis_report,
// 153_mis_report.sql) -- Admin-only (screen code INV_R_MIS). Combined
// company-wide snapshot + per-segment breakdown, doesn't fit InventoryReportRow's
// flat table shape either, so it gets its own response type same as
// StockValuationComparison above.
export interface MisReportAgeingBucket {
  bucket: string;
  amount: number;
}

export interface MisReportTopProduct {
  productName: string;
  amount: number;
  qty: number;
}

export interface MisReportCompanyWide {
  sales: number;
  purchases: number;
  stockValue: number;
  payables: number;
  receivables: number;
  payablesAgeing: MisReportAgeingBucket[];
  receivablesAgeing: MisReportAgeingBucket[];
  topSellingProducts: MisReportTopProduct[];
}

export interface MisReportSegment {
  segmentId: number | null;
  segmentName: string | null;
  sales: number;
  purchases: number;
  payables: number;
  receivables: number;
}

export interface MisReport {
  financialYear: string;
  dateFrom: string;
  dateTo: string;
  companyWide: MisReportCompanyWide;
  segments: MisReportSegment[];
}

// Backs GET /api/reports/profit-loss (inventory.sp_get_profit_loss_report,
// 311_profit_loss_report.sql). Two-sided Trading + P&L / Balance Sheet built
// from accounts total transactions -- not the flat report-page table shape.
export type ProfitLossReportType = 'IE' | 'AL';
export type ProfitLossSection = 'TRADING_EXP' | 'TRADING_INC' | 'PL_EXP' | 'PL_INC' | 'LIAB' | 'ASSET';

export interface ProfitLossColumn {
  key: string;
  label: string;
  fromDate: string | null;
  toDate: string;
}

export interface ProfitLossLine {
  section: ProfitLossSection;
  groupName: string;
  /** Schedule TB sub group (chart subgroupname); '' when the ledger has none. */
  subGroupName?: string;
  head: string;
  sort: number;
  amounts: Record<string, number>;
}

export interface ProfitLossReport {
  reportType: ProfitLossReportType;
  columns: ProfitLossColumn[];
  lines: ProfitLossLine[];
  unmapped: Array<{ head: string; amount: number }>;
  message: string;
}

// Backs GET /api/reports/movement-assets-liabilities: change during each month
// of every balance-sheet head (P&L 311 AL balances month end vs previous month
// end) + INCREASE/(DECREASE) IN CLOSING STOCK (Stock Summary value).
// Liabilities credit-positive, assets debit-positive; Net Profit = Assets - Liabilities.
export interface MovementALLine {
  section: 'LIAB' | 'ASSET';
  head: string;
  amounts: Record<string, number>;
}

export interface MovementALReport {
  columns: ProfitLossColumn[];
  lines: MovementALLine[];
  totals: {
    liabilities: Record<string, number>;
    assets: Record<string, number>;
    netProfit: Record<string, number>;
  };
  unmapped: string[];
}

// Backs GET /api/reports/ageing-analysis (inventory.sp_get_ageing_analysis_report,
// 312_ageing_analysis_report.sql): the open bills (FIFO) of every party ledger
// under SUNDRY DEBITORS (customer) / SUNDRY CREDITORS (vendor) as on a date,
// each already put into one of the company's ageing slabs. Grand Total = Trial
// Balance. The age columns come from the procedure, not from the screen.
export type AgeingPartyType = 'customer' | 'vendor';

export interface AgeingColumn {
  index: number;
  label: string;
  fromDays: number;
  toDays: number | null;
}

export interface AgeingAnalysisRow {
  /** Party ledger id. */
  accountId: number;
  party: string;
  /** Transaction (voucher / invoice) no. of the open bill. */
  invoiceNo: string;
  invoiceDate: string | null;
  ageDays: number;
  /** Open amount on the head's normal side; negative = advance. */
  dueAmount: number;
  /** Index into AgeingAnalysisReport.columns. */
  bucket: number;
}

export interface AgeingAnalysisReport {
  partyType: AgeingPartyType;
  asOnDate: string;
  columns: AgeingColumn[];
  totals: number[];
  dueAmount: number;
  rows: AgeingAnalysisRow[];
  message: string;
}

// Backs GET /api/reports/productwise-ageing (inventory.sp_get_productwise_ageing_report,
// 314_productwise_ageing_report.sql): each product's closing stock as on a date
// (= Stock Summary qty / value) split into the company's ageing slabs by the
// date of the inwards still in hand (FIFO). qty / value are per column.
export interface ProductwiseAgeingRow {
  productId: number;
  productCode: string;
  product: string;
  category: string;
  uom: string;
  closingQty: number;
  stockValue: number;
  qty: number[];
  value: number[];
}

export interface ProductwiseAgeingReport {
  asOnDate: string;
  columns: AgeingColumn[];
  totals: number[];
  stockValue: number;
  closingQty: number;
  excludedCount: number;
  excludedValue: number;
  rows: ProductwiseAgeingRow[];
  message: string;
}

// Backs GET /api/reports/purchase-invoice-register (inventory.sp_get_purchase_invoice_register,
// 320_purchase_report_line_items.sql): purchase invoices dated fromDate..toDate,
// each with its lines, plus a per-GST-rate summary (purchases / cancels /
// returns / net). Line totals + otherCharges - otherDeductions = netAmount.
export interface PurchaseReportItem {
  sno: number;
  product: string;
  variant: string | null;
  qty: number;
  price: number;
  /** qty x price, before the line discount (ex-GST). */
  amount: number;
  /** Line discount amount. */
  deduction: number;
  taxableAmount: number;
  cgstRate: number;
  sgstRate: number;
  igstRate: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
}

export interface PurchaseReportInvoice {
  invoiceDate: string | null;
  invoiceNo: string;
  supplier: string;
  supplierInvoiceNo: string | null;
  supplierInvoiceDate: string | null;
  vendorGstin: string;
  taxableAmount: number;
  cgst: number;
  sgst: number;
  igst: number;
  /** Transport charges + positive round off. */
  otherCharges: number;
  /** Negative round off. */
  otherDeductions: number;
  transportCharges: number;
  roundOff: number;
  netAmount: number;
  status: string;
  items: PurchaseReportItem[];
}

/** Posted purchase return in the period (320 summary.returns[], 2026-12-02). */
export interface PurchaseReportReturn {
  returnDate: string | null;
  returnNo: string;
  /** Original PI number. */
  invoiceNo: string | null;
  supplier: string;
  vendorGstin: string;
  status: string;
  roundOff: number;
  otherCharges: number;
  otherDeductions: number;
  totalAmount: number;
  items: PurchaseReportItem[];
}

export interface PurchaseReportTaxRow {
  gstRate: number;
  cgstRate: number;
  sgstRate: number;
  igstRate: number;
  purchase: number; purchaseCgst: number; purchaseSgst: number; purchaseIgst: number;
  cancel: number; cancelCgst: number; cancelSgst: number; cancelIgst: number;
  returns: number; returnCgst: number; returnSgst: number; returnIgst: number;
  net: number; netCgst: number; netSgst: number; netIgst: number;
}

export interface PurchaseReport {
  invoices: PurchaseReportInvoice[];
  taxSummary: PurchaseReportTaxRow[];
}

// Backs GET /api/reports/gst-report (inventory.sp_get_gst_report, 323_gst_report.sql):
// one line per invoice / return item in the client's GST format.
export type GstReportType = 'SI' | 'PI' | 'CR';

export interface GstReportLine {
  /** SALE INVOICE | PURCHASE INVOICE | SALE INVOICE CANCEL | SALES RETURN | PURCHASE INVOICE CANCEL | PURCHASE RETURN */
  section: string;
  partyName: string;
  partyGstin: string;
  stateName: string;
  invoiceNo: string;
  /** Vendor bill no (purchase), original invoice no (returns). */
  refNo: string;
  invoiceDate: string | null;
  /** Cancel/Return: date a cancelled invoice was cancelled (null otherwise). */
  cancelDate: string | null;
  /** Cancel/Return: date of a sales / purchase return (null otherwise). */
  returnDate: string | null;
  invoiceValue: number;
  hsnCode: string;
  description: string;
  rate: number;
  taxableValue: number;
  cgst: number;
  sgst: number;
  igst: number;
  cess: number;
}

@Injectable({
  providedIn: 'root'
})
export class InventoryReportsService {
  constructor(private readonly commonService: CommonService) { }
  private readonly http = inject(HttpClient);

  getStockValuationComparison(productId: number, hypotheticalQty: number): Observable<StockValuationComparison> {
    const params = new HttpParams()
      .set('productId', String(productId))
      .set('hypotheticalQty', String(hypotheticalQty));

    return this.commonService.getAPI('/reports/stock-valuation-comparison', params, 'YES').pipe(
      map((response: { data?: StockValuationComparison }) => {
        if (!response?.data) throw new Error('No data returned for stock valuation comparison.');
        return response.data;
      }),
      catchError(error => throwError(() => error))
    );
  }

  getMisReport(dateFrom?: string, dateTo?: string): Observable<MisReport> {
    let params = new HttpParams();
    if (dateFrom) params = params.set('dateFrom', dateFrom);
    if (dateTo) params = params.set('dateTo', dateTo);

    return this.commonService.getAPI('/reports/mis-report', params, 'YES').pipe(
      map((response: { data?: MisReport }) => {
        if (!response?.data) throw new Error('No data returned for MIS report.');
        return response.data;
      }),
      catchError(error => throwError(() => error))
    );
  }

  getProfitLoss(reportType: ProfitLossReportType, fromDate: Date, toDate: Date, branchId?: number | null): Observable<ProfitLossReport> {
    let params = new HttpParams()
      .set('reportType', reportType)
      .set('fromDate', this.toDateParam(fromDate))
      .set('toDate', this.toDateParam(toDate));
    if (branchId) params = params.set('branchId', String(branchId));

    return this.commonService.getAPI('/reports/profit-loss', params, 'YES').pipe(
      map((response: { message?: string; data?: ProfitLossLine[]; summary?: { reportType?: ProfitLossReportType; columns?: ProfitLossColumn[]; unmapped?: Array<{ head: string; amount: number }> } }) => ({
        reportType: response?.summary?.reportType ?? reportType,
        columns: response?.summary?.columns ?? [],
        lines: Array.isArray(response?.data) ? response.data : [],
        unmapped: response?.summary?.unmapped ?? [],
        message: String(response?.message ?? '')
      })),
      catchError(error => throwError(() => error))
    );
  }

  /** One column per month fromDate..toDate (newest first, clipped to the dates). */
  getMovementAssetsLiabilities(fromDate: Date, toDate: Date, branchId?: number | null): Observable<MovementALReport> {
    let params = new HttpParams()
      .set('fromDate', this.toDateParam(fromDate))
      .set('toDate', this.toDateParam(toDate));
    if (branchId) params = params.set('branchId', String(branchId));

    return this.commonService.getAPI('/reports/movement-assets-liabilities', params, 'YES').pipe(
      map((response: any) => ({
        columns: response?.summary?.columns ?? [],
        lines: Array.isArray(response?.data) ? response.data : [],
        totals: {
          liabilities: response?.summary?.totals?.liabilities ?? {},
          assets: response?.summary?.totals?.assets ?? {},
          netProfit: response?.summary?.totals?.netProfit ?? {}
        },
        unmapped: Array.isArray(response?.summary?.unmapped) ? response.summary.unmapped : []
      })),
      catchError(error => throwError(() => error))
    );
  }

  getAgeingAnalysis(asOnDate: Date, partyType: AgeingPartyType, branchId?: number | null): Observable<AgeingAnalysisReport> {
    let params = new HttpParams()
      .set('toDate', this.toDateParam(asOnDate))
      .set('partyType', partyType);
    if (branchId) params = params.set('branchId', String(branchId));

    return this.commonService.getAPI('/reports/ageing-analysis', params, 'YES').pipe(
      map((response: { message?: string; data?: AgeingAnalysisRow[]; summary?: { asOnDate?: string; partyType?: AgeingPartyType; columns?: AgeingColumn[]; totals?: number[]; dueAmount?: number } }) => ({
        partyType: response?.summary?.partyType ?? partyType,
        asOnDate: response?.summary?.asOnDate ?? this.toDateParam(asOnDate),
        columns: response?.summary?.columns ?? [],
        totals: (response?.summary?.totals ?? []).map(Number),
        dueAmount: Number(response?.summary?.dueAmount ?? 0),
        rows: Array.isArray(response?.data) ? response.data : [],
        message: String(response?.message ?? '')
      })),
      catchError(error => throwError(() => error))
    );
  }

  /** productIds empty = All products. */
  getProductwiseAgeing(asOnDate: Date, productIds: number[] = [], branchId?: number | null): Observable<ProductwiseAgeingReport> {
    let params = new HttpParams().set('toDate', this.toDateParam(asOnDate));
    const ids = productIds.filter(id => id > 0);
    if (ids.length) params = params.set('productIds', ids.join(','));
    if (branchId) params = params.set('branchId', String(branchId));

    type Summary = { asOnDate?: string; columns?: AgeingColumn[]; totals?: number[]; stockValue?: number; closingQty?: number; excludedCount?: number; excludedValue?: number };
    return this.commonService.getAPI('/reports/productwise-ageing', params, 'YES').pipe(
      map((response: { message?: string; data?: ProductwiseAgeingRow[]; summary?: Summary }) => ({
        asOnDate: response?.summary?.asOnDate ?? this.toDateParam(asOnDate),
        columns: response?.summary?.columns ?? [],
        totals: (response?.summary?.totals ?? []).map(Number),
        stockValue: Number(response?.summary?.stockValue ?? 0),
        closingQty: Number(response?.summary?.closingQty ?? 0),
        excludedCount: Number(response?.summary?.excludedCount ?? 0),
        excludedValue: Number(response?.summary?.excludedValue ?? 0),
        rows: (Array.isArray(response?.data) ? response.data : []).map(r => ({
          ...r,
          closingQty: Number(r.closingQty) || 0,
          stockValue: Number(r.stockValue) || 0,
          qty: (r.qty ?? []).map(Number),
          value: (r.value ?? []).map(Number)
        })),
        message: String(response?.message ?? '')
      })),
      catchError(error => throwError(() => error))
    );
  }
  contextDefaults(): InventoryReportFilters {
    return {
      companyId: this.commonService.getCompanyCode(),
      branchId: this.commonService.getBranchCode(),
      createdBy: String(this.commonService.getCreatedBy() ?? ''),
      financialYear: this.currentFinancialYear()
    };
  }

  getReport(
    report: InventoryReportDefinition,
    filters: InventoryReportFilters,
    page: number,
    pageSize: number
  ): Observable<InventoryReportApiResponse> {
    const params = this.buildParams(filters, page, pageSize);

    // commonService.getAPI() prepends sessionStorage['apiURL'], which already
    // ends in "/api" — a leading "/api/" here doubled the path to
    // "/api/api/reports/...", 404ing every report regardless of backend.
    return this.commonService
      .getAPI(`/reports/${report.endpoint}`, params, 'YES')
      .pipe(
        map(response => this.normalizeResponse(response)),
        // Purchase Invoice Register: newest invoice first, as before 320 (320 lists oldest
        // first for the separate Purchase Invoice screen).
        map(response => report.key === 'purchaseInvoiceRegister'
          ? { ...response, data: [...response.data].reverse() }
          : response),
        catchError(error => throwError(() => error))
      );
  }

  /** Purchase Invoice screen (client "Purchase Report" format, 320): the
   *  invoices with their items[] (oldest first) and the GST-rate summary.
   *  Location = the login company / branch (API EffectiveReportLocation). */
  getPurchaseInvoiceReport(fromDate: Date, toDate: Date): Observable<PurchaseReport> {
    const params = new HttpParams()
      .set('fromDate', this.toDateParam(fromDate))
      .set('toDate', this.toDateParam(toDate));

    return this.commonService.getAPI('/reports/purchase-invoice-register', params, 'YES').pipe(
      map((response: { data?: PurchaseReportInvoice[]; summary?: { taxSummary?: PurchaseReportTaxRow[] } }) => ({
        invoices: (Array.isArray(response?.data) ? response.data : []).map(inv => ({
          ...inv,
          items: Array.isArray(inv?.items) ? inv.items : []
        })),
        taxSummary: Array.isArray(response?.summary?.taxSummary) ? response.summary!.taxSummary! : []
      })),
      catchError(error => throwError(() => error))
    );
  }

  /** GST Report (GET /api/reports/gst-report, 323_gst_report.sql): item-wise GST
   *  lines. reportType SI = Sale Invoice, PI = Purchase Invoice, CR = Cancel/Return.
   *  Location = login company / branch (API EffectiveReportLocation). */
  getGstReport(reportType: GstReportType, fromDate: Date, toDate: Date): Observable<GstReportLine[]> {
    const params = new HttpParams()
      .set('reportType', reportType)
      .set('fromDate', this.toDateParam(fromDate))
      .set('toDate', this.toDateParam(toDate));

    return this.commonService.getAPI('/reports/gst-report', params, 'YES').pipe(
      map((response: { data?: GstReportLine[] }) => Array.isArray(response?.data) ? response.data : []),
      catchError(error => throwError(() => error))
    );
  }

  private buildParams(filters: InventoryReportFilters, page: number, pageSize: number): HttpParams {
    const contextParams: Record<string, string> = {
      globalSchema: this.commonService.getschemaname(),
      branchSchema: this.commonService.getbranchname(),
      userId: this.storageValue('userId'),
      roleId: this.storageValue('roleId'),
      page: String(page),
      pageSize: String(pageSize)
    };

    let params = new HttpParams();

    Object.entries({ ...contextParams, ...filters }).forEach(([key, value]) => {
      const normalizedValue = this.paramValue(value);
      if (normalizedValue && normalizedValue !== 'All') {
        params = params.set(key, normalizedValue);
      }
    });

    return params;
  }

  private paramValue(value: InventoryReportFilterValue): string {
    if (Array.isArray(value)) {
      return value
        .map(item => String(item ?? '').trim())
        .filter(item => item && item !== 'All')
        .join(',');
    }

    if (value instanceof Date) {
      return this.toDateParam(value);
    }

    return String(value ?? '').trim();
  }

  private normalizeResponse(response: unknown): InventoryReportApiResponse {
    if (Array.isArray(response)) {
      return {
        success: true,
        message: '',
        data: response as InventoryReportRow[],
        summary: {},
        totalRecords: response.length
      };
    }

    const value = (response ?? {}) as Partial<InventoryReportApiResponse> & {
      totalrecords?: number;
      total?: number;
      rows?: InventoryReportRow[];
    };

    const data = Array.isArray(value.data)
      ? value.data
      : Array.isArray(value.rows)
        ? value.rows
        : [];

    return {
      success: value.success !== false,
      message: String(value.message ?? ''),
      data,
      summary: (value.summary ?? {}) as Record<string, string | number>,
      totalRecords: Number(value.totalRecords ?? value.totalrecords ?? value.total ?? data.length)
    };
  }

  private storageValue(key: string): string {
    if (typeof window === 'undefined') return '';
    return window.sessionStorage.getItem(key) ?? '';
  }

  private currentFinancialYear(): string {
    const today = new Date();
    const startYear = today.getMonth() >= 3 ? today.getFullYear() : today.getFullYear() - 1;
    return `${startYear}-${startYear + 1}`;
  }

  private toDateParam(value: Date): string {
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${value.getFullYear()}-${month}-${day}`;
  }


  // Profit & Loss Crystal Report API - no longer used. The report now renders as
  // HTML from getProfitLoss() above, and PDF / Print / Excel come from that HTML grid.
  // profitLossReport(fromdate: string, todate: string, companyname: string, grouptype: string, reporttype: string, exporttype: string, branchname: string) {
  //   debugger;
  //   let params = new HttpParams()
  //     .set('pFromdate', fromdate)
  //     .set('pTodate', todate)
  //     .set('pcompanyname', companyname)
  //     .set('groupType', grouptype)
  //     .set('reportType', reporttype)
  //     .set('exporttype', exporttype)
  //     .set('pbranchname', branchname);
  //   let url = 'https://gstglobal.kapilit.com/api/CentralSuppliances/Central/GetGlobalProfitLossMonthWiseReport';
  //   return this.http.get<string[]>(url, { params: params });
  // }
}
