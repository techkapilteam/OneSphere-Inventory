/* Lease & Meter Billing (v2) - API models (camelCase, as the API returns them).
   Later phases add contract, movement, reading and billing models here. */

/** Envelope returned by every inventory API endpoint. */
export interface LeaseApiResponse<T = unknown> {
  success: boolean;
  message: string;
  data?: T;
}

// ── company lease settings ─────────────────────────────────────────────────
export type LeaseProrataMode = 'days' | 'full';
export type LeaseInvoiceStatus = 'draft' | 'posted';

export interface LeaseSettings {
  prorataMode: LeaseProrataMode;
  verifyOnSave: boolean;
  invoiceStatus: LeaseInvoiceStatus;
  billAfterExpiry: boolean;
  contractPrefix: string;
  challanPrefix: string;
  challanTerms?: string | null;
}

export const DEFAULT_LEASE_SETTINGS: LeaseSettings = {
  prorataMode: 'days',
  verifyOnSave: true,
  invoiceStatus: 'draft',
  billAfterExpiry: false,
  contractPrefix: 'LC',
  challanPrefix: 'LDC',
  challanTerms: null
};

// ── meters (359: a meter is a metered service of Product Master) ─────────────
export type LeaseRecordStatus = 'active' | 'inactive';

// ── contracts (phase 2) ────────────────────────────────────────────────────
export type LeaseBillingCycle = 'monthly' | 'quarterly' | 'half_yearly' | 'yearly';
export type LeaseBillingMode = 'arrears' | 'advance';
export type LeaseContractStatus = 'draft' | 'active' | 'suspended' | 'expired' | 'terminated' | 'closed' | 'cancelled';
export type LeaseAssetStatus = 'planned' | 'on_lease' | 'under_repair' | 'returned' | 'renewed';
export type LeaseStatusAction = 'activate' | 'cancel' | 'suspend' | 'resume' | 'terminate' | 'extend' | 'close';
export interface LeaseSlab { id?: number; fromQty: number | null; toQty: number | null; slabRate: number | null; }

export interface LeaseRate {
  id?: number;
  effectiveFrom: string | null;
  rate: number | null;
  freeQty: number | null;
  minCharge: number | null;
  slabs: LeaseSlab[];
}

export interface LeaseMeter {
  id?: number;
  /** Service name = meter name (359). */
  meterName?: string | null;
  unitName?: string | null;
  /** The metered service (Product Master: Service, Metered = Yes): the meter and its invoice line. */
  chargeProductId: number | null;
  chargeProductName?: string | null;
  openingReading: number | null;
  /** Latest live reading (else the opening reading). */
  lastReading?: number | null;
  status?: string;
  rates: LeaseRate[];
}

export interface LeaseAsset {
  id?: number;
  lineNo?: number;
  productId: number | null;
  productName?: string | null;
  productCode?: string | null;
  serialUnitId: number | null;
  serialNo?: string | null;
  assetRef: string | null;
  siteSameAsCustomer: boolean;
  siteAddress: string | null;
  siteState: string | null;
  siteDistrict: string | null;
  siteCity: string | null;
  sitePincode: string | null;
  rentAmount: number | null;
  rentProductId: number | null;
  rentProductName?: string | null;
  handoverDate?: string | null;
  returnDate?: string | null;
  status?: LeaseAssetStatus;
  meters: LeaseMeter[];
}

export interface LeaseCustomerAddress {
  address: string | null; state: string | null; district: string | null;
  city: string | null; pincode: string | null; gstin: string | null;
}

export interface LeaseSuspension { id: number; fromDate: string; toDate: string | null; reason: string | null; }

export interface LeaseContract {
  id: number;
  contractNo: string;
  contractDate: string;
  customerId: number;
  customerName: string | null;
  customerGstin: string | null;
  customerAddress: LeaseCustomerAddress | null;
  branchId: number | null;
  branchName: string | null;
  segmentId: number | null;
  startDate: string;
  endDate: string | null;
  billingCycle: LeaseBillingCycle;
  billingMode: LeaseBillingMode;
  securityDeposit: number;
  escalationPct: number;
  escalationEveryYears: number;
  pooledFreeUnits: boolean;
  minChargeScope: 'meter' | 'contract';
  contractMinCharge: number;
  status: LeaseContractStatus;
  lastBilledTo: string | null;
    // phase 6
  terminatedOn: string | null;
  terminationReason: string | null;
  terminationCharge: number;
  closedAt: string | null;
  renewedFromId: number | null;
  renewedFromNo: string | null;
  renewedToNo: string | null;
  amendments: LeaseAmendment[];
  nextAmendmentFrom: string | null;
  deposit: LeaseDepositSummary | null;
  rentTotal: number;
  remarks: string | null;
  assets: LeaseAsset[];
  suspensions: LeaseSuspension[];
}

/** 367: one file of a lease contract. */
export interface LeaseAttachment {
  id: number;
  docId: number;
  seqNo?: number | null;
  fileKey: string;
  fileName: string;
  contentType?: string | null;
  fileSizeBytes?: number | null;
  uploadedBy?: number | null;
  createdAt?: string | null;
}

export interface LeaseContractRequest {
  customerId: number | null;
  startDate: string | null;
  endDate: string | null;
  billingCycle: LeaseBillingCycle;
  billingMode: LeaseBillingMode;
  securityDeposit: number;
  escalationPct: number;
  escalationEveryYears: number;
  pooledFreeUnits: boolean;
  minChargeScope: 'meter' | 'contract';
  contractMinCharge: number;
  remarks: string | null;
  segmentId: number | null;
  assets: LeaseAsset[];
}

/** Phase 6b: renewal into a new contract (assets on lease carried over). */
export interface LeaseRenewRequest {
  endDate: string | null;
  escalationPct?: number | null;
  escalationEveryYears?: number | null;
  securityDeposit?: number | null;
  remarks?: string | null;
  assets: { leaseAssetId: number; rentAmount: number }[];
}

/** Phase 6c: a change of rent / meter rate from a billing-period start. */
export interface LeaseAmendment {
  id: number;
  amendmentType: 'rent' | 'rate';
  effectiveFrom: string;
  leaseAssetId: number | null;
  leaseMeterId: number | null;
  assetName: string | null;
  meterName: string | null;
  oldRent: number | null;
  newRent: number | null;
  oldTerms: { rate: number; free_qty: number; min_charge: number; slabs: { from_qty: number; to_qty: number | null; slab_rate: number }[] } | null;
  newTerms: { rate: number; free_qty: number; min_charge: number; slabs: { from_qty: number; to_qty: number | null; slab_rate: number }[] } | null;
  reason: string | null;
  status: 'active' | 'cancelled';
  createdAt: string | null;
  cancelledAt: string | null;
  canCancel: boolean;
}

export interface LeaseAmendmentRequest {
  effectiveFrom: string;
  reason: string;
  changes: (
    { type: 'rent'; leaseAssetId: number; rentAmount: number } |
    { type: 'rate'; leaseMeterId: number; rate: number; freeQty: number; minCharge: number; slabs: { fromQty: number; toQty: number | null; slabRate: number }[] }
  )[];
}

/** Phase 6d: security deposit register. */
export type LeaseDepositType = 'received' | 'refunded' | 'adjusted' | 'carry_in' | 'carry_out';

export interface LeaseDepositEntry {
  id: number;
  entryType: LeaseDepositType;
  entryDate: string;
  amount: number;
  voucherNo: string | null;
  jvNo: string | null;
  reversalJvNo: string | null;
  remarks: string | null;
  status: 'active' | 'cancelled';
  createdAt: string | null;
  cancelledAt: string | null;
}

export interface LeaseDepositSummary {
  agreed: number;
  received: number;
  carriedIn?: number;    // 366: moved in from the renewed contract
  refunded: number;
  adjusted: number;
  carriedOut?: number;   // 366: moved to the renewal
  balance: number;
  entries: LeaseDepositEntry[];
}

export interface LeaseDepositRequest {
  entryType: LeaseDepositType;
  entryDate: string | null;
  amount: number;
  voucherNo?: string | null;
  remarks?: string | null;
}

export const LEASE_DEPOSIT_TYPE_LABELS: Record<LeaseDepositType, string> = {
  received: 'Received', refunded: 'Refunded', adjusted: 'Adjusted against dues',
  carry_in: 'Carried from previous contract', carry_out: 'Carried to renewal'
};

export interface LeaseContractListItem {
  id: number;
  contractNo: string;
  contractDate: string;
  customerId: number;
  customerName: string | null;
  startDate: string;
  endDate: string | null;
  billingCycle: LeaseBillingCycle;
  billingMode: LeaseBillingMode;
  securityDeposit: number;
  status: LeaseContractStatus;
  branchName: string | null;
  lastBilledTo: string | null;
  terminatedOn: string | null;
  terminationCharge: number;
  renewedFromId: number | null;
  renewedFromNo: string | null;
  renewedToNo: string | null;
  depositBalance: number;
  assetCount: number;
  onLeaseCount: number;
  meterCount: number;
  rentTotal: number;
  leaseItems: string | null;
}

export interface LeasableSerial { serialUnitId: number; serialNo: string; branchName: string | null; }
export interface LeasableAsset {
  productId: number; productName: string; productCode: string | null;
  serialTracked: boolean; inStockQty: number; serials: LeasableSerial[];
}
export interface LeaseChargeItem {
  productId: number; productName: string; productCode: string | null;
  hsnSacCode: string | null; gstRate: number | null;
  /** 360: true = a metered service (meter picker); false = rent item picker. */
  isMetered: boolean;
  /** 360: the service's UOM = the meter's unit (e.g. Copies). */
  unitName: string | null;
}

export const LEASE_CYCLE_OPTIONS: { value: LeaseBillingCycle; label: string }[] = [
  { value: 'monthly', label: 'Monthly' }, { value: 'quarterly', label: 'Quarterly' },
  { value: 'half_yearly', label: 'Half-yearly' }, { value: 'yearly', label: 'Yearly' }
];
export const LEASE_MODE_OPTIONS: { value: LeaseBillingMode; label: string }[] = [
  { value: 'arrears', label: 'Arrears (bill after the period)' }, { value: 'advance', label: 'Advance (bill at the start)' }
];
export const LEASE_STATUS_LABELS: Record<string, string> = {
  draft: 'Draft', active: 'Active', suspended: 'Suspended', expired: 'Expired',
  terminated: 'Terminated', closed: 'Closed', cancelled: 'Cancelled',
  planned: 'To hand over', on_lease: 'On lease', under_repair: 'Under repair', returned: 'Returned', renewed: 'Renewed'
};

// ── handover / return (phase 3) ────────────────────────────────────────────
export type LeaseMovementType = 'handover' | 'return';
export type LeaseReturnOutcome = 'in_stock' | 'under_repair';

export interface LeaseMeterReadingInput { leaseMeterId: number; readingValue: number | null; }

export interface LeaseMovementItemRequest {
  leaseAssetId: number;
  serialUnitId?: number | null;
  assetRef?: string | null;
  condition?: string | null;
  outcome?: LeaseReturnOutcome | null;
  openingReadings: LeaseMeterReadingInput[];
  closingReadings: LeaseMeterReadingInput[];
}

export interface LeaseMovementRequest {
  contractId: number;
  movementType: LeaseMovementType;
  movementDate: string;
  transportMode?: string | null;
  vehicleNo?: string | null;
  remarks?: string | null;
  terms?: string | null;
  items: LeaseMovementItemRequest[];
}

export interface LeaseMovementItem {
  id: number;
  sno: number;
  leaseAssetId: number;
  productId: number;
  productName: string | null;
  productCode: string | null;
  serialUnitId: number | null;
  assetRef: string | null;
  condition: string | null;
  outcome: LeaseReturnOutcome | null;
  site: string | null;
  hsnCode?: string | null;
  unitCost?: number | null;
  /** Raw JSON as stored: [{ lease_meter_id, reading_value }]. */
  closingReadings: { lease_meter_id: number; reading_value: number }[] | null;
  openingReadings: { lease_meter_id: number; reading_value: number }[] | null;
}

export interface LeaseMovement {
  id: number;
  movementNo: string;
  movementDate: string;
  movementType: LeaseMovementType;
  contractId: number;
  contractNo: string | null;
  contractStartDate?: string | null;
  contractEndDate?: string | null;
  customerId: number | null;
  customerName: string | null;
  customerGstin: string | null;
  customerAddress: LeaseCustomerAddress | null;
  branchId: number | null;
  branchName: string | null;
  transportMode: string | null;
  vehicleNo: string | null;
  remarks: string | null;
  status: 'posted' | 'cancelled';
  createdAt: string | null;
  cancelledAt: string | null;
  terms?: string | null;
  items: LeaseMovementItem[];
}
/** 369: the photos of one asset on a challan / return note. */
export interface LeaseMovementPhotoGroup {
  movementItemId: number;
  sno: number;
  leaseAssetId: number;
  productName?: string | null;
  serialNo?: string | null;
  assetRef?: string | null;
  photos: LeaseAttachment[];
}

export const LEASE_TRANSPORT_OPTIONS = ['Road', 'Hand Delivery', 'Courier', 'Rail', 'Air'];

// ── meter readings (phase 4) ───────────────────────────────────────────────
export type MeterReadingType = 'normal' | 'estimated' | 'reset' | 'replacement' | 'usage' | 'closing';
export type MeterReadingStatus = 'draft' | 'verified' | 'billed' | 'void';

export interface LeaseReadingSheetRow {
  leaseMeterId: number;
  meterName: string | null;
  unitName: string | null;
  leaseAssetId: number;
  lineNo: number;
  productName: string | null;
  assetRef: string | null;
  handoverDate: string | null;
  openingReading: number;
  lastValue: number | null;
  lastDate: string | null;
  lastType: MeterReadingType | null;
  lastStatus: MeterReadingStatus | null;
  lastReadingId: number | null;
  lastBilled: boolean;
  usesQuantity: boolean;
}

export interface MeterReadingInput {
  id?: number | null;
  leaseMeterId?: number | null;
  readingDate?: string | null;
  readingValue: number | null;
  readingType: Exclude<MeterReadingType, 'closing'>;
  oldMeterFinal?: number | null;
  baselineValue?: number | null;
  remarks?: string | null;
}

export interface MeterReading {
  id: number;
  leaseMeterId: number;
  meterName: string | null;
  unitName: string | null;
  leaseAssetId: number;
  productName: string | null;
  assetRef: string | null;
  contractId: number;
  contractNo: string | null;
  customerName: string | null;
  readingDate: string;
  readingValue: number;
  previousValue: number | null;
  oldMeterFinal: number | null;
  baselineValue: number | null;
  usageQty: number | null;
  readingType: MeterReadingType;
  status: MeterReadingStatus;
  billId: number | null;
  remarks: string | null;
  isLatest: boolean;
  verifiedAt: string | null;
}

export const READING_TYPE_OPTIONS: { value: Exclude<MeterReadingType, 'closing'>; label: string }[] = [
  { value: 'normal', label: 'Normal' },
  { value: 'estimated', label: 'Estimated' },
  { value: 'reset', label: 'Counter reset' },
  { value: 'replacement', label: 'Meter replaced' },
  { value: 'usage', label: 'Quantity used (no counter)' }
];
export const READING_TYPE_LABELS: Record<string, string> = {
  normal: 'Normal', estimated: 'Estimated', reset: 'Reset', replacement: 'Replaced', usage: 'Quantity', closing: 'Closing (return)'
};

// ── billing (phase 5) ──────────────────────────────────────────────────────
export type LeaseDueState = 'ready' | 'check' | 'not_due' | 'nothing' | 'ended';

export interface LeaseDueRow {
  contractId: number;
  contractNo: string;
  customerId: number;
  customerName: string | null;
  billingCycle: string | null;
  billingMode: string | null;
  status: string | null;
  lastBilledTo: string | null;
  endDate: string | null;
  terminatedOn: string | null;
  periodFrom: string;
  periodTo: string;
  cycleEnd: string;
  state: LeaseDueState;
  message: string | null;
  /** Before GST. */
  total: number;
  /** GST on the lines; grandTotal = total + GST. */
  taxTotal?: number;
  grandTotal?: number;
  gstType?: string | null;
  warnings: string[];
  placeOfSupply: string | null;
  leaseItems: string | null;
}

export interface LeaseBillLine {
  id?: number | null;
  lineNo: number;
  lineType: 'rent' | 'usage' | 'slab' | 'minimum' | 'termination' | 'adjustment';
  leaseAssetId: number | null;
  leaseMeterId: number | null;
  productId: number | null;
  productName: string | null;
  description: string | null;
  usageQty: number | null;
  qty: number;
  rate: number;
  amount: number;
  days?: number | null;
  cycleDays?: number | null;
  infoOnly?: boolean | null;
  /** The product's GST % and the line's GST (preview; and kept on billed lines). */
  gstRate?: number | null;
  taxAmount?: number | null;
}

export interface LeaseBillPreview {
  contractId: number;
  contractNo: string;
  customerId: number;
  customerName: string | null;
  customerGstin: string | null;
  placeOfSupply: string | null;
  periodFrom: string;
  periodTo: string;
  cycleStart: string;
  cycleEnd: string;
  /** Before GST. */
  total: number;
  /** 'IGST' (other state) or 'CGST + SGST' (same state as the branch). */
  gstType: string | null;
  taxTotal: number;
  igstAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  /** total + GST = the invoice total. */
  grandTotal: number;
  hasBillable: boolean;
  lines: LeaseBillLine[];
  warnings: string[];
}

export interface LeaseGenerateRequest {
  mode: 'per_contract' | 'per_customer';
  invoiceDate: string | null;
  dueDate?: string | null;
  remarks?: string | null;
    contracts: { contractId: number; periodTo: string | null; expectedTotal: number | null; confirmNothing?: boolean }[];
}

export interface LeaseGenerateResult {
  ok: boolean;
  error: string | null;
  message: string | null;
  contractIds: number[];
  contractNos: string[];
  customerName: string | null;
  billIds: number[];
  invoiceId: number | null;
  invoiceNumber: string | null;
  total: number | null;
  /** Lease Settings "post directly": posted from Lease Billing; else postError says why (left a draft). */
  posted?: boolean;
  postError?: string | null;
}

export interface LeaseBill {
  id: number;
  contractId: number;
  contractNo: string | null;
  customerId: number;
  customerName: string | null;
  periodFrom: string;
  periodTo: string;
  status: 'created' | 'invoiced' | 'released';
  totalAmount: number;
  placeOfSupply: string | null;
  invoiceId: number | null;
  invoiceNumber: string | null;
  invoiceStatus: string | null;
  /** GST and total of the bill (as on its invoice). */
  taxAmount: number;
  invoiceTotal: number;
  createdAt: string | null;
  releasedAt: string | null;
  lines: LeaseBillLine[];
}

export const LEASE_DUE_STATE_LABELS: Record<LeaseDueState, string> = {
  ready: 'Ready', check: 'Ready - check', not_due: 'Not due', nothing: 'Nothing to bill', ended: 'Ended'
};

// ── convert to lease asset / back to own use (363) ─────────────────────────

/** to_lease: Physical Stock / Fixed Asset -> Lease Asset; own_use: Lease Asset -> Fixed Asset; reclass: one-time, in place. */
export type RentalConversionDirection = 'to_lease' | 'own_use' | 'reclass';

export interface RentalConversionProductOption {
  productId: number;
  productName: string;
  productCode: string | null;
  typeName: string | null;
  categoryId: number | null;
  categoryName: string | null;
  serialsInStock: number;
  /** The product it converts to when that exists already (reused; its category is fixed). null = created on save. */
  rentalProductId: number | null;
  rentalProductName: string | null;
  rentalCategoryId: number | null;
  rentalCategoryName: string | null;
}

export interface RentalConversionSerialOption {
  serialUnitId: number;
  serialNo: string;
  branchId: number | null;
  warehouseId: number | null;
}

export interface RentalConversionCategoryOption {
  categoryId: number;
  categoryName: string;
}

export interface RentalConversionOptions {
  products: RentalConversionProductOption[];
  serials: RentalConversionSerialOption[];
  categories: RentalConversionCategoryOption[];
  direction: RentalConversionDirection;
  /** false = no active "Lease Asset" Product Type. */
  leaseTypeOk: boolean;
  /** false = no active own-use Fixed Asset Product Type. */
  ownUseTypeOk: boolean;
}

export interface RentalConversionRequest {
  direction: 'to_lease' | 'own_use';
  conversionDate: string | null;
  productId: number;
  /** Needed on the product's first conversion only. */
  categoryId: number | null;
  serialUnitIds: number[];
  remarks: string | null;
}

export interface RentalConversionResult {
  success: boolean;
  id: number;
  conversionNo: string | null;
  direction: RentalConversionDirection | null;
  rentalProductId: number | null;
  rentalProductName: string | null;
  qty: number;
  totalCost: number;
  jvNo: string | null;
  cancelJvNo: string | null;
  message: string | null;
}

export interface RentalConversionItem {
  id: number;
  lineNo: number;
  serialUnitId: number;
  serialNo: string;
  unitCost: number;
  onLease: boolean;
}

export interface RentalConversion {
  id: number;
  conversionNo: string;
  conversionDate: string;
  direction: RentalConversionDirection;
  sourceTypeName: string | null;
  targetTypeName: string | null;
  branchId: number | null;
  branchName: string | null;
  warehouseId: number | null;
  warehouseName: string | null;
  sourceProductId: number;
  sourceProductName: string | null;
  rentalProductId: number;
  rentalProductName: string | null;
  faCategoryId: number | null;
  faCategoryName: string | null;
  qty: number;
  totalCost: number;
  serialNos: string | null;
  jvNo: string | null;
  status: 'posted' | 'cancelled';
  canCancel: boolean;
  remarks: string | null;
  cancelReason: string | null;
  cancelJvNo: string | null;
  createdAt: string | null;
  cancelledAt: string | null;
  items: RentalConversionItem[];
}