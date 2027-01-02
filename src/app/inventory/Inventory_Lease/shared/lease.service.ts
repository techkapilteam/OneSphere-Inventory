import { HttpClient, HttpHeaders, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { currentAccessToken } from '../../../core/host/host-bridge';
import {
  LeasableAsset, LeaseApiResponse, LeaseChargeItem, LeaseContract, LeaseContractListItem, LeaseContractRequest,
  LeaseBill, LeaseBillPreview, LeaseDueRow, LeaseGenerateRequest, LeaseGenerateResult,
  LeaseMovement, LeaseMovementRequest, LeaseReadingSheetRow, LeaseSettings, LeaseStatusAction, MeterReading,
  MeterReadingInput, LeaseRenewRequest,LeaseAmendment,LeaseAmendmentRequest,LeaseDepositRequest,LeaseDepositSummary,
  RentalConversion, RentalConversionOptions, RentalConversionRequest, RentalConversionResult,LeaseAttachment,LeaseMovementPhotoGroup
} from './lease.models';

/** HTTP access to api/inventory/lease (Lease & Meter Billing v2). Later phases add their calls here. */
@Injectable({ providedIn: 'root' })
export class LeaseService {
  private readonly http = inject(HttpClient);

  private url(path: string): string {
    return `${sessionStorage.getItem('apiURL') || ''}/inventory/lease/${path}`;
  }

  private headers(): HttpHeaders {
    return new HttpHeaders({ Authorization: `Bearer ${currentAccessToken()}` });
  }

  private params(query?: Record<string, string | number | boolean | null | undefined>): HttpParams {
    let p = new HttpParams();
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== null && v !== undefined && v !== '') p = p.set(k, String(v));
    }
    return p;
  }

  /** A readable message from a failed call: API { message }, or the first validation error. */
  static errorMessage(err: any): string {
    const body = err?.error;
    if (body?.message) return body.message;
    const errors = body?.errors as Record<string, string[]> | undefined;
    const first = errors ? Object.values(errors).flat()[0] : null;
    return first || err?.message || 'Request failed.';
  }

  // ── settings ──────────────────────────────────────────────────────────────
  getSettings(): Observable<LeaseApiResponse<LeaseSettings>> {
    return this.http.get<LeaseApiResponse<LeaseSettings>>(this.url('settings'), { headers: this.headers() });
  }

  saveSettings(settings: Partial<LeaseSettings>): Observable<LeaseApiResponse<LeaseSettings>> {
    return this.http.put<LeaseApiResponse<LeaseSettings>>(this.url('settings'), settings, { headers: this.headers() });
  }

  // ── contracts (phase 2) ───────────────────────────────────────────────────
  getContracts(query?: { status?: string; customerId?: number; search?: string }): Observable<LeaseApiResponse<LeaseContractListItem[]>> {
    return this.http.get<LeaseApiResponse<LeaseContractListItem[]>>(this.url('contracts'), { headers: this.headers(), params: this.params(query) });
  }

  getContract(id: number): Observable<LeaseApiResponse<LeaseContract>> {
    return this.http.get<LeaseApiResponse<LeaseContract>>(this.url(`contracts/${id}`), { headers: this.headers() });
  }

  saveContract(body: LeaseContractRequest, id?: number | null): Observable<LeaseApiResponse<LeaseContract>> {
    return id
      ? this.http.put<LeaseApiResponse<LeaseContract>>(this.url(`contracts/${id}`), body, { headers: this.headers() })
      : this.http.post<LeaseApiResponse<LeaseContract>>(this.url('contracts'), body, { headers: this.headers() });
  }

  setContractStatus(id: number, action: LeaseStatusAction,
                    extra?: { date?: string; reason?: string; charge?: number; endDate?: string }): Observable<LeaseApiResponse<LeaseContract>> {
    return this.http.post<LeaseApiResponse<LeaseContract>>(this.url(`contracts/${id}/status`), { action, ...(extra ?? {}) }, { headers: this.headers() });
  }

  renewContract(id: number, body: LeaseRenewRequest): Observable<LeaseApiResponse<LeaseContract>> {
    return this.http.post<LeaseApiResponse<LeaseContract>>(this.url(`contracts/${id}/renew`), body, { headers: this.headers() });
  }
    // ── amendments (phase 6c) ─────────────────────────────────────────────────
  saveAmendment(contractId: number, body: LeaseAmendmentRequest): Observable<LeaseApiResponse<LeaseAmendment[]>> {
    return this.http.post<LeaseApiResponse<LeaseAmendment[]>>(this.url(`contracts/${contractId}/amendments`), body, { headers: this.headers() });
  }

  cancelAmendment(id: number): Observable<LeaseApiResponse<LeaseAmendment[]>> {
    return this.http.post<LeaseApiResponse<LeaseAmendment[]>>(this.url(`amendments/${id}/cancel`), {}, { headers: this.headers() });
  }

    // ── security deposit (phase 6d) ───────────────────────────────────────────
  saveDeposit(contractId: number, body: LeaseDepositRequest): Observable<LeaseApiResponse<LeaseDepositSummary>> {
    return this.http.post<LeaseApiResponse<LeaseDepositSummary>>(this.url(`contracts/${contractId}/deposits`), body, { headers: this.headers() });
  }

  cancelDeposit(id: number): Observable<LeaseApiResponse<LeaseDepositSummary>> {
    return this.http.post<LeaseApiResponse<LeaseDepositSummary>>(this.url(`deposits/${id}/cancel`), {}, { headers: this.headers() });
  }

  getLeasableAssets(contractId?: number | null): Observable<LeaseApiResponse<LeasableAsset[]>> {
    return this.http.get<LeaseApiResponse<LeasableAsset[]>>(this.url('assets/leasable'), { headers: this.headers(), params: this.params({ contractId }) });
  }

  getChargeItems(): Observable<LeaseApiResponse<LeaseChargeItem[]>> {
    return this.http.get<LeaseApiResponse<LeaseChargeItem[]>>(this.url('charge-items'), { headers: this.headers() });
  }

  // ── handover / return (phase 3) ───────────────────────────────────────────
  getMovements(contractId?: number | null): Observable<LeaseApiResponse<LeaseMovement[]>> {
    return this.http.get<LeaseApiResponse<LeaseMovement[]>>(this.url('movements'), { headers: this.headers(), params: this.params({ contractId }) });
  }

  getMovement(id: number): Observable<LeaseApiResponse<LeaseMovement>> {
    return this.http.get<LeaseApiResponse<LeaseMovement>>(this.url(`movements/${id}`), { headers: this.headers() });
  }

  saveMovement(body: LeaseMovementRequest): Observable<LeaseApiResponse<LeaseMovement>> {
    return this.http.post<LeaseApiResponse<LeaseMovement>>(this.url('movements'), body, { headers: this.headers() });
  }

  cancelMovement(id: number): Observable<LeaseApiResponse<LeaseMovement>> {
    return this.http.post<LeaseApiResponse<LeaseMovement>>(this.url(`movements/${id}/cancel`), {}, { headers: this.headers() });
  }

  // ── meter readings (phase 4) ──────────────────────────────────────────────
  getReadingSheet(contractId: number): Observable<LeaseApiResponse<LeaseReadingSheetRow[]>> {
    return this.http.get<LeaseApiResponse<LeaseReadingSheetRow[]>>(this.url(`contracts/${contractId}/reading-sheet`), { headers: this.headers() });
  }

  getReadings(query: { contractId?: number; leaseMeterId?: number; status?: string; from?: string; to?: string }): Observable<LeaseApiResponse<MeterReading[]>> {
    return this.http.get<LeaseApiResponse<MeterReading[]>>(this.url('readings'), { headers: this.headers(), params: this.params(query) });
  }

  saveReadings(readingDate: string | null, readings: MeterReadingInput[]): Observable<LeaseApiResponse<MeterReading[]>> {
    return this.http.post<LeaseApiResponse<MeterReading[]>>(this.url('readings'), { readingDate, readings }, { headers: this.headers() });
  }

  verifyReadings(ids: number[]): Observable<LeaseApiResponse<{ verified: number; requested: number }>> {
    return this.http.post<LeaseApiResponse<{ verified: number; requested: number }>>(this.url('readings/verify'), { ids }, { headers: this.headers() });
  }

  voidReading(id: number): Observable<LeaseApiResponse<MeterReading>> {
    return this.http.post<LeaseApiResponse<MeterReading>>(this.url(`readings/${id}/void`), {}, { headers: this.headers() });
  }

  // ── billing (phase 5) ─────────────────────────────────────────────────────
  getDue(customerId?: number | null): Observable<LeaseApiResponse<LeaseDueRow[]>> {
    return this.http.get<LeaseApiResponse<LeaseDueRow[]>>(this.url('billing/due'), { headers: this.headers(), params: this.params({ customerId }) });
  }

  previewBill(contractId: number, periodTo?: string | null): Observable<LeaseApiResponse<LeaseBillPreview>> {
    return this.http.get<LeaseApiResponse<LeaseBillPreview>>(this.url('billing/preview'), { headers: this.headers(), params: this.params({ contractId, periodTo }) });
  }

  generateBills(body: LeaseGenerateRequest): Observable<LeaseApiResponse<LeaseGenerateResult[]>> {
    return this.http.post<LeaseApiResponse<LeaseGenerateResult[]>>(this.url('billing/generate'), body, { headers: this.headers() });
  }

  getBills(query?: { contractId?: number; customerId?: number }): Observable<LeaseApiResponse<LeaseBill[]>> {
    return this.http.get<LeaseApiResponse<LeaseBill[]>>(this.url('bills'), { headers: this.headers(), params: this.params(query) });
  }

  releaseBill(id: number): Observable<LeaseApiResponse<unknown>> {
    return this.http.post<LeaseApiResponse<unknown>>(this.url(`bills/${id}/release`), {}, { headers: this.headers() });
  }

  cancelBillInvoice(id: number): Observable<LeaseApiResponse<unknown>> {
    return this.http.post<LeaseApiResponse<unknown>>(this.url(`bills/${id}/cancel-invoice`), {}, { headers: this.headers() });
  }

  // ── convert to lease asset / back to own use (363) ────────────────────────
  /** Products that can be converted at the user's branch (for the direction), the serials of productId, and the categories. */
  getRentalConversionOptions(direction: 'to_lease' | 'own_use', productId?: number | null): Observable<LeaseApiResponse<RentalConversionOptions>> {
    return this.http.get<LeaseApiResponse<RentalConversionOptions>>(this.url('rental-conversions/options'),
      { headers: this.headers(), params: this.params({ direction, productId }) });
  }

  getRentalConversions(query?: { direction?: string | null; from?: string | null; to?: string | null; status?: string | null; search?: string | null }): Observable<LeaseApiResponse<RentalConversion[]>> {
    return this.http.get<LeaseApiResponse<RentalConversion[]>>(this.url('rental-conversions'), { headers: this.headers(), params: this.params(query) });
  }

  saveRentalConversion(body: RentalConversionRequest): Observable<LeaseApiResponse<RentalConversionResult>> {
    return this.http.post<LeaseApiResponse<RentalConversionResult>>(this.url('rental-conversions'), body, { headers: this.headers() });
  }

  cancelRentalConversion(id: number, reason: string): Observable<LeaseApiResponse<RentalConversionResult>> {
    return this.http.post<LeaseApiResponse<RentalConversionResult>>(this.url(`rental-conversions/${id}/cancel`), { reason }, { headers: this.headers() });
  }
    // ── 367: contract file(s) ─────────────────────────────────────────────────
  getContractAttachments(contractId: number): Observable<LeaseApiResponse<LeaseAttachment[]>> {
    return this.http.get<LeaseApiResponse<LeaseAttachment[]>>(this.url(`contracts/${contractId}/attachments`), { headers: this.headers() });
  }

  uploadContractAttachment(contractId: number, file: File): Observable<LeaseApiResponse<LeaseAttachment>> {
    const form = new FormData();
    form.append('files', file, file.name);
    return this.http.post<LeaseApiResponse<LeaseAttachment>>(this.url(`contracts/${contractId}/attachments/upload`), form, { headers: this.headers() });
  }

  deleteContractAttachment(contractId: number, attachmentId: number): Observable<LeaseApiResponse<unknown>> {
    return this.http.delete<LeaseApiResponse<unknown>>(this.url(`contracts/${contractId}/attachments/${attachmentId}`), { headers: this.headers() });
  }

  /** Same endpoint the Purchase Invoice uses to show its files. */
  downloadContractAttachment(fileKey: string): Observable<Blob> {
    return this.http.get(`${sessionStorage.getItem('apiURL') || ''}/Accounts/DownloadImage/LeaseContractAttachment/${encodeURIComponent(fileKey)}`,
      { headers: this.headers(), responseType: 'blob' });
  }

    // ── 369: photos of the assets on a challan / return note ──────────────────
  getMovementPhotos(movementId: number): Observable<LeaseApiResponse<LeaseMovementPhotoGroup[]>> {
    return this.http.get<LeaseApiResponse<LeaseMovementPhotoGroup[]>>(this.url(`movements/${movementId}/photos`), { headers: this.headers() });
  }

  uploadMovementPhoto(movementItemId: number, file: File): Observable<LeaseApiResponse<LeaseAttachment>> {
    const form = new FormData();
    form.append('files', file, file.name);
    return this.http.post<LeaseApiResponse<LeaseAttachment>>(this.url(`movements/items/${movementItemId}/photos/upload`), form, { headers: this.headers() });
  }

  deleteMovementPhoto(movementItemId: number, photoId: number): Observable<LeaseApiResponse<unknown>> {
    return this.http.delete<LeaseApiResponse<unknown>>(this.url(`movements/items/${movementItemId}/photos/${photoId}`), { headers: this.headers() });
  }

  downloadMovementPhoto(fileKey: string): Observable<Blob> {
    return this.http.get(`${sessionStorage.getItem('apiURL') || ''}/Accounts/DownloadImage/LeaseMovementPhotos/${encodeURIComponent(fileKey)}`,
      { headers: this.headers(), responseType: 'blob' });
  }
}