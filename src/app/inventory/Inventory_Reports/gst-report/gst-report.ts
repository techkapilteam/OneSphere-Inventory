import { CommonModule, formatDate } from '@angular/common';
import { Component, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { NgSelectModule } from '@ng-select/ng-select';
import { DatePickerModule } from 'primeng/datepicker';

import { InventoryExportDocument, InventoryExportService } from '../../Inventory_Shared/inventory-export.service';
import { StatCardComponent } from '../../Inventory_Shared/stat-card/stat-card.component';
import { InventoryReportPageComponent } from '../report-page/inventory-report-page';
import { GST_REPORT_TYPES, InventoryReportColumn, InventoryReportRow } from '../shared/inventory-report.models';
import { GST_REPORT } from '../shared/inventory-report.registry';
import { GstReportType, InventoryReportsService } from '../shared/inventory-reports.service';

// GST Report (user 2026-11-30).
// Same screen as every inventory report: it extends the shared report page and uses
// its template (filters in the header, Generate / Reset, search, column chooser,
// Excel / PDF / Print, paging, footer totals) - a flat grid, no heading rows.
// Filters: From Date, To Date, Type (Sale Invoice / Purchase Invoice / Cancel/Return).
// Data: GET /api/reports/gst-report (323_gst_report.sql), one row per item line in the
// client's GST format: Receiver Name | Recipient GST No | State Name | Invoice Number |
// Invoice date | Invoice Value | HSN Code | Description | Rate | Taxable Value | CGST |
// SGST | IGST | CESS. Purchase Invoice relabels the party columns to Supplier;
// Cancel/Return shows a Type column (Sale Invoice Cancel / Sales Return / ...) plus
// Cancel Date (cancelled invoices) and Return Date (returns) - user 2026-11-30.

@Component({
  selector: 'app-inventory-gst-report',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule, NgSelectModule, DatePickerModule, StatCardComponent],
  templateUrl: '../report-page/inventory-report-page.html'
})
export class InventoryGstReportComponent extends InventoryReportPageComponent implements OnInit {
  // Own name: the parent's injected service is private.
  private readonly gstReportsService = inject(InventoryReportsService);
  private readonly gstExportService = inject(InventoryExportService);

  override ngOnInit(): void {
    this.setReport(GST_REPORT);
    this.generateReport(false);
  }

  override generateReport(resetPage = true): void {
    if (resetPage) this.page.set(1);

    const from = this.filterDateValue('fromDate');
    const to = this.filterDateValue('toDate');
    if (!from || !to) {
      this.errorMessage.set('Please select From Date and To Date.');
      return;
    }
    if (from > to) {
      this.errorMessage.set('From Date cannot be after To Date.');
      return;
    }

    const typeLabel = String(this.filterTextValue('reportType') || 'Sale Invoice');
    const type: GstReportType = GST_REPORT_TYPES[typeLabel] ?? 'SI';

    this.loading.set(true);
    this.errorMessage.set('');
    this.infoMessage.set('');

    this.gstReportsService.getGstReport(type, from, to).subscribe({
      next: lines => {
        const rows: InventoryReportRow[] = lines.map(line => ({
          ...line,
          sectionLabel: this.titleCase(line.section)
        }));
        this.applyTypeColumns(type, typeLabel);
        this.rows.set(rows);
        this.summary.set({});
        this.totalRecords.set(rows.length);
        this.loadedFromApi.set(true);
        this.infoMessage.set('Report generated from API data.');
        this.loading.set(false);
      },
      error: () => {
        this.rows.set([]);
        this.summary.set({});
        this.totalRecords.set(0);
        this.loadedFromApi.set(false);
        this.infoMessage.set('');
        this.errorMessage.set("We couldn't load this report right now. Please try again in a moment.");
        this.loading.set(false);
      }
    });
  }

  /** Column heads follow the Type; the Type column shows only for Cancel/Return. */
  private applyTypeColumns(type: GstReportType, typeLabel: string): void {
    const party = type === 'SI' ? 'Receiver' : type === 'PI' ? 'Supplier' : 'Party';
    const labels: Record<string, string> = {
      partyName: `${party} Name`,
      partyGstin: type === 'SI' ? 'Recipient GST No' : type === 'PI' ? 'Supplier GST No' : 'GST No',
      invoiceNo: type === 'CR' ? 'Document Number' : 'Invoice Number',
      invoiceDate: type === 'CR' ? 'Document date' : 'Invoice date',
      invoiceValue: type === 'CR' ? 'Document Value' : 'Invoice Value',
      // Previous: refNo: type === 'PI' ? 'Vendor Inv No' : 'Ref No'
      refNo: type === 'PI' ? 'Vendor Invoice Number' : 'Ref No'
    };
    this.report.update(def => ({
      ...def,
      title: `GST Report - ${typeLabel}`,
      columns: def.columns.map((column: InventoryReportColumn) =>
        labels[column.key] ? { ...column, label: labels[column.key] } : column)
    }));
    // Type, Cancel Date and Return Date only for Cancel/Return.
    const crOnly = ['sectionLabel', 'cancelDate', 'returnDate'];
    // Vendor Invoice Number (refNo = vendor_invoice_no) only for Purchase Invoice,
    // beside Invoice Number - column order comes from the registry (user 2026-12-18).
    this.visibleColumnKeys.update(keys => {
      const others = keys.filter(key => !crOnly.includes(key) && key !== 'refNo');
      if (type === 'CR') return [...crOnly, ...others];
      return type === 'PI' ? [...others, 'refNo'] : others;
    });
  }

  // ------------------------------------------------------- Cancel/Return PDF

  // Sale Invoice / Purchase Invoice keep the page's generic PDF (user: "good").
  // Cancel/Return has 17-19 columns, which the generic 8pt auto-width PDF broke
  // mid-word (names, GSTIN, dates, amounts). Its PDF / Print use the tax-grid
  // layout instead (user 2026-11-30).
  override exportPdf(): void {
    const doc = this.isCancelReturn() ? this.cancelReturnPdfDocument() : null;
    if (doc) this.gstExportService.pdf(doc, 'Pdf');
    else super.exportPdf();
  }

  override printReport(): void {
    const doc = this.isCancelReturn() ? this.cancelReturnPdfDocument() : null;
    if (doc) this.gstExportService.pdf(doc, 'Print');
    else super.printReport();
  }

  private isCancelReturn(): boolean {
    return this.visibleColumnKeys().includes('sectionLabel');
  }

  /** Fixed widths (mm) so GST No, State, numbers, dates and amounts stay on one line;
   *  only Party Name and Description wrap (at spaces). */
  // Previous (6.5pt): sectionLabel 14, partyGstin 24, stateName 16, invoiceNo 20, dates 16,
  // invoiceValue 16, hsnCode 13, rate 8, taxableValue 16, cgst/sgst/igst 13, cess 9.
  // Now sized for 7.5pt body / 8pt bold headings (user 2026-11-30: "somewhat big").
  private static readonly CR_PDF_WIDTHS: Record<string, number> = {
    sectionLabel: 14, partyGstin: 26, stateName: 18, invoiceNo: 22, invoiceDate: 17,
    cancelDate: 17, returnDate: 17, invoiceValue: 16, hsnCode: 14, rate: 10,
    taxableValue: 16, cgst: 13, sgst: 13, igst: 13, cess: 11, refNo: 22
  };

  private cancelReturnPdfDocument(): InventoryExportDocument | null {
    const rows = this.sortedRows();
    if (!rows.length) return null;

    // Cancel Date / Return Date only when some row has one (a period with only
    // returns prints no empty Cancel Date column).
    const columns = this.visibleColumns().filter(column =>
      !['cancelDate', 'returnDate'].includes(column.key) || rows.some(row => !!row[column.key]));

    const n = (value: unknown) => Number(value) || 0;
    const amount = (value: unknown) => n(value).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const date = (value: unknown) => {
      if (!value) return '';
      const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
      const d = iso ? new Date(+iso[1], +iso[2] - 1, +iso[3]) : new Date(String(value));
      return isNaN(d.getTime()) ? String(value) : formatDate(d, 'dd-MMM-yyyy', 'en-US');
    };
    const cell = (row: InventoryReportRow, column: InventoryReportColumn): string => {
      const value = row[column.key];
      if (column.type === 'date') return date(value);
      if (column.type === 'currency') return amount(value);
      if (column.key === 'rate') return String(Math.round(n(value) * 100) / 100);
      return String(value ?? '');
    };

    // Previous: one totalRow ("Total" + Taxable, CGST, SGST, IGST, CESS).
    // User 2026-12-09: "Total" and "Grand Total" lines at the end, same as SI / PI
    // (Grand Total = Taxable + CGST + SGST + IGST + CESS under Document Value).
    const bodyRows = rows.map(row => columns.map(column => cell(row, column)));
    const totalLines = this.gstTotalLines(columns, rows);
    const totalIndexes = totalLines.map((_, index) => bodyRows.length + index);
    bodyRows.push(...totalLines);

    const pdfColumnWidths: Record<number, number> = {};
    columns.forEach((column, index) => {
      const width = InventoryGstReportComponent.CR_PDF_WIDTHS[column.key];
      if (width) pdfColumnWidths[index] = width;
    });

    const from = this.filterDateValue('fromDate');
    const to = this.filterDateValue('toDate');
    const day = (value: Date) => formatDate(value, 'dd-MMM-yyyy', 'en-US');
    const title = this.report().title;

    return {
      title,
      columns: columns.map(column => column.label),
      // Previous: columnGroups (ruled tax-grid layout) + 6.5pt head/body - its fixed
      // header height cut two-line headings ("Document Number", "Taxable Value").
      // Now the normal blue heading, like Sale Invoice / Purchase Invoice in this
      // report: the header row grows to fit, two-word headings wrap at the space.
      // Previous: rows: rows.map(row => columns.map(column => cell(row, column))), totalRow,
      rows: bodyRows,
      groupRowIndexes: totalIndexes,
      periodText: from && to ? `Between: ${day(from)} And ${day(to)}` : '',
      orientation: 'landscape',
      pdfHeadFontSize: 8,
      pdfBodyFontSize: 7.5,
      pdfColumnWidths,
      fileName: title
    };
  }

  private titleCase(value: string): string {
    return String(value ?? '').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
  }
}
