import { InventoryExportDocument, InventoryExportService } from '../../Inventory_Shared/inventory-export.service';

/**
 * Print / PDF / Excel of a lease list (contracts, billing history, readings, conversions).
 * Same service and page as every other Inventory list: company letterhead, "Branch :",
 * blue grid, summary box, "Printed on ... Page x of y" footer; Excel with the same header.
 */
export type LeaseExportMode = 'Print' | 'Pdf' | 'Excel';

/** 12345.5 -> "12,345.50" (Excel turns it back into a real number). */
export function leaseMoney(v: number | null | undefined): string {
  return Number(v ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Today as yyyy-mm-dd, for file names. */
export function leaseFileDate(): string {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

/** Sends the document to the printer, a PDF download or an Excel download. False when there is nothing to export. */
export function exportLeaseList(service: InventoryExportService, mode: LeaseExportMode, doc: InventoryExportDocument): boolean {
  if (!doc.rows.length) return false;
  if (mode === 'Excel') service.excel(doc);
  else service.pdf(doc, mode);
  return true;
}