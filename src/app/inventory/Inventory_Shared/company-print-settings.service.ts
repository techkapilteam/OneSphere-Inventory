import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, catchError, map, of, shareReplay } from 'rxjs';
import { currentAccessToken } from '../../core/host/host-bridge';

/** 364: invoice print settings of the logged-in company. */
export interface CompanyPrintSettings {
  signatureImage: string | null;
  stampImage: string | null;
  showTerms: boolean;
  showBalance: boolean;
}

const DEFAULTS: CompanyPrintSettings = { signatureImage: null, stampImage: null, showTerms: true, showBalance: true };

/**
 * Reads api/inventory/print-settings once per company and keeps it for the session.
 * A failed call gives the defaults (no signature / stamp, terms shown), so printing never stops.
 */
@Injectable({ providedIn: 'root' })
export class CompanyPrintSettingsService {
  private readonly http = inject(HttpClient);
  private cache: { key: string; settings$: Observable<CompanyPrintSettings> } | null = null;

  get(): Observable<CompanyPrintSettings> {
    const key = sessionStorage.getItem('CompanyDetails') || '';   // a company switch reloads
    if (!this.cache || this.cache.key !== key) {
      const url = `${sessionStorage.getItem('apiURL') || ''}/inventory/print-settings`;
      const settings$ = this.http.get<any>(url, { headers: new HttpHeaders({ Authorization: `Bearer ${currentAccessToken()}` }) }).pipe(
        map(res => {
          const d = res?.data ?? {};
          return {
            signatureImage: d.signatureImage ?? d.signature_image ?? null,
            stampImage: d.stampImage ?? d.stamp_image ?? null,
            showTerms: (d.showTerms ?? d.show_terms) !== false,
            showBalance: (d.showBalance ?? d.show_balance) !== false
          } as CompanyPrintSettings;
        }),
        catchError(() => of(DEFAULTS)),
        shareReplay(1)
      );
      this.cache = { key, settings$ };  
    }
    return this.cache.settings$;
  }
}