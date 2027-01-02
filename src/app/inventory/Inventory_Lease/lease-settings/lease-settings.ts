import { CommonModule } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { InventoryScreenShell } from '../../Inventory_Shared/inventory-screen-shell/inventory-screen-shell';
import { createInventoryToast } from '../../Inventory_Shared/inventory-save-toast/inventory-save-toast.component';
import { leaseSettingsConfig } from '../shared/lease-screen-configs';
import { LeaseService } from '../shared/lease.service';
import { DEFAULT_LEASE_SETTINGS, LeaseChargeItem, LeaseSettings } from '../shared/lease.models';

/**
 * Lease Settings (359). The Meter Types master is gone: a meter is a metered
 * service of Product Master (Service, Metered = Yes; its UOM is the meter unit).
 * This screen keeps the company lease settings and lists the metered services.
 * Route: /dashboard/inventory/lease/lease-settings (permission INV_LEASE_METER_MASTER).
 */
@Component({
  selector: 'app-inventory-lease-settings',
  standalone: true,
  imports: [CommonModule, FormsModule, InventoryScreenShell],
  templateUrl: './lease-settings.html',
  styleUrl: './lease-settings.scss'
})
export class InventoryLeaseSettingsComponent implements OnInit {
  readonly config = leaseSettingsConfig;

  private readonly api = inject(LeaseService);
  private readonly toast = createInventoryToast();

  // ── settings ──────────────────────────────────────────────────────────────
  readonly settings = signal<LeaseSettings>({ ...DEFAULT_LEASE_SETTINGS });
  readonly settingsSaving = signal(false);

  // ── metered services (read-only; set in Product Master) ───────────────────
  readonly chargeItems = signal<LeaseChargeItem[]>([]);
  readonly chargeItemsLoading = signal(false);
  readonly meteredServices = computed(() => this.chargeItems().filter(c => c.isMetered));
  readonly rentServices = computed(() => this.chargeItems().filter(c => !c.isMetered));

  ngOnInit(): void {
    this.loadSettings();
    this.loadChargeItems();
  }

  loadChargeItems(): void {
    this.chargeItemsLoading.set(true);
    this.api.getChargeItems().subscribe({
      next: res => { this.chargeItemsLoading.set(false); this.chargeItems.set(res.data ?? []); },
      error: err => { this.chargeItemsLoading.set(false); this.toast.error(LeaseService.errorMessage(err)); }
    });
  }

  // ── settings ──────────────────────────────────────────────────────────────
  loadSettings(): void {
    this.api.getSettings().subscribe({
      next: res => this.settings.set({ ...DEFAULT_LEASE_SETTINGS, ...(res.data ?? {}) }),
      error: err => this.toast.error(LeaseService.errorMessage(err))
    });
  }

  setSetting<K extends keyof LeaseSettings>(key: K, value: LeaseSettings[K]): void {
    this.settings.update(s => ({ ...s, [key]: value }));
  }

  saveSettings(): void {
    const s = this.settings();
    const prefixOk = (p: string) => /^[A-Za-z0-9]{1,10}$/.test(p.trim());
    if (!prefixOk(s.contractPrefix) || !prefixOk(s.challanPrefix)) {
      this.toast.error('Prefixes use letters and digits only (up to 10).');
      return;
    }
    this.settingsSaving.set(true);
    this.api.saveSettings({ ...s, contractPrefix: s.contractPrefix.trim(), challanPrefix: s.challanPrefix.trim(),
                            challanTerms: (s.challanTerms ?? '').trim() }).subscribe({
      next: res => {
        this.settingsSaving.set(false);
        this.settings.set({ ...DEFAULT_LEASE_SETTINGS, ...(res.data ?? {}) });
        this.toast.success('Lease settings saved.');
      },
      error: err => { this.settingsSaving.set(false); this.toast.error(LeaseService.errorMessage(err)); }
    });
  }
}