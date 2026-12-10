import { CommonModule, formatDate } from '@angular/common';
import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NgSelectModule } from '@ng-select/ng-select';
import { DatePickerModule } from 'primeng/datepicker';
import { CommonService } from '../../../core/services/Common/common.service';
import { jsPDF } from 'jspdf';
import autoTable, { CellInput } from 'jspdf-autotable';

import { InventoryExportDocument, InventoryExportService } from '../../Inventory_Shared/inventory-export.service';
import {
  InventoryReportsService,
  ProfitLossColumn,
  ProfitLossLine,
  ProfitLossReport,
  ProfitLossReportType,
  ProfitLossSection
} from '../shared/inventory-reports.service';

// Profit & Loss report (311_profit_loss_report.sql, GET /api/reports/profit-loss).
// Everything comes from accounts total transactions (every project's postings)
// for the login company + branch:
//   Income & Expenses   -> Trading Account + Profit & Loss Account, two-sided
//                          (Expenses | Income), one column per month From..To,
//                          like the old "TRADING ACCOUNT AND PROFIT & LOSS ACCOUNT" print.
//   Assets & Liabilities -> Balance Sheet (Liabilities | Assets) as on To Date.
// Gross Profit, group subtotals, % of sales, Net Profit and the totals are
// worked out here from the ledger lines the procedure returns.

// Groups follow Schedule TB: Group (bold heading) -> Sub Group (sub heading)
// -> ledgers, in the order the procedure returns them (Schedule sort orders).
type CellKind = 'line' | 'group' | 'subgroup' | 'subtotal' | 'percent' | 'total' | 'bold' | 'blank';

interface SideRow {
  label: string;
  kind: CellKind;
  amounts: Record<string, number | null>;
}

interface GridRow {
  left: SideRow;
  right: SideRow;
}

interface GridBlock {
  leftTitle: string;
  rightTitle: string;
  rows: GridRow[];
}

const BLANK: SideRow = { label: '', kind: 'blank', amounts: {} };

@Component({
  selector: 'app-profit-loss-report',
  standalone: true,
  imports: [CommonModule, FormsModule, NgSelectModule, DatePickerModule],
  templateUrl: './profit-loss-report.html',
  styleUrl: './profit-loss-report.scss'
})
export class ProfitLossReportComponent {
  private readonly reportsService = inject(InventoryReportsService);
  private readonly exportService = inject(InventoryExportService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly commonService = inject(CommonService);

  readonly reportTypeOptions: Array<{ label: string; value: ProfitLossReportType }> = [
    { label: 'Income & Expenses', value: 'IE' },
    { label: 'Assets & Liabilities', value: 'AL' }
  ];

  exportTypes = [{ label: 'PDF', value: 'Pdf' }];
  exportType = 'Pdf';

  // As On Date checkbox
  isAsOn = false;
  private generatedAsOn = false;

  readonly todayDate = new Date();
  readonly fromDate = signal<Date>(new Date(this.todayDate.getFullYear(), this.todayDate.getMonth(), 1));
  readonly toDate = signal<Date>(new Date(this.todayDate.getFullYear(), this.todayDate.getMonth(), this.todayDate.getDate()));
  readonly reportType = signal<ProfitLossReportType>('IE');

  readonly report = signal<ProfitLossReport | null>(null);
  // Dates the shown report was generated with (PDF heading uses these, not the
  // pickers, so a date changed without re-generating can't mislabel the figures).
  private readonly generatedFrom = signal<Date | null>(null);
  private readonly generatedTo = signal<Date | null>(null);
  readonly loading = signal(false);
  readonly errorMessage = signal('');

  readonly companyName = signal(this.readCompanyName());
  readonly branchName = signal(this.readBranchName());

  readonly columns = computed<ProfitLossColumn[]>(() => this.report()?.columns ?? []);
  readonly isBalanceSheet = computed(() => this.report()?.reportType === 'AL');
  readonly reportTitle = computed(() => this.isBalanceSheet()
    ? 'BALANCE SHEET'
    : 'TRADING ACCOUNT AND PROFIT & LOSS ACCOUNT');
  readonly unmapped = computed(() => this.report()?.unmapped ?? []);

  readonly blocks = computed<GridBlock[]>(() => {
    const report = this.report();
    if (!report) return [];
    return report.reportType === 'AL' ? this.balanceSheetBlocks(report) : this.profitLossBlocks(report);
  });

  readonly hasData = computed(() => (this.report()?.lines.length ?? 0) > 0);

  constructor() {
    this.generate();
  }

  setReportType(value: ProfitLossReportType | null): void {
    this.reportType.set(value ?? 'IE');
  }

  asOnChanged(event: Event): void {
    this.isAsOn = (event.target as HTMLInputElement).checked;
    this.report.set(null);
    this.errorMessage.set('');
  }

  // 1st April of the financial year that the date falls in
  private financialYearStart(date: Date): Date {
    const year = date.getMonth() >= 3 ? date.getFullYear() : date.getFullYear() - 1;
    return new Date(year, 3, 1);
  }

  setFromDate(value: Date | null): void {
    if (value) this.fromDate.set(value);
  }

  setToDate(value: Date | null): void {
    if (value) this.toDate.set(value);
  }

  // generate(): void {
  generate(): void {
    debugger;
    // As On Date = the To Date box (previous: this.isAsOn ? this.fromDate() : this.toDate()).
    const to = this.toDate();
    const from = this.isAsOn ? this.financialYearStart(to) : this.fromDate();
    if (from > to) {
      this.errorMessage.set('From Date cannot be after To Date.');
      return;
    }
    this.loading.set(true);
    this.errorMessage.set('');
    this.reportsService.getProfitLoss(this.reportType(), from, to)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: result => {
          this.generatedFrom.set(from);
          this.generatedTo.set(to);
          this.generatedAsOn = this.isAsOn;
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
    this.fromDate.set(new Date(this.todayDate.getFullYear(), this.todayDate.getMonth(), 1));
    this.toDate.set(new Date(this.todayDate.getFullYear(), this.todayDate.getMonth(), this.todayDate.getDate()));
    this.reportType.set('IE');
    this.isAsOn = false;
    this.generate();
  }

  // ---------------------------------------------------------------- formatting

  formatAmount(row: SideRow, key: string): string {
    if (row.kind === 'blank' || row.kind === 'group' || row.kind === 'subgroup') return '';
    const value = row.amounts[key];
    if (value === null || value === undefined) return '';
    // Negatives in brackets, (1,053), like the old print and the Movement of
    // Assets & Liabilities report. Previous: minus sign, -1,053.
    if (row.kind === 'percent') {
      const pct = `${Math.abs(value).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
      return value < 0 && Math.abs(value) >= 0.005 ? `(${pct})` : pct;
    }
    const rounded = Math.round(value);
    if (rounded === 0) return '-';
    const text = Math.abs(rounded).toLocaleString('en-IN', { maximumFractionDigits: 0 });
    return rounded < 0 ? `(${text})` : text;
  }

  formatUnmapped(value: number): string {
    return value.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  periodText(): string {
    const report = this.report();
    if (!report) return '';
    const d = (value: Date) => formatDate(value, 'dd-MMM-yyyy', 'en-US');
    const from = this.generatedFrom() ?? this.fromDate();
    const to = this.generatedTo() ?? this.toDate();
    // Assets & Liabilities = balances as on To Date (From Date is not used).
    // return report.reportType === 'AL'
    //   ? `As on: ${d(to)}`
    //   : `Between: ${d(from)} And ${d(to)}`;
    return (report.reportType === 'AL' || this.generatedAsOn)
      ? `As on: ${d(to)}`
      : `Between: ${d(from)} And ${d(to)}`;
  }

  // ------------------------------------------------------------------- export

  // PDF / Print use the Crystal-style layout (buildPdf below), not the generic
  // inventory letterhead. Previous:
  //   exportPdf():   const doc = this.exportDocument(); if (doc) this.exportService.pdf(doc, 'Pdf');
  //   printReport(): const doc = this.exportDocument(); if (doc) this.exportService.pdf(doc, 'Print');
  exportPdf(): void {
    const doc = this.buildPdf();
    if (!doc) return;
    const title = this.isBalanceSheet() ? 'BALANCE SHEET' : 'PROFIT AND LOSS ACCOUNT';
    doc.save(`${title} ${formatDate(new Date(), 'dd-MM-yyyy', 'en-US')}.pdf`);
  }

  printReport(): void {
    const doc = this.buildPdf();
    if (doc) this.exportService.printPdf(doc);
  }

  // Same layout as the old Crystal print: company + title centred, month and
  // branch at the right, two-sided grid (Expenses | Income), group headings,
  // ruled subtotals / % rows, "Printed on" + "Page x of y" footer on every page.
  private buildPdf(): jsPDF | null {
    if (!this.report() || !this.hasData()) return null;
    const cols = this.columns();
    const n = cols.length;
    const margin = 15;   // same as the shared letterhead's margin
    const minLabelW = 48;
    // Amount columns at least 22mm (same as the Movement PDF) so 9.5pt amounts
    // like (1,23,45,678) stay on one line. Previous minimum: 19.
    const neededW = 2 * (minLabelW + n * 22) + 2 * margin;
    const pageW = Math.max(297, neededW);          // A4 landscape, wider when many months
    const pageH = (pageW * 210) / 297;
    const sideW = (pageW - 2 * margin) / 2;
    const numW = Math.max(22, Math.min(27, (sideW - minLabelW) / n));
    const labelW = sideW - n * numW;
    const line = 0.25;
    const black: [number, number, number] = [40, 40, 40];

    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: [pageW, pageH] });

    // ---- heading (first page): the same company letterhead as the other
    // Inventory reports - logo, company name, address, CIN | GST NO, PAN,
    // title, period and Branch.
    // Previous: company name + title centred, month / branch at the right (no logo or address).
    let y = this.exportService.drawLetterhead(doc, this.reportTitle(), this.periodText());

    const columnStyles: Record<number, { cellWidth: number }> = {};
    for (let i = 0; i < 2 * (n + 1); i++) columnStyles[i] = { cellWidth: i % (n + 1) === 0 ? labelW : numW };

    const headSide = (title: string, split: boolean): CellInput[] => [
      { content: title, styles: { halign: 'center', lineWidth: { top: line, bottom: line, left: split ? line : 0 } } },
      ...cols.map(c => ({ content: c.label, styles: { halign: 'center' as const } }))
    ];

    const bodySide = (row: SideRow, split: boolean): CellInput[] => {
      const bold = ['group', 'subtotal', 'total', 'bold'].includes(row.kind);
      const isTotal = row.kind === 'total';
      const label: CellInput = {
        content: row.label,
        styles: {
          fontStyle: bold ? 'bold' : 'normal',
          // Same type as the Movement of Assets & Liabilities PDF (user 2026-12-08).
          // Previous: fontSize: row.kind === 'group' ? 8.5 : 7.5,
          // Previous: cellPadding: row.kind === 'group' ? { top: 2.2, bottom: 0.6, left: 1.5, right: 1.5 } : undefined,
          fontSize: row.kind === 'group' ? 10 : 9.5,
          cellPadding: row.kind === 'group' ? { top: 3, bottom: 1.2, left: 1.5, right: 1.5 } : undefined,
          lineWidth: { left: split ? line : 0, top: isTotal ? line : 0, bottom: isTotal ? line : 0 }
        }
      };
      const amounts: CellInput[] = cols.map(c => ({
        content: this.formatAmount(row, c.key),
        styles: {
          halign: 'right',
          fontStyle: bold ? 'bold' : 'normal',
          lineWidth: {
            top: isTotal || row.kind === 'subtotal' ? line : 0,
            bottom: isTotal || row.kind === 'subtotal' || row.kind === 'percent' ? line : 0
          }
        }
      }));
      return [label, ...amounts];
    };

    this.blocks().forEach(block => {
      autoTable(doc, {
        head: [[...headSide(block.leftTitle, false), ...headSide(block.rightTitle, true)]],
        body: block.rows.map(row => [...bodySide(row.left, false), ...bodySide(row.right, true)]),
        startY: y,
        theme: 'plain',
        showHead: 'everyPage',
        rowPageBreak: 'avoid',
        tableWidth: pageW - 2 * margin,
        margin: { left: margin, right: margin, top: 10, bottom: 14 },
        // Same type as the Movement of Assets & Liabilities PDF: 9.5pt black body,
        // 10pt bold header, roomier rows. Previous: fontSize: 7.5, textColor: 20,
        // cellPadding { top: 1, bottom: 1 }; header fontSize: 8.
        styles: {
          font: 'helvetica',
          fontSize: 9.5,
          textColor: 0,
          lineColor: black,
          cellPadding: { top: 1.8, bottom: 1.8, left: 1.5, right: 1.5 },
          valign: 'middle'
        },
        headStyles: { fontStyle: 'bold', fontSize: 10, textColor: 0, cellPadding: { top: 2.2, bottom: 2.2, left: 1.5, right: 1.5 }, lineWidth: { top: line, bottom: line } },
        columnStyles
      });
      y = (doc as any).lastAutoTable.finalY;
    });

    // ---- footer (every page)
    const pages = doc.getNumberOfPages();
    const printedOn = formatDate(new Date(), 'dd-MMM-yyyy HH:mm:ss', 'en-US');
    for (let page = 1; page <= pages; page++) {
      doc.setPage(page);
      doc.setDrawColor(...black);
      doc.setLineWidth(line);
      doc.line(margin, pageH - 9, pageW - margin, pageH - 9);
      doc.setFont('helvetica', 'normal');
      // Same as the Movement PDF footer. Previous: doc.setFontSize(7.5);
      doc.setFontSize(9);
      doc.setTextColor(0);
      doc.text(`Printed on : ${printedOn}`, margin, pageH - 5);
      doc.text(`Page ${page} of ${pages}`, pageW - margin, pageH - 5, { align: 'right' });
    }
    return doc;
  }

  exportExcel(): void {
    const doc = this.exportDocument();
    if (doc) this.exportService.excel(doc);
  }

  // ------------------------------------------- Crystal Report (no longer used)
  // The report is now shown as HTML (generate() -> blocks()), and PDF / Print /
  // Excel are built from that HTML grid (exportPdf / printReport / exportExcel).
  // The old Crystal Report API call is kept below for reference.

  // private formatFileDate(date: Date): string {
  //   const day = String(date.getDate()).padStart(2, '0');
  //   const month = String(date.getMonth() + 1).padStart(2, '0');
  //   return `${date.getFullYear()}-${month}-${day}`;
  // }

  // exportReport(exporttype: string): void {
  //   const fromdate = this.formatFileDate(this.fromDate());
  //   const todate = this.isAsOn
  //     ? fromdate
  //     : this.formatFileDate(this.toDate());
  //   this.printReports(fromdate, todate, exporttype);
  // }

  // printReports(fromdate: string, todate: string, exporttype: string) {
  //   debugger;
  //   const companyname = this.commonService._getCompanyDetails()?.companyName ?? '';
  //   // Use the currently selected branch, not the first branch in the login list.
  //   const authBranches: any[] = JSON.parse(sessionStorage.getItem('authBranches') || '[]');
  //   const currentBranchCode = this.commonService.getBranchCode();
  //   const branchname =
  //     authBranches.find(b => b?.branchCode === currentBranchCode)?.branchName
  //     ?? this.commonService._getCompanyDetails()?.branchName
  //     ?? authBranches[0]?.branchName
  //     ?? '';
  //   const grouptype = this.isAsOn ? 'ASON' : 'BETWEEN';
  //   const reporttype = this.reportType();
  //   console.log('Profit & Loss export params:', { fromdate, todate, grouptype, reporttype, exporttype, companyname, branchname });
  //
  //   this.reportsService.profitLossReport(fromdate, todate, companyname, grouptype, reporttype, exporttype, branchname).subscribe({
  //     next: (res: any) => {
  //       console.log('Response received:', res);
  //
  //       let urls: any = res;
  //       try { urls = JSON.parse(res); } catch { }
  //       if (typeof urls === 'string') {
  //         urls = urls.trim();
  //         if (!urls || (!urls.includes('/') && !urls.includes('.'))) {
  //           alert(urls || 'No data found for the selected date.');
  //           return;
  //         }
  //       }
  //       const baseUrl = 'https://gstglobal.kapilit.com/';
  //       // const baseUrl = 'https://192.168.14.150:44300/';
  //
  //       if (Array.isArray(urls)) {
  //         urls.forEach(url => window.open(`${baseUrl}${url}`, '_blank'));
  //       } else if (typeof urls === 'string') {
  //         window.open(`${baseUrl}${urls}`, '_blank');
  //       } else {
  //         alert('The report URL returned is in an invalid format.');
  //       }
  //     },
  //     error: (err: any) => {
  //       console.error('Error downloading the report', err);
  //       const status = err?.status;
  //       if (status === 404 || status === 204 || status === 400) {
  //         alert('No data found for the selected date.');
  //       } else {
  //         alert('An error occurred while generating the report. Please try again.');
  //       }
  //     }
  //   });
  // }


  private exportDocument(): InventoryExportDocument | null {
    const report = this.report();
    if (!report || !this.hasData()) return null;
    const cols = this.columns();
    const rows: string[][] = [];
    const boldIndexes: number[] = [];
    const isBold = (kind: CellKind) => ['group', 'subgroup', 'subtotal', 'total', 'bold'].includes(kind);

    this.blocks().forEach((block, blockIndex) => {
      if (blockIndex > 0) {
        boldIndexes.push(rows.length);
        rows.push([block.leftTitle, ...cols.map(c => c.label), block.rightTitle, ...cols.map(c => c.label)]);
      }
      block.rows.forEach(row => {
        if (isBold(row.left.kind) || isBold(row.right.kind)) boldIndexes.push(rows.length);
        rows.push([
          row.left.label, ...cols.map(c => this.formatAmount(row.left, c.key)),
          row.right.label, ...cols.map(c => this.formatAmount(row.right, c.key))
        ]);
      });
    });

    const first = this.blocks()[0];
    return {
      title: `${this.reportTitle()}${this.branchName() ? ' - ' + this.branchName() : ''}`,
      columns: [first?.leftTitle ?? '', ...cols.map(c => c.label), first?.rightTitle ?? '', ...cols.map(c => c.label)],
      rows,
      groupRowIndexes: boldIndexes,
      periodText: this.periodText(),
      orientation: cols.length > 1 ? 'landscape' : 'portrait',
      fileName: report.reportType === 'AL' ? 'Balance Sheet' : 'Profit and Loss'
    };
  }

  // ------------------------------------------------------- Income & Expenses

  private profitLossBlocks(report: ProfitLossReport): GridBlock[] {
    const keys = report.columns.map(c => c.key);
    const of = (section: ProfitLossSection) => report.lines.filter(line => line.section === section);
    const sum = (lines: ProfitLossLine[]) => this.sumBy(keys, key => lines.reduce((acc, line) => acc + (line.amounts[key] ?? 0), 0));
    const pct = (part: Record<string, number>, base: Record<string, number>) =>
      this.sumBy(keys, key => base[key] ? (part[key] / base[key]) * 100 : 0);
    const asLine = (line: ProfitLossLine, kind: CellKind = 'line'): SideRow => ({ label: line.head, kind, amounts: { ...line.amounts } });

    // Trading account
    const tradingExp = of('TRADING_EXP');
    const tradingInc = of('TRADING_INC');
    const sales = sum(tradingInc.filter(line => line.head !== 'CLOSING STOCK' && !line.head.startsWith('STOCK TRANSFER')));
    const tradingIncTotal = sum(tradingInc);
    const tradingExpTotal = sum(tradingExp);
    const grossProfit = this.sumBy(keys, key => tradingIncTotal[key] - tradingExpTotal[key]);

    // Labels / layout follow the old Crystal print. Previous label: 'GROSS PROFIT/(LOSS)'.
    const tradingLeft: SideRow[] = [
      ...tradingExp.map(line => asLine(line)),
      { label: 'GROSS PROFIT', kind: 'line', amounts: grossProfit }
    ];
    const tradingRight: SideRow[] = tradingInc.map(line => asLine(line));
    const tradingRows = this.zip(tradingLeft, tradingRight);
    tradingRows.push({
      left: { label: 'TOTAL', kind: 'total', amounts: tradingIncTotal },
      right: { label: '', kind: 'total', amounts: tradingIncTotal }
    });
    tradingRows.push({
      left: { label: 'GROSS PROFIT %', kind: 'percent', amounts: pct(grossProfit, sales) },
      right: BLANK
    });

    // Profit & Loss account
    // First row is blank on the Expenses side: GROSS PROFIT stands alone on the
    // Income side, as in the Crystal print. Previous: const plLeft: SideRow[] = [];
    const plLeft: SideRow[] = [BLANK];
    const expenseGroups = this.groupLines(of('PL_EXP'));
    expenseGroups.forEach(group => {
      const total = sum(group.lines);
      this.pushGroupRows(plLeft, group);
      plLeft.push({ label: '', kind: 'subtotal', amounts: total });
      plLeft.push({ label: '', kind: 'percent', amounts: pct(total, sales) });
    });
    const totalExpenses = sum(of('PL_EXP'));

    const plRight: SideRow[] = [{ label: 'GROSS PROFIT', kind: 'line', amounts: grossProfit }];
    const incomeGroups = this.groupLines(of('PL_INC'));
    incomeGroups.forEach(group => {
      this.pushGroupRows(plRight, group);
      plRight.push({ label: '', kind: 'subtotal', amounts: sum(group.lines) });
    });
    const otherIncome = sum(of('PL_INC'));
    const rightTotal = this.sumBy(keys, key => grossProfit[key] + otherIncome[key]);
    const netProfit = this.sumBy(keys, key => rightTotal[key] - totalExpenses[key]);

    // Previous: plLeft.push({ label: 'TOTAL EXPENSES', kind: 'bold', amounts: totalExpenses });
    plLeft.push({ label: 'TOTAL EXPENSES PER MONTH', kind: 'line', amounts: totalExpenses });
    plLeft.push({ label: 'NET PROFIT/(LOSS)', kind: 'bold', amounts: netProfit });
    plLeft.push({ label: '%', kind: 'percent', amounts: pct(netProfit, sales) });

    const plRows = this.zip(plLeft, plRight);
    // Expenses-side TOTAL shows the Net Profit, as in the Crystal print.
    // Previous: left: { label: 'TOTAL', kind: 'total', amounts: rightTotal },
    plRows.push({
      left: { label: 'TOTAL', kind: 'total', amounts: netProfit },
      right: { label: 'TOTAL', kind: 'total', amounts: rightTotal }
    });

    return [
      { leftTitle: 'Expenses', rightTitle: 'Income', rows: tradingRows },
      { leftTitle: 'Expenses', rightTitle: 'Income', rows: plRows }
    ];
  }

  // ---------------------------------------------------- Assets & Liabilities

  private balanceSheetBlocks(report: ProfitLossReport): GridBlock[] {
    const keys = report.columns.map(c => c.key);
    const sum = (lines: ProfitLossLine[]) => this.sumBy(keys, key => lines.reduce((acc, line) => acc + (line.amounts[key] ?? 0), 0));
    const side = (section: ProfitLossSection): { rows: SideRow[]; total: Record<string, number> } => {
      const lines = report.lines.filter(line => line.section === section);
      const rows: SideRow[] = [];
      this.groupLines(lines).forEach(group => {
        this.pushGroupRows(rows, group);
        rows.push({ label: '', kind: 'subtotal', amounts: sum(group.lines) });
      });
      return { rows, total: sum(lines) };
    };

    const liabilities = side('LIAB');
    const assets = side('ASSET');
    const rows = this.zip(liabilities.rows, assets.rows);
    rows.push({
      left: { label: 'TOTAL', kind: 'total', amounts: liabilities.total },
      right: { label: 'TOTAL', kind: 'total', amounts: assets.total }
    });
    const difference = this.sumBy(keys, key => assets.total[key] - liabilities.total[key]);
    if (keys.some(key => Math.round(difference[key]) !== 0)) {
      rows.push({ left: { label: 'DIFFERENCE (Assets - Liabilities)', kind: 'bold', amounts: difference }, right: BLANK });
    }
    return [{ leftTitle: 'Liabilities', rightTitle: 'Assets', rows }];
  }

  // ----------------------------------------------------------------- helpers

  private groupLines(lines: ProfitLossLine[]): Array<{ name: string; lines: ProfitLossLine[] }> {
    const groups = new Map<string, ProfitLossLine[]>();
    lines.forEach(line => {
      const name = line.groupName || '';
      groups.set(name, [...(groups.get(name) ?? []), line]);
    });
    // PROFIT & LOSS A/C (Balance Sheet) always prints last on its side.
    return Array.from(groups.entries())
      .map(([name, groupLines]) => ({ name, lines: groupLines }))
      .sort((a, b) => Number(a.name === 'PROFIT & LOSS A/C') - Number(b.name === 'PROFIT & LOSS A/C'));
  }

  /** Group heading, then each Sub Group heading (when set) with its ledgers. */
  private pushGroupRows(rows: SideRow[], group: { name: string; lines: ProfitLossLine[] }): void {
    rows.push({ label: group.name, kind: 'group', amounts: {} });
    let currentSub: string | null = null;
    group.lines.forEach(line => {
      const sub = (line.subGroupName ?? '').trim();
      if (sub && sub !== currentSub) {
        rows.push({ label: sub, kind: 'subgroup', amounts: {} });
      }
      currentSub = sub;
      rows.push({ label: line.head, kind: 'line', amounts: { ...line.amounts } });
    });
  }

  private zip(left: SideRow[], right: SideRow[]): GridRow[] {
    const length = Math.max(left.length, right.length);
    return Array.from({ length }, (_, index) => ({ left: left[index] ?? BLANK, right: right[index] ?? BLANK }));
  }

  private sumBy(keys: string[], value: (key: string) => number): Record<string, number> {
    return keys.reduce<Record<string, number>>((acc, key) => {
      const result = value(key);
      acc[key] = Number.isFinite(result) ? result : 0;
      return acc;
    }, {});
  }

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
