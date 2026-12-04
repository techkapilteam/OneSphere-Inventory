import { CommonModule } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { InventoryScreenShell } from '../../Inventory_Shared/inventory-screen-shell/inventory-screen-shell';
import { createInventoryToast } from '../../Inventory_Shared/inventory-save-toast/inventory-save-toast.component';
import { leaseMeterTypesConfig } from '../shared/lease-screen-configs';
import { LeaseService } from '../shared/lease.service';
import {
  DEFAULT_LEASE_SETTINGS, LeaseRecordStatus, LeaseSettings, METER_UNIT_SUGGESTIONS, MeterType, MeterTypeRequest
} from '../shared/lease.models';

interface MeterTypeForm {
  meterName: string;
  unitName: string;
  meterCode: string;
  description: string;
  status: LeaseRecordStatus;
}

const BLANK_FORM: MeterTypeForm = { meterName: '', unitName: '', meterCode: '', description: '', status: 'active' };

/** Lease setup: the company's meter types (master) and its lease settings. */
@Component({
  selector: 'app-inventory-lease-meter-types',
  standalone: true,
  imports: [CommonModule, FormsModule, InventoryScreenShell],
  templateUrl: './meter-types.html',
  styleUrl: './meter-types.scss'
})
export class InventoryLeaseMeterTypesComponent implements OnInit {
  readonly config = leaseMeterTypesConfig;
  readonly unitSuggestions = METER_UNIT_SUGGESTIONS;

  private readonly api = inject(LeaseService);
  private readonly toast = createInventoryToast();

  // ── meter types ───────────────────────────────────────────────────────────
  readonly meterTypes = signal<MeterType[]>([]);
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly form = signal<MeterTypeForm>({ ...BLANK_FORM });
  readonly editingId = signal<number | null>(null);
  readonly search = signal('');

  /** The record being edited (its unit is locked once in use). */
  readonly editing = computed(() => this.meterTypes().find(m => m.id === this.editingId()) ?? null);

  readonly filteredMeterTypes = computed(() => {
    const q = this.search().trim().toLowerCase();
    const all = this.meterTypes();
    return q ? all.filter(m => `${m.meterCode} ${m.meterName} ${m.unitName} ${m.status}`.toLowerCase().includes(q)) : all;
  });

  // ── settings ──────────────────────────────────────────────────────────────
  readonly settings = signal<LeaseSettings>({ ...DEFAULT_LEASE_SETTINGS });
  readonly settingsSaving = signal(false);

  ngOnInit(): void {
    this.loadMeterTypes();
    this.loadSettings();
  }

  // ── meter types ───────────────────────────────────────────────────────────
  loadMeterTypes(): void {
    this.loading.set(true);
    this.api.getMeterTypes().subscribe({
      next: res => { this.loading.set(false); this.meterTypes.set(res.data ?? []); },
      error: err => { this.loading.set(false); this.toast.error(LeaseService.errorMessage(err)); }
    });
  }

  setField<K extends keyof MeterTypeForm>(key: K, value: MeterTypeForm[K]): void {
    this.form.update(f => ({ ...f, [key]: value }));
  }

  edit(row: MeterType): void {
    this.editingId.set(row.id);
    this.form.set({
      meterName: row.meterName, unitName: row.unitName, meterCode: row.meterCode,
      description: row.description ?? '', status: row.status
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  clear(): void {
    this.editingId.set(null);
    this.form.set({ ...BLANK_FORM });
  }

  private validate(f: MeterTypeForm): string | null {
    if (!f.meterName.trim()) return 'Enter the meter type name (e.g. B/W copies).';
    if (!f.unitName.trim()) return 'Enter the unit the meter counts (e.g. copies, hours, kWh).';
    const name = f.meterName.trim().toLowerCase();
    if (this.meterTypes().some(m => m.id !== this.editingId() && m.meterName.trim().toLowerCase() === name)) {
      return `A meter type named "${f.meterName.trim()}" already exists.`;
    }
    return null;
  }

  save(): void {
    const f = this.form();
    const problem = this.validate(f);
    if (problem) { this.toast.error(problem); return; }

    const body: MeterTypeRequest = {
      meterName: f.meterName.trim(),
      unitName: f.unitName.trim(),
      meterCode: f.meterCode.trim() || null,
      description: f.description.trim() || null,
      status: f.status
    };
    const id = this.editingId();
    this.saving.set(true);
    this.api.saveMeterType(body, id).subscribe({
      next: res => {
        this.saving.set(false);
        this.toast.success(`${res.data?.meterName ?? 'Meter type'} ${id ? 'updated' : 'saved'} (${res.data?.meterCode ?? ''}).`);
        this.clear();
        this.loadMeterTypes();
      },
      error: err => { this.saving.set(false); this.toast.error(LeaseService.errorMessage(err)); }
    });
  }

  /** Switch a saved meter type active / inactive from the list. */
  toggleStatus(row: MeterType): void {
    const next: LeaseRecordStatus = row.status === 'active' ? 'inactive' : 'active';
    this.api.saveMeterType({
      meterName: row.meterName, unitName: row.unitName, meterCode: row.meterCode,
      description: row.description, status: next
    }, row.id).subscribe({
      next: () => { this.toast.success(`${row.meterName} is now ${next}.`); this.loadMeterTypes(); },
      error: err => this.toast.error(LeaseService.errorMessage(err))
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
    this.api.saveSettings({ ...s, contractPrefix: s.contractPrefix.trim(), challanPrefix: s.challanPrefix.trim() }).subscribe({
      next: res => {
        this.settingsSaving.set(false);
        this.settings.set({ ...DEFAULT_LEASE_SETTINGS, ...(res.data ?? {}) });
        this.toast.success('Lease settings saved.');
      },
      error: err => { this.settingsSaving.set(false); this.toast.error(LeaseService.errorMessage(err)); }
    });
  }
}