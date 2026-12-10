import { CommonModule, formatDate } from '@angular/common';
import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DatePickerModule } from 'primeng/datepicker';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';

import { InventoryExportDocument, InventoryExportService } from '../../Inventory_Shared/inventory-export.service';
import { InventoryReportsService, MovementALLine, MovementALReport } from '../shared/inventory-reports.service';

// Movement of Assets & Liabilities (old-system "MOVEMENT OF ASSETS &
// LIABILITIES REPORT"), GET /api/reports/movement-assets-liabilities.
// One column per month between From and To Date (As On Date = 1st April of
// that financial year .. the date): the change DURING the month of every
// balance-sheet head, Liabilities | Assets side by side, plus
// INCREASE/(DECREASE) IN CLOSING STOCK on the Assets side. Heads, sides and
// stock are the Profit & Loss report's (311), so Net Profit/(Loss)
// = Assets total - Liabilities total = that month's P&L net profit.
// Login company + branch.

interface SideCell {
  label: string;
  amounts: Record<string, number> | null;
}

interface GridRow {
  left: SideCell;
  right: SideCell;
  kind: 'line' | 'total' | 'net';
}

const EMPTY: SideCell = { label: '', amounts: null };

@Component({
  selector: 'app-movement-assets-liabilities-report',
  standalone: true,
  imports: [CommonModule, FormsModule, DatePickerModule],
  templateUrl: './movement-assets-liabilities-report.html',
  styleUrl: '../profit-loss/profit-loss-report.scss'
})
export class MovementAssetsLiabilitiesReportComponent {
  private readonly reportsService = inject(InventoryReportsService);
  private readonly exportService = inject(InventoryExportService);
  private readonly destroyRef = inject(DestroyRef);

  readonly reportTitle = 'MOVEMENT OF ASSETS & LIABILITIES REPORT';
  readonly todayDate = new Date();

  // Same filters as the Profit & Loss report: From / To Date, or As On Date
  // (= 1st April of that financial year .. the date). One column per month.
  isAsOn = false;
  private generatedAsOn = false;
  readonly fromDate = signal<Date>(this.defaultFrom());
  readonly toDate = signal<Date>(this.defaultTo());

  readonly report = signal<MovementALReport | null>(null);
  // Dates the shown report was generated with (headings use these, not the pickers).
  private readonly generatedFrom = signal<Date | null>(null);
  private readonly generatedTo = signal<Date | null>(null);
  readonly loading = signal(false);
  readonly errorMessage = signal('');

  readonly companyName = signal(this.readCompanyName());
  readonly branchName = signal(this.readBranchName());

  readonly columns = computed(() => this.report()?.columns ?? []);
  readonly hasData = computed(() => (this.report()?.lines.length ?? 0) > 0);
  readonly unmapped = computed(() => this.report()?.unmapped ?? []);
  readonly periodText = computed(() => {
    const from = this.generatedFrom();
    const to = this.generatedTo();
    if (!from || !to) return '';
    const d = (value: Date) => formatDate(value, 'dd-MMM-yyyy', 'en-US');
    return this.generatedAsOn ? `As on: ${d(to)}` : `Between: ${d(from)} And ${d(to)}`;
  });

  readonly rows = computed<GridRow[]>(() => {
    const report = this.report();
    if (!report) return [];
    const cell = (line?: MovementALLine): SideCell => line ? { label: line.head, amounts: line.amounts } : EMPTY;
    const liab = report.lines.filter(l => l.section === 'LIAB');
    const asset = report.lines.filter(l => l.section === 'ASSET');
    const rows: GridRow[] = Array.from({ length: Math.max(liab.length, asset.length) }, (_, i) => ({
      left: cell(liab[i]), right: cell(asset[i]), kind: 'line' as const
    }));
    rows.push({
      left: { label: 'Total', amounts: report.totals.liabilities },
      right: { label: 'Total', amounts: report.totals.assets },
      kind: 'total'
    });
    rows.push({ left: { label: 'Net Profit/(Loss)', amounts: report.totals.netProfit }, right: EMPTY, kind: 'net' });
    return rows;
  });

  constructor() {
    this.generate();
  }

  setFromDate(value: Date | null): void {
    if (value) this.fromDate.set(value);
  }

  setToDate(value: Date | null): void {
    if (value) this.toDate.set(value);
  }

  asOnChanged(event: Event): void {
    this.isAsOn = (event.target as HTMLInputElement).checked;
    this.report.set(null);
    this.errorMessage.set('');
  }

  generate(): void {
    // As On Date = the To Date box (previous: this.isAsOn ? this.fromDate() : this.toDate()).
    const to = this.toDate();
    const from = this.isAsOn ? this.financialYearStart(to) : this.fromDate();
    if (from > to) {
      this.errorMessage.set('From Date cannot be after To Date.');
      return;
    }
    const asOn = this.isAsOn;
    this.loading.set(true);
    this.errorMessage.set('');
    this.reportsService.getMovementAssetsLiabilities(from, to)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: result => {
          this.generatedFrom.set(from);
          this.generatedTo.set(to);
          this.generatedAsOn = asOn;
          this.report.set(result);
          this.loading.set(false);
        },
        error: () => {
          this.report.set(null);
          this.loading.set(false);
          this.errorMessage.set("We couldn't load this report right now. Please try again in a moment.");
        }
      });
  }

  resetFilters(): void {
    this.fromDate.set(this.defaultFrom());
    this.toDate.set(this.defaultTo());
    this.isAsOn = false;
    this.generate();
  }

  // Default: the last 3 months - 1st of the month two months back .. today.
  private defaultFrom(): Date {
    const t = new Date();
    return new Date(t.getFullYear(), t.getMonth() - 2, 1);
  }

  private defaultTo(): Date {
    const t = new Date();
    return new Date(t.getFullYear(), t.getMonth(), t.getDate());
  }

  // 1st April of the financial year that the date falls in
  private financialYearStart(date: Date): Date {
    const year = date.getMonth() >= 3 ? date.getFullYear() : date.getFullYear() - 1;
    return new Date(year, 3, 1);
  }

  // ---------------------------------------------------------------- formatting

  /** Whole rupees, Indian grouping, negatives in brackets: (3,86,963). */
  formatAmount(cell: SideCell, key: string): string {
    if (!cell.amounts) return '';
    const rounded = Math.round(cell.amounts[key] ?? 0);
    const text = Math.abs(rounded).toLocaleString('en-IN', { maximumFractionDigits: 0 });
    return rounded < 0 ? `(${text})` : text;
  }

  isNegative(cell: SideCell, key: string): boolean {
    return !!cell.amounts && Math.round(cell.amounts[key] ?? 0) < 0;
  }

  // ------------------------------------------------------------------- export

  exportPdf(): void {
    const doc = this.buildPdf();
    if (doc) doc.save('Movement of Assets and Liabilities.pdf');
  }

  printReport(): void {
    const doc = this.buildPdf();
    if (!doc) return;
    document.querySelectorAll('iframe.mal-print-frame').forEach(frame => frame.remove());
    const iframe = document.createElement('iframe');
    iframe.className = 'mal-print-frame';
    iframe.setAttribute('style', 'display: none;');
    iframe.onload = () => iframe.contentWindow?.print();
    iframe.src = String(doc.output('bloburl'));
    document.body.appendChild(iframe);
  }

  /**
   * PDF laid out like the old-system print: company name and report title
   * centred, the latest month on the right of the title with the branch under
   * it; plain table (no fill) with rules above and below the header, a divider
   * before ASSETS, a ruled Total row on both sides and Net Profit/(Loss) under
   * the liabilities columns; "Printed on" and "Page x of y" in the footer.
   */
  private buildPdf(): jsPDF | null {
    if (!this.hasData()) return null;
    const cols = this.columns();
    const n = cols.length;

    // A4 landscape; widen the page only when many month columns need it.
    // 15mm = the shared letterhead's margin, so the table lines up with its rule
    // (same as Profit & Loss). Previous: const margin = 10;
    const margin = 15;
    const minHeadW = 62;
    const amountW = 22;
    const pageW = Math.max(297, 2 * margin + 2 * (minHeadW + n * amountW));
    // Stretch the table to the full printable width (margin to margin): the
    // particulars columns take up whatever space the amount columns leave.
    const tableW = pageW - 2 * margin;
    const headW = tableW / 2 - n * amountW;
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: [pageW, 210] });
    const pageH = doc.internal.pageSize.getHeight();
    const right = pageW - margin;
    const totalPagesExp = '{total_pages_count_string}';
    // Previous (old per-page heading): const latest = cols[0]?.label ?? '';
    // Previous (old per-page heading): const branch = (this.branchName() || '').toUpperCase();
    const printedOn = formatDate(new Date(), 'dd/MM/yyyy HH:mm:ss', 'en-US');

    const amt = (cell: SideCell, key: string) => this.formatAmount(cell, key);
    const body: any[] = this.rows().map(row => {
      const bold = row.kind !== 'line';
      const cell = (content: string, halign: 'left' | 'right') =>
        ({ content, styles: { halign, fontStyle: bold ? 'bold' : 'normal' } });
      return [
        cell(row.left.label, 'left'), ...cols.map(c => cell(amt(row.left, c.key), 'right')),
        cell(row.right.label, 'left'), ...cols.map(c => cell(amt(row.right, c.key), 'right'))
      ];
    });
    const totalIndex = this.rows().findIndex(r => r.kind === 'total');
    const netIndex = this.rows().findIndex(r => r.kind === 'net');

    const columnStyles: Record<number, any> = { 0: { cellWidth: headW }, [n + 1]: { cellWidth: headW } };
    for (let i = 1; i <= n; i++) {
      columnStyles[i] = { cellWidth: amountW, halign: 'right' };
      columnStyles[n + 1 + i] = { cellWidth: amountW, halign: 'right' };
    }

    // First page: the same company letterhead as Profit & Loss and the other Inventory
    // reports - logo, company name, address, CIN | GST NO, PAN, title, period, Branch.
    // Previous: company name + title centred, latest month / branch at the right
    // (drawn on every page in didDrawPage), table from y = 32 on every page.
    // const tableTop = 32;
    const tableTop = this.exportService.drawLetterhead(doc, this.reportTitle, this.periodText());
    autoTable(doc, {
      head: [['LIABILITIES', ...cols.map(c => c.label), 'ASSETS', ...cols.map(c => c.label)]],
      body,
      startY: tableTop,
      showHead: 'everyPage',
      // Previous: top: tableTop (room for the per-page heading).
      margin: { left: margin, right: margin, top: 10, bottom: 16 },
      theme: 'plain',
      tableWidth: tableW,
      // Heavier look like the old print: larger type, thicker rules.
      styles: { font: 'helvetica', fontSize: 9.5, textColor: 0, cellPadding: { top: 1.8, bottom: 1.8, left: 1.5, right: 1.5 } },
      headStyles: { fontStyle: 'bold', fontSize: 10, halign: 'right', cellPadding: { top: 2.2, bottom: 2.2, left: 1.5, right: 1.5 } },
      columnStyles,
      didParseCell: data => {
        if (data.section === 'head' && (data.column.index === 0 || data.column.index === n + 1)) {
          data.cell.styles.halign = 'left';
        }
        // Gap under the header, like the old print.
        if (data.section === 'body' && data.row.index === 0) data.cell.styles.cellPadding = { top: 4, bottom: 1.6, left: 1.5, right: 1.5 };
        // Breathing room between the Total row and Net Profit/(Loss).
        if (data.section === 'body' && data.row.index === netIndex) data.cell.styles.cellPadding = { top: 2.5, bottom: 1.6, left: 1.5, right: 1.5 };
      },
      didDrawCell: data => {
        const { x, y, width, height } = data.cell;
        doc.setDrawColor(0);
        if (data.section === 'head') {
          doc.setLineWidth(0.7);
          doc.line(x, y, x + width, y);               // rule above the header
          doc.setLineWidth(0.6);
          doc.line(x, y + height, x + width, y + height); // rule below the header
        }
        if (data.section === 'body' && data.row.index === totalIndex) {
          doc.setLineWidth(0.6);
          doc.line(x, y, x + width, y);               // rule above Total
          doc.setLineWidth(0.7);
          doc.line(x, y + height, x + width, y + height); // rule below Total
        }
        // Divider between the liabilities and assets halves (header .. Total).
        const isNet = data.section === 'body' && data.row.index === netIndex;
        if (data.column.index === n + 1 && !isNet) {
          doc.setLineWidth(0.6);
          doc.line(x, y, x, y + height);
        }
      },
      didDrawPage: () => {
        // Heading now comes from drawLetterhead (first page). Previous, on every page:
        // doc.setTextColor(0);
        // doc.setFont('helvetica', 'bold');
        // doc.setFontSize(14);
        // doc.text(this.companyName() || '', pageW / 2, 13, { align: 'center' });
        // doc.setFontSize(10.5);
        // doc.text(this.reportTitle, pageW / 2, 21, { align: 'center' });
        // doc.text(latest, right, 21, { align: 'right' });
        // doc.setFont('helvetica', 'normal');
        // doc.setFontSize(9.5);
        // doc.text(branch, right, 27, { align: 'right' });

        // Footer (every page).
        doc.setTextColor(0);
        doc.setFont('helvetica', 'normal');
        doc.setDrawColor(0);
        doc.setLineWidth(0.6);
        doc.line(margin, pageH - 12, right, pageH - 12);
        doc.setFontSize(9);
        doc.text(`Printed on : ${printedOn}`, margin, pageH - 7.5);
        const pageNo = doc.getCurrentPageInfo().pageNumber;
        doc.text(`Page ${pageNo} of ${totalPagesExp}`, right, pageH - 7.5, { align: 'right' });
      }
    });

    if (typeof (doc as any).putTotalPages === 'function') {
      (doc as any).putTotalPages(totalPagesExp);
    }
    return doc;
  }

  exportExcel(): void {
    const doc = this.exportDocument();
    if (doc) this.exportService.excel(doc);
  }

  private exportDocument(): InventoryExportDocument | null {
    if (!this.hasData()) return null;
    const cols = this.columns();
    const rows: string[][] = [];
    const boldIndexes: number[] = [];
    this.rows().forEach(row => {
      if (row.kind !== 'line') boldIndexes.push(rows.length);
      rows.push([
        row.left.label, ...cols.map(c => this.formatAmount(row.left, c.key)),
        row.right.label, ...cols.map(c => this.formatAmount(row.right, c.key))
      ]);
    });
    return {
      title: `${this.reportTitle}${this.branchName() ? ' - ' + this.branchName() : ''}`,
      columns: ['LIABILITIES', ...cols.map(c => c.label), 'ASSETS', ...cols.map(c => c.label)],
      rows,
      groupRowIndexes: boldIndexes,
      periodText: this.periodText(),
      orientation: 'landscape',
      fileName: 'Movement of Assets and Liabilities'
    };
  }

  // ----------------------------------------------------------------- helpers

  private readCompanyName(): string {
    try {
      const raw = sessionStorage.getItem('authCompany');
      return raw ? JSON.parse(raw)?.companyName || '' : '';
    } catch {
      return '';
    }
  }

  private readBranchName(): string {
    try {
      const details = JSON.parse(sessionStorage.getItem('CompanyDetails') || '{}');
      return details?.branchName || sessionStorage.getItem('warehouseName') || '';
    } catch {
      return '';
    }
  }
}
