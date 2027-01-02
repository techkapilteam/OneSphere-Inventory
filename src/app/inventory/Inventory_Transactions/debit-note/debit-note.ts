import { CommonModule } from '@angular/common';
import { Component, ViewChild, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { NgSelectModule } from '@ng-select/ng-select';
import { DatePickerModule } from 'primeng/datepicker';
import { InventoryScreenShell } from '../../Inventory_Shared/inventory-screen-shell/inventory-screen-shell';
import { debitNoteConfig } from '../../Inventory_Shared/inventory-screen.model';
import { InventoryQuickAddModalComponent } from '../../Inventory_Shared/inventory-quick-add-modal/inventory-quick-add-modal.component';
import { AttachmentTarget, InventoryAttachmentsComponent } from '../../Inventory_Shared/inventory-attachments/inventory-attachments.component';

@Component({
  selector: 'app-inventory-debit-note',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule, NgSelectModule, DatePickerModule, InventoryScreenShell, InventoryQuickAddModalComponent, InventoryAttachmentsComponent],
  templateUrl: './debit-note.html'
})
export class InventoryDebitNoteComponent extends InventoryScreenShell {
  override readonly config = debitNoteConfig;

  // Files of the note being entered (not the saved-note popup's box).
  @ViewChild('noteFiles') private noteFiles?: InventoryAttachmentsComponent;
  /** Saved note whose files popup is open. */
  readonly filesNote = signal<AttachmentTarget | null>(null);

  attachmentNoteNumber(): string {
    const field = this.transactionNumberField();
    return field ? this.transactionNumberValue(field) : '';
  }

  /** Saved notes that have files; null when that could not be loaded. */
  private readonly noteIdsWithFiles = signal<Set<number> | null>(new Set());

  override ngOnInit(): void {
    super.ngOnInit();
    this.loadNoteIdsWithFiles();
  }

  loadNoteIdsWithFiles(): void {
    this.txService.getDocIdsWithAttachments('debit_note').subscribe({
      next: res => this.noteIdsWithFiles.set(new Set((res.data ?? []).map(Number))),
      // Unknown: show the icon on every row rather than hide files that exist.
      error: () => this.noteIdsWithFiles.set(null)
    });
  }

  noteHasFiles(row: string[]): boolean {
    return this.noteIdsWithFiles()?.has(this.noteIdForRow(row)) ?? true;
  }

  openNoteFiles(row: string[]): void {
    const id = this.noteIdForRow(row);
    if (id) this.filesNote.set({ id, number: String(row[0] || '').trim() });
  }

  private noteIdForRow(row: string[]): number {
    const number = String(row[0] || '').trim();
    const record = this.savedRecordObjects().find(r => String(r?.debit_note_number ?? r?.debitNoteNumber ?? '').trim() === number);
    return Number(record?.id) || 0;
  }

  override clearConfigForm(): void {
    super.clearConfigForm();
    this.noteFiles?.clear();
  }

  override saveConfigRecord(forceDocumentStatus?: 'draft' | 'posted' | 'sent'): void {
    if (this.noteFiles?.compressing()) {
      this.saveMsg.set('');
      this.saveError.set('The PDF is still being compressed. Please wait and save again.');
      return;
    }
    super.saveConfigRecord(forceDocumentStatus);
  }

  protected override afterConfigRecordSaved(savedRecord: any, payload: Record<string, any>, forceDocumentStatus?: 'draft' | 'posted' | 'sent'): void {
    super.afterConfigRecordSaved(savedRecord, payload, forceDocumentStatus);
    if (!this.noteFiles?.pending().length) return;
    this.noteFiles.uploadPendingTo([{
      id: Number(savedRecord?.id) || 0,
      number: String(savedRecord?.debit_note_number ?? savedRecord?.debitNoteNumber ?? payload['debit_note_number'] ?? '')
    }]).subscribe(failed => {
      if (failed) this.saveError.set(`Debit Note is saved, but ${failed} file(s) were not uploaded. Click Retry under Attachments.`);
    });
  }
}
