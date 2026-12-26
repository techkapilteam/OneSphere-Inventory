import { CommonModule } from '@angular/common';
import { Component, HostListener, OnDestroy, ViewChild, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DomSanitizer, SafeResourceUrl, SafeUrl } from '@angular/platform-browser';
import { RouterModule } from '@angular/router';
import { NgSelectModule } from '@ng-select/ng-select';
import { DatePickerModule } from 'primeng/datepicker';
import { InventoryScreenShell } from '../../Inventory_Shared/inventory-screen-shell/inventory-screen-shell';
import { purchaseInvoiceConfig } from '../../Inventory_Shared/inventory-screen.model';
import { PurchaseInvoiceAttachment } from '../../Inventory_Shared/inventory-transactions.service';
import { InventoryQuickAddModalComponent } from '../../Inventory_Shared/inventory-quick-add-modal/inventory-quick-add-modal.component';
import { InventorySerialPickerModalComponent } from '../../Inventory_Shared/inventory-serial-picker-modal/inventory-serial-picker-modal.component';

import { InventoryTransportDetailsComponent } from '../../Inventory_Shared/inventory-transport-details/inventory-transport-details.component';
import { PurchaseInvoiceAttachmentsComponent } from './purchase-invoice-attachments.component';
import { InventoryLineProductPickerComponent } from '../../Inventory_Shared/inventory-line-product-picker/inventory-line-product-picker.component';

type PendingPurchaseInvoiceAttachmentSaveContext = { existingId: number | null; beforeIds: Set<number>; payload: Record<string, any> };

@Component({
  selector: 'app-inventory-purchase-invoice',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule, NgSelectModule, DatePickerModule, InventoryScreenShell, InventoryQuickAddModalComponent, InventorySerialPickerModalComponent, InventoryTransportDetailsComponent, PurchaseInvoiceAttachmentsComponent, InventoryLineProductPickerComponent],
  templateUrl: './purchase-invoice.html',
  styles: [`
    .pi-rate-cell {
      position: relative;
    }
    .pi-rate-cell .inventory-grid-input {
      width: 100%;
      padding-right: 26px;
    }
    .pi-rate-history-btn {
      position: absolute;
      top: 50%;
      right: 6px;
      transform: translateY(-50%);
      border: 0;
      background: transparent;
      color: #1d4ed8;
      cursor: pointer;
      padding: 2px;
      line-height: 1;
      border-radius: 50%;
    }
    .pi-rate-history-btn:hover,
    .pi-rate-history-btn.active {
      background: #dbeafe;
    }
    .pi-rate-history-panel {
      position: fixed;
      z-index: 1200;
      width: 520px;
      max-width: calc(100vw - 16px);
      background: #fff;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      box-shadow: 0 8px 24px rgba(15, 23, 42, 0.18);
      padding: 8px 10px;
      font-size: 12px;
      white-space: normal;
    }
    .pi-rate-history-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 6px;
      color: #1e3a8a;
    }
    .pi-rate-history-close {
      border: 0;
      background: transparent;
      cursor: pointer;
      color: #64748b;
    }
    .pi-rate-history-empty {
      color: #64748b;
      padding: 6px 0;
    }
    .pi-rate-history-table {
      width: 100%;
      border-collapse: collapse;
    }
    .pi-rate-history-table th,
    .pi-rate-history-table td {
      padding: 4px 6px;
      border-bottom: 1px solid #e2e8f0;
      text-align: left;
      white-space: nowrap;
    }
    .pi-rate-history-table th {
      background: #f1f5f9;
      font-weight: 600;
      color: #334155;
    }
    .pi-rate-history-table .num {
      text-align: right;
    }

    :host ::ng-deep .purchase-invoice-page .inventory-form-grid {
      align-items: start;
    }

    :host ::ng-deep .purchase-invoice-attachment-field {
      min-width: 0;
    }

    :host ::ng-deep .purchase-invoice-attachment-box--empty {
      display: flex;
      align-items: center;
      min-height: 68px;
      padding: 8px 10px;
      border: 1px dashed #cbd5e1;
      border-radius: 8px;
      background: #f8fafc;
      color: #64748b;
      font-size: 11px;
      font-weight: 600;
    }

    :host .purchase-invoice-compact-check {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 30px;
      padding: 0 9px;
      border: 1px solid #dbe8f9;
      border-radius: 7px;
      background: #fff;
      color: #475569;
      cursor: pointer;
      font-size: 12px;
      font-weight: 600;
      line-height: 1;
      white-space: nowrap;
    }

    :host .purchase-invoice-compact-check input {
      width: 14px;
      height: 14px;
      margin: 0;
      accent-color: #a8552f;
    }

    /* Purchase Invoice used to carry ~70 of its own ::ng-deep grid rules here,
       including a blanket th/td width of 86px that squeezed every column
       to the same width. That is what made this grid look and behave unlike
       every other transaction screen. It now keeps only the one override the
       others keep -- narrowing the Product column from the shared
       .grn-grid-compact base (560px, sized for the old wide ng-select plus its
       stacked Variant/Attribute sub-selects) -- so the grid is identical to
       GRN, Sales Invoice, Purchase Return, Sales Order and the rest. */
    :host ::ng-deep .purchase-invoice-line-grid .erp-table.compact th.inventory-line-col-product,
    :host ::ng-deep .purchase-invoice-line-grid .erp-table.compact td.inventory-line-col-product {
      min-width: 190px;
      width: 190px;
    }

    :host .purchase-invoice-grid-ref-link {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      min-height: 26px;
      padding: 0 9px;
      border: 1px solid #bfdbfe;
      border-radius: 7px;
      background: #eff6ff;
      color: #1d4ed8;
      cursor: pointer;
      font-size: 11px;
      font-weight: 700;
      line-height: 1;
      white-space: nowrap;
    }

    :host .purchase-invoice-grid-ref-link:disabled {
      cursor: wait;
      opacity: 0.75;
    }

    :host .purchase-invoice-grid-ref-link:hover:not(:disabled),
    :host .purchase-invoice-grid-ref-link:focus-visible {
      border-color: #93c5fd;
      background: #dbeafe;
      outline: none;
    }

    :host .purchase-invoice-reference-modal {
      width: min(680px, calc(100vw - 32px));
    }

    :host .purchase-invoice-reference-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    :host .purchase-invoice-reference-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      min-width: 0;
      padding: 8px 10px;
      border: 1px solid #dbe8f9;
      border-radius: 8px;
      background: #f8fafc;
    }

    :host .purchase-invoice-reference-name {
      min-width: 0;
      overflow: hidden;
      color: #1e293b;
      font-size: 12px;
      font-weight: 700;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    :host .purchase-invoice-expanded-attachment-modal {
      width: min(960px, calc(100vw - 32px));
    }

    :host .purchase-invoice-image-viewer {
      display: flex;
      flex-direction: column;
      height: 70vh;
      background: #525659;
      border-radius: 4px;
      overflow: hidden;
    }

    :host .purchase-invoice-image-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      min-height: 46px;
      padding: 0 12px;
      background: #323639;
      color: #f1f1f1;
      flex-shrink: 0;
    }

    :host .purchase-invoice-image-toolbar-name {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 13px;
      font-weight: 600;
    }

    :host .purchase-invoice-image-toolbar-group {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }

    :host .purchase-invoice-image-toolbar button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 32px;
      height: 32px;
      border: 0;
      border-radius: 50%;
      background: transparent;
      color: #f1f1f1;
      cursor: pointer;
    }

    :host .purchase-invoice-image-toolbar button:hover:not(:disabled) {
      background: rgba(255, 255, 255, 0.12);
    }

    :host .purchase-invoice-image-toolbar button:disabled {
      opacity: 0.4;
      cursor: default;
    }

    :host .purchase-invoice-image-toolbar-zoom {
      min-width: 46px;
      text-align: center;
      font-size: 12px;
    }

    :host .purchase-invoice-image-toolbar-sep {
      width: 1px;
      height: 20px;
      margin: 0 6px;
      background: rgba(255, 255, 255, 0.25);
    }

    :host .purchase-invoice-image-stage {
      flex: 1;
      overflow: auto;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
    }

    :host .purchase-invoice-expanded-attachment-img {
      display: block;
      max-width: 100%;
      max-height: 100%;
      margin: 0 auto;
      background: #fff;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.4);
      transform-origin: center center;
      transition: transform 0.15s ease;
    }

    :host .purchase-invoice-expanded-attachment-frame {
      width: 100%;
      height: 70vh;
      border: 0;
    }

    ::ng-deep body .ng-dropdown-panel.purchase-invoice-grid-select {
      width: max-content !important;
      min-width: 260px !important;
      max-width: min(620px, calc(100vw - 24px)) !important;
    }
  `]
})
export class InventoryPurchaseInvoiceComponent extends InventoryScreenShell implements OnDestroy {
  override readonly config = purchaseInvoiceConfig;
  @ViewChild(PurchaseInvoiceAttachmentsComponent) private purchaseInvoiceAttachments?: PurchaseInvoiceAttachmentsComponent;

  // Close the Rate "last 3 purchases" popup on any click outside it (e.g.
  // in or near the Disc % cell). The "i" button and the panel itself stop
  // propagation, so clicks on them don't reach here.
  @HostListener('document:click')
  onDocumentClickCloseRateHistory(): void {
    if (this.rateHistoryRowIndex() !== null) this.closeRateHistory();
  }

  private readonly sanitizer = inject(DomSanitizer);
  private pendingAttachmentResolveTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingPostSaveAttachmentTargetId: number | null = null;
  private pendingAttachmentFallbackContext: PendingPurchaseInvoiceAttachmentSaveContext | null = null;
  readonly expandedPiAttachments = signal<Record<number, PurchaseInvoiceAttachment[]>>({});
  readonly expandedPiAttachmentLoading = signal<Record<number, boolean>>({});
  readonly expandedPiAttachmentErrors = signal<Record<number, string>>({});
  readonly purchaseInvoiceReferenceModalOpen = signal(false);
  readonly purchaseInvoiceReferenceModalRow = signal<string[] | null>(null);
  readonly expandedAttachmentPreviewOpen = signal(false);
  readonly expandedAttachmentPreviewLoading = signal(false);
  readonly expandedAttachmentPreviewError = signal('');
  readonly expandedAttachmentPreviewName = signal('');
  readonly expandedAttachmentPreviewKind = signal<'image' | 'pdf' | 'other' | null>(null);
  readonly expandedAttachmentPreviewImgUrl = signal<SafeUrl | null>(null);
  readonly expandedAttachmentPreviewFrameUrl = signal<SafeResourceUrl | null>(null);
  private expandedAttachmentPreviewObjectUrl: string | null = null;
  readonly expandedAttachmentImageZoom = signal(1);
  readonly expandedAttachmentImageRotation = signal(0);

  constructor() {
    super();
    // 342: charge dropdown of the Charges section (purchase / both, active)
    this.txService.getChargeTypes('purchase').subscribe({
      next: res => this.siChargeTypes.set((res.data ?? []).map((r: any) => this.normalizeChargeType(r))),
      error: () => this.siChargeTypes.set([])
    });
  }

  // Auto-opens the Posted GRNs tray once, as soon as the segment is known.
  // This used to fire on fixed 0/350/900ms timers; the 0ms one ran before the
  // segment list loaded, so its request had no segmentId and the tray listed
  // GRNs from every segment on first open.
  // Disabled (client request 2026-10-08): the Posted GRNs tray no longer pops on
  // screen open; users open it from the screen's own button.
  // private grnTrayAutoOpened = false;
  // private readonly autoOpenGrnTray = effect(() => {
  //   if (this.grnTrayAutoOpened || !this.segmentScopeReady) return;
  //   this.grnTrayAutoOpened = true;
  //   untracked(() => {
  //     const alreadyPicked = String(this.formValues()['grnReference'] || '').trim();
  //     if (!this.editingId() && !alreadyPicked && !this.refPickerOpen()) {
  //       this.openPurchaseReferencePicker();
  //     }
  //   });
  // });

  // transactionLineDisplayColumns()/lineGridRenderColumns() used to be
  // overridden here with a local copy of the MRP/Selling + GRN-linked
  // Qty-column filtering. The base class (InventoryScreenShell) has since
  // grown the exact same purchaseInvoice-aware filtering AND unconditionally
  // strips the 'Variant'/'Attribute' placeholder columns so the shared
  // per-attribute-name sub-row under the Product cell (see purchase-invoice.html's
  // lineGridColumnIsProduct(column) branch, same pattern as GRN/Purchase
  // Return) can take over -- this override never got updated to match, so it
  // kept 'Variant'/'Attribute' as literal dedicated columns and their cell
  // fell back to a single flattened dropdown of every attribute value across
  // every attribute name, with no way to set e.g. RAM and Screen Size
  // independently on one line. Removed in favor of the base class's (now
  // equivalent-or-better) behavior; see inventory-screen-shell.ts's
  // transactionLineDisplayColumns() and lineGridRenderColumns().

  togglePurchaseInvoiceExpandedRow(row: string[]): void {
    this.toggleExpandGrn(row);
    if (!this.isExpandedGrn(row)) return;
    const invoiceId = this.purchaseInvoiceIdForRow(row);
    if (invoiceId) this.loadExpandedPiAttachments(invoiceId);
  }

  /** PI number on the form, used to label picked files (PI-0001/1, PI-0001/2). */
  attachmentPiNumber(): string {
    const field = this.transactionNumberField();
    return field ? this.transactionNumberValue(field) : '';
  }

  openPurchaseInvoiceAttachmentRefs(row: string[]): void {
    const invoiceId = this.purchaseInvoiceIdForRow(row);
    if (!invoiceId) return;
    this.purchaseInvoiceReferenceModalRow.set(row);
    this.purchaseInvoiceReferenceModalOpen.set(true);
    this.loadExpandedPiAttachments(invoiceId, true);
  }

  closePurchaseInvoiceReferenceModal(): void {
    this.purchaseInvoiceReferenceModalOpen.set(false);
    this.purchaseInvoiceReferenceModalRow.set(null);
  }

  onPurchaseInvoiceAttachmentListChange(attachments: PurchaseInvoiceAttachment[]): void {
    const invoiceId = Number(
      this.editingId()
      || attachments.find(attachment => Number(attachment.purchaseInvoiceId || 0) > 0)?.purchaseInvoiceId
      || 0
    );
    if (!invoiceId) return;
    this.expandedPiAttachmentErrors.update(state => ({ ...state, [invoiceId]: '' }));
    this.expandedPiAttachmentLoading.update(state => ({ ...state, [invoiceId]: false }));
    this.expandedPiAttachments.update(state => ({ ...state, [invoiceId]: attachments }));
  }

  onPurchaseInvoiceAttachmentSaveComplete(event: { purchaseInvoiceId: number; attachment: PurchaseInvoiceAttachment | null }): void {
    const invoiceId = Number(event.purchaseInvoiceId || 0);
    if (!invoiceId) return;

    this.expandedPiAttachmentErrors.update(state => ({ ...state, [invoiceId]: '' }));
    this.expandedPiAttachmentLoading.update(state => ({ ...state, [invoiceId]: false }));
    if (event.attachment) {
      this.expandedPiAttachments.update(state => {
        const current = state[invoiceId] || [];
        const withoutDuplicate = current.filter(attachment => Number(attachment.id) !== Number(event.attachment?.id));
        return { ...state, [invoiceId]: [...withoutDuplicate, event.attachment as PurchaseInvoiceAttachment] };
      });
    } else {
      this.loadExpandedPiAttachments(invoiceId, true);
    }

    this.loadApiRecords();
    if (this.pendingPostSaveAttachmentTargetId === invoiceId) {
      this.pendingPostSaveAttachmentTargetId = null;
      this.pendingAttachmentFallbackContext = null;
      this.purchaseInvoiceAttachments?.resetForNewInvoice();
    }
  }

  onPurchaseInvoiceAttachmentSaveFailed(event: { purchaseInvoiceId: number; message: string }): void {
    const invoiceId = Number(event.purchaseInvoiceId || 0);
    if (invoiceId) {
      this.expandedPiAttachmentLoading.update(state => ({ ...state, [invoiceId]: false }));
      this.expandedPiAttachmentErrors.update(state => ({ ...state, [invoiceId]: event.message }));
    }
    if (!invoiceId || this.pendingPostSaveAttachmentTargetId === invoiceId) {
      this.pendingPostSaveAttachmentTargetId = null;
      this.pendingAttachmentFallbackContext = null;
    }
  }

  purchaseInvoiceIsPostedRow(row: string[]): boolean {
    const record = this.purchaseInvoiceRecordForRow(row);
    return String(record?.status || row?.[row.length - 1] || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '') === 'posted';
  }

  purchaseInvoiceAttachmentGridLabel(row: string[]): string {
    if (this.expandedPiAttachmentLoadingForRow(row)) return 'Loading';
    if (this.expandedPiAttachmentErrorForRow(row)) return 'Ref error';
    const invoiceId = this.purchaseInvoiceIdForRow(row);
    if (!invoiceId || !this.expandedPiAttachmentCacheHas(invoiceId)) return 'View Ref';
    const count = this.expandedPiAttachmentRefs(row).length;
    return count ? `${count} Ref${count === 1 ? '' : 's'}` : 'View Ref';
  }

  purchaseInvoiceAttachmentGridTitle(row: string[]): string {
    const label = this.purchaseInvoiceAttachmentGridLabel(row);
    return label === 'View Ref' ? 'Load reference' : 'View reference';
  }

  purchaseInvoiceReferenceModalTitle(): string {
    const row = this.purchaseInvoiceReferenceModalRow();
    return row?.[0] ? `Reference - ${row[0]}` : 'Reference';
  }

  purchaseInvoiceReferenceModalRefs(): PurchaseInvoiceAttachment[] {
    const row = this.purchaseInvoiceReferenceModalRow();
    return row ? this.expandedPiAttachmentRefs(row) : [];
  }

  purchaseInvoiceReferenceModalLoading(): boolean {
    const row = this.purchaseInvoiceReferenceModalRow();
    return !!row && this.expandedPiAttachmentLoadingForRow(row);
  }

  purchaseInvoiceReferenceModalError(): string {
    const row = this.purchaseInvoiceReferenceModalRow();
    return row ? this.expandedPiAttachmentErrorForRow(row) : '';
  }

  expandedPiAttachmentRefs(row: string[]): PurchaseInvoiceAttachment[] {
    const invoiceId = this.purchaseInvoiceIdForRow(row);
    return invoiceId ? (this.expandedPiAttachments()[invoiceId] || []) : [];
  }

  expandedPiAttachmentLoadingForRow(row: string[]): boolean {
    const invoiceId = this.purchaseInvoiceIdForRow(row);
    return !!invoiceId && !!this.expandedPiAttachmentLoading()[invoiceId];
  }

  expandedPiAttachmentErrorForRow(row: string[]): string {
    const invoiceId = this.purchaseInvoiceIdForRow(row);
    return invoiceId ? (this.expandedPiAttachmentErrors()[invoiceId] || '') : '';
  }

  previewExpandedPiAttachment(attachment: PurchaseInvoiceAttachment): void {
    this.expandedAttachmentPreviewOpen.set(true);
    this.expandedAttachmentPreviewLoading.set(true);
    this.expandedAttachmentPreviewError.set('');
    this.expandedAttachmentPreviewName.set(attachment.fileName);
    const kind = this.classifyAttachment(attachment.fileName);
    this.expandedAttachmentPreviewKind.set(kind);

    this.txService.downloadS3File('PurchaseInvoiceAttachment', attachment.fileKey).subscribe({
      next: blob => {
        this.expandedAttachmentPreviewLoading.set(false);
        this.revokeExpandedAttachmentPreviewUrl();
        const url = URL.createObjectURL(blob);
        this.expandedAttachmentPreviewObjectUrl = url;
        if (kind === 'image') {
          this.expandedAttachmentPreviewImgUrl.set(this.sanitizer.bypassSecurityTrustUrl(url));
        } else if (kind === 'pdf') {
          this.expandedAttachmentPreviewFrameUrl.set(this.sanitizer.bypassSecurityTrustResourceUrl(url));
        }
      },
      error: err => {
        this.expandedAttachmentPreviewLoading.set(false);
        this.expandedAttachmentPreviewError.set(this.apiErrorMessage(err, 'Could not load this file for preview.'));
      }
    });
  }

  closeExpandedPiAttachmentPreview(): void {
    this.expandedAttachmentPreviewOpen.set(false);
    this.expandedAttachmentPreviewLoading.set(false);
    this.expandedAttachmentPreviewError.set('');
    this.expandedAttachmentPreviewName.set('');
    this.expandedAttachmentPreviewKind.set(null);
    this.expandedAttachmentPreviewImgUrl.set(null);
    this.expandedAttachmentPreviewFrameUrl.set(null);
    this.expandedAttachmentImageZoom.set(1);
    this.expandedAttachmentImageRotation.set(0);
    this.revokeExpandedAttachmentPreviewUrl();
  }

  zoomExpandedAttachmentImage(step: number): void {
    const next = Math.round((this.expandedAttachmentImageZoom() + step) * 100) / 100;
    this.expandedAttachmentImageZoom.set(Math.min(4, Math.max(0.25, next)));
  }

  rotateExpandedAttachmentImage(): void {
    this.expandedAttachmentImageRotation.set((this.expandedAttachmentImageRotation() + 90) % 360);
  }

  downloadExpandedAttachment(): void {
    const url = this.expandedAttachmentPreviewObjectUrl;
    if (!url) return;
    const a = document.createElement('a');
    a.href = url;
    a.download = this.expandedAttachmentPreviewName() || 'attachment';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  printExpandedAttachmentImage(): void {
    const url = this.expandedAttachmentPreviewObjectUrl;
    if (!url) return;
    const frame = document.createElement('iframe');
    frame.style.position = 'fixed';
    frame.style.right = '0';
    frame.style.bottom = '0';
    frame.style.width = '0';
    frame.style.height = '0';
    frame.style.border = '0';
    document.body.appendChild(frame);
    const doc = frame.contentDocument;
    const win = frame.contentWindow;
    if (!doc || !win) {
      frame.remove();
      return;
    }
    const rotation = this.expandedAttachmentImageRotation();
    const sideways = rotation === 90 || rotation === 270;
    doc.open();
    doc.write(`<!doctype html><html><head><title></title><style>
      @page { margin: 10mm; }
      html, body { margin: 0; padding: 0; height: 100%; }
      body { display: flex; align-items: center; justify-content: center; }
      img { max-width: ${sideways ? '100vh' : '100%'}; max-height: ${sideways ? '100vw' : '100vh'}; object-fit: contain; transform: rotate(${rotation}deg); }
    </style></head><body><img id="print-img" /></body></html>`);
    doc.close();
    const img = doc.getElementById('print-img') as HTMLImageElement;
    const cleanup = () => setTimeout(() => frame.remove(), 1000);
    img.onload = () => {
      win.focus();
      win.print();
      cleanup();
    };
    img.onerror = cleanup;
    img.src = url;
  }

  override ngOnDestroy(): void {
    this.closeExpandedPiAttachmentPreview();
    super.ngOnDestroy?.();
  }

  protected override afterConfigRecordSaved(savedRecord: any, payload: Record<string, any>, forceDocumentStatus?: 'draft' | 'posted' | 'sent'): void {
    super.afterConfigRecordSaved(savedRecord, payload, forceDocumentStatus);
    // Post PI (not Save Draft) opens the posted PI as a PDF in a new browser
    // tab, the same document the grid's PDF button prints. The saved record from the API
    // already carries the lines, so no row has to be expanded first.
    if (forceDocumentStatus === 'posted' && (savedRecord?.items || []).length) {
      this.printAutoGeneratedDocument('purchaseInvoice', savedRecord);
    }
    const savedId = this.savedPurchaseInvoiceId(savedRecord);
    this.closePurchaseInvoiceReferenceModal();
    this.closeExpandedPiAttachmentPreview();
    if (!this.purchaseInvoiceAttachments?.hasPendingAttachment()) {
      this.pendingPostSaveAttachmentTargetId = null;
      this.pendingAttachmentFallbackContext = null;
      return;
    }
    if (!savedId) {
      const fallback = this.pendingAttachmentFallbackContext;
      if (fallback) {
        this.resolvePendingAttachmentAfterSave(fallback);
      } else {
        this.purchaseInvoiceAttachments.setPendingAttachmentMessage('Invoice saved, but the saved PI id was not returned. Reopen the saved PI and attach again.');
      }
      return;
    }
    this.pendingAttachmentFallbackContext = null;
    this.pendingPostSaveAttachmentTargetId = savedId;
    this.expandedPiAttachmentErrors.update(state => ({ ...state, [savedId]: '' }));
    this.purchaseInvoiceAttachments.attachPendingToPurchaseInvoice(savedId);
  }

  override savePurchaseInvoiceDraft(): void {
    if (!this.ensurePurchaseInvoiceAttachmentPresent()) return;
    this.pendingAttachmentFallbackContext = this.preparePendingAttachmentSave();
    super.savePurchaseInvoiceDraft();
  }

  override postPurchaseInvoice(): void {
    if (!this.ensurePurchaseInvoiceAttachmentPresent()) return;
    this.pendingAttachmentFallbackContext = this.preparePendingAttachmentSave();
    super.postPurchaseInvoice();
  }

  // Grid "Post" on a saved draft row: the draft must already have at least
  // one Attachment PI Ref saved against it, otherwise posting is blocked.
  override postPurchaseInvoiceRecordByRow(row: string[]): void {
    const invoiceId = this.purchaseInvoiceIdForRow(row);
    if (!invoiceId) {
      super.postPurchaseInvoiceRecordByRow(row);
      return;
    }
    this.txService.getPurchaseInvoiceAttachments(invoiceId).subscribe({
      next: res => {
        if ((res.data || []).length) {
          super.postPurchaseInvoiceRecordByRow(row);
          return;
        }
        this.saveMsg.set('');
        this.saveError.set('Attachment PI Ref is mandatory. Click Edit, attach the PI file, then Post.');
      },
      error: err => {
        this.saveMsg.set('');
        this.saveError.set(this.apiErrorMessage(err, 'Could not verify Attachment PI Ref. Try again.'));
      }
    });
  }

  // Attachment PI Ref is mandatory on Purchase Invoice: Save Draft / Post are
  // blocked until a file is picked (new PI) or one is already saved (edit).
  private ensurePurchaseInvoiceAttachmentPresent(): boolean {
    if (this.purchaseInvoiceIsPostedForm()) return true; // base handles posted-form messages
    const panel = this.purchaseInvoiceAttachments;
    if (!panel) return true;
    if (panel.isBusy()) {
      this.saveMsg.set('');
      this.saveError.set('Attachment PI Ref is still loading, compressing or uploading. Please wait and try again.');
      return false;
    }
    if (!panel.hasAnyAttachment()) {
      panel.showRequiredError(true);
      this.saveMsg.set('');
      this.saveError.set('Attachment PI Ref is mandatory. Attach the PI file before saving.');
      return false;
    }
    panel.showRequiredError(false);
    return true;
  }

  private purchaseInvoiceRecordForRow(row: string[]): any | null {
    const piNo = String(row?.[0] || '').trim();
    if (!piNo) return null;
    return this.savedRecordObjects().find(record =>
      String(record?.pi_number ?? record?.piNumber ?? '').trim() === piNo
    ) || null;
  }

  private purchaseInvoiceIdForRow(row: string[]): number | null {
    const id = Number(this.purchaseInvoiceRecordForRow(row)?.id || 0);
    return Number.isFinite(id) && id > 0 ? id : null;
  }

  private expandedPiAttachmentCacheHas(invoiceId: number): boolean {
    return Object.prototype.hasOwnProperty.call(this.expandedPiAttachments(), invoiceId);
  }

  private loadExpandedPiAttachments(invoiceId: number, force = false): void {
    if (this.expandedPiAttachmentLoading()[invoiceId]) return;
    if (!force && this.expandedPiAttachmentCacheHas(invoiceId)) return;
    this.expandedPiAttachmentLoading.update(state => ({ ...state, [invoiceId]: true }));
    this.expandedPiAttachmentErrors.update(state => ({ ...state, [invoiceId]: '' }));
    this.txService.getPurchaseInvoiceAttachments(invoiceId).subscribe({
      next: res => {
        this.expandedPiAttachmentLoading.update(state => ({ ...state, [invoiceId]: false }));
        this.expandedPiAttachments.update(state => ({ ...state, [invoiceId]: res.data || [] }));
      },
      error: err => {
        this.expandedPiAttachmentLoading.update(state => ({ ...state, [invoiceId]: false }));
        this.expandedPiAttachmentErrors.update(state => ({ ...state, [invoiceId]: this.apiErrorMessage(err, 'Could not load attachment PI refs.') }));
      }
    });
  }

  private classifyAttachment(fileName: string): 'image' | 'pdf' | 'other' {
    const ext = (fileName.split('.').pop() || '').toLowerCase();
    if (['jpg', 'jpeg', 'png'].includes(ext)) return 'image';
    if (ext === 'pdf') return 'pdf';
    return 'other';
  }

  private revokeExpandedAttachmentPreviewUrl(): void {
    if (!this.expandedAttachmentPreviewObjectUrl) return;
    URL.revokeObjectURL(this.expandedAttachmentPreviewObjectUrl);
    this.expandedAttachmentPreviewObjectUrl = null;
  }

  private savedPurchaseInvoiceId(savedRecord: any): number {
    const id = Number(
      savedRecord?.id
      ?? savedRecord?.purchaseInvoiceId
      ?? savedRecord?.purchase_invoice_id
      ?? savedRecord?.piId
      ?? savedRecord?.pi_id
      ?? this.editingId()
      ?? 0
    );
    return Number.isFinite(id) && id > 0 ? id : 0;
  }

  private preparePendingAttachmentSave(): PendingPurchaseInvoiceAttachmentSaveContext | null {
    const attachmentPanel = this.purchaseInvoiceAttachments;
    if (!attachmentPanel?.hasPendingAttachment()) return null;
    return {
      existingId: this.editingId(),
      beforeIds: new Set(this.savedRecordObjects().map(record => Number(record?.id)).filter(id => Number.isFinite(id) && id > 0)),
      payload: this.buildPayload()
    };
  }

  private resolvePendingAttachmentAfterSave(context: PendingPurchaseInvoiceAttachmentSaveContext): void {
    if (this.pendingAttachmentResolveTimer) {
      clearTimeout(this.pendingAttachmentResolveTimer);
      this.pendingAttachmentResolveTimer = null;
    }

    let attempts = 0;
    const tick = () => {
      attempts += 1;
      if (!this.purchaseInvoiceAttachments?.hasPendingAttachment()) return;
      if (this.isSaving()) {
        this.pendingAttachmentResolveTimer = setTimeout(tick, 250);
        return;
      }
      if (this.saveError()) return;

      const existingId = Number(context.existingId || 0);
      if (existingId > 0) {
        this.pendingPostSaveAttachmentTargetId = existingId;
        this.expandedPiAttachmentErrors.update(state => ({ ...state, [existingId]: '' }));
        this.purchaseInvoiceAttachments.attachPendingToPurchaseInvoice(existingId);
        return;
      }

      const localMatch = this.findSavedPurchaseInvoiceForPendingAttachment(this.savedRecordObjects(), context);
      if (localMatch) {
        this.reopenSavedPurchaseInvoiceAndAttach(localMatch);
        return;
      }

      this.txService.getPurchaseInvoices(undefined, this.currentSegmentId).subscribe({
        next: res => {
          const records = Array.isArray(res.data) ? res.data : [];
          if (records.length) this.savedRecordObjects.set(records);
          const match = this.findSavedPurchaseInvoiceForPendingAttachment(records, context);
          if (match) {
            this.reopenSavedPurchaseInvoiceAndAttach(match);
            return;
          }
          if (attempts < 20) {
            this.pendingAttachmentResolveTimer = setTimeout(tick, 350);
          } else {
            this.purchaseInvoiceAttachments?.setPendingAttachmentMessage('Draft saved. Click Edit on the saved PI to finish attaching the selected file.');
          }
        },
        error: err => {
          if (attempts < 20) {
            this.pendingAttachmentResolveTimer = setTimeout(tick, 500);
          } else {
            this.purchaseInvoiceAttachments?.setPendingAttachmentMessage(this.apiErrorMessage(err, 'Draft saved, but the attachment could not be linked yet. Click Edit and attach again.'));
          }
        }
      });
    };

    this.pendingAttachmentResolveTimer = setTimeout(tick, 250);
  }

  private findSavedPurchaseInvoiceForPendingAttachment(records: any[], context: PendingPurchaseInvoiceAttachmentSaveContext): any | null {
    const normalize = (value: any) => String(value ?? '').trim().toLowerCase();
    const piNo = normalize(context.payload['pi_number']);
    const vendorInvoiceNo = normalize(context.payload['vendor_invoice_no']);
    const vendorId = Number(context.payload['vendor_id'] || 0);
    const piDate = normalize(context.payload['pi_date']);

    const candidates = records
      .filter(record => {
        const id = Number(record?.id);
        return Number.isFinite(id) && id > 0 && !context.beforeIds.has(id);
      })
      .sort((a, b) => Number(b?.id || 0) - Number(a?.id || 0));

    return candidates.find(record => piNo && normalize(record?.pi_number ?? record?.piNumber) === piNo)
      || candidates.find(record => vendorInvoiceNo && normalize(record?.vendor_invoice_no ?? record?.vendorInvoiceNo) === vendorInvoiceNo)
      || candidates.find(record => vendorId > 0 && Number(record?.vendor_id ?? record?.vendorId ?? 0) === vendorId && (!piDate || normalize(record?.pi_date ?? record?.piDate) === piDate))
      || candidates[0]
      || null;
  }

  private reopenSavedPurchaseInvoiceAndAttach(record: any): void {
    const savedId = Number(record?.id || 0);
    if (!savedId) return;
    this.pendingPostSaveAttachmentTargetId = savedId;
    this.expandedPiAttachmentErrors.update(state => ({ ...state, [savedId]: '' }));
    this.purchaseInvoiceAttachments?.attachPendingToPurchaseInvoice(savedId);
  }
}
