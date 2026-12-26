// E-Way Bill screen types. Data comes from the API through InventoryTransactionsService:
//   GET  /inventory/sales/e-way-bills?type=New|Old&fromDate&toDate&companyId&branchId
//   POST /inventory/sales/e-way-bills/generate { companyCode, companyName, invoices[] }

export type EWayBillStatus = 'pending' | 'generated' | 'cancelled' | 'failed';
export type TransportMode = 'Road' | 'Rail' | 'Air' | 'Ship';
export type VehicleType = 'Regular' | 'ODC';

export interface EWayBillRow {
  invoice_id: number;
  invoice_no: string;
  invoice_date: string;          // yyyy-MM-dd
  dc_id: number | null;          // Delivery Challan the row comes from
  dc_number: string | null;
  dc_date: string | null;
  so_number: string | null;
  customer_name: string;
  customer_gstin: string | null; // null = unregistered (URP)
  to_place: string;
  to_state: string;
  to_pincode: string;
  /** Ship-to street address (invoice ship / delivery address, else customer address). */
  to_address: string;
  total_amount: number;
  irn: string | null;            // e-invoice IRN; required to generate the e-way bill
  has_goods: boolean;            // false = service-only invoice, no e-way bill
  distance_km: number;           // from the last attempt; editable before generating
  driver_name: string | null;    // Delivery Challan Transport Details
  vehicle_name: string | null;

  // Filled once the e-way bill is generated (or from the last failed attempt).
  ewb_no: string | null;
  ewb_date: string | null;       // ISO date-time
  valid_upto: string | null;     // ISO date-time
  transport_mode: TransportMode | null;
  vehicle_type: VehicleType | null;
  vehicle_no: string | null;
  transporter_id: string | null;
  transporter_name: string | null;
  transport_doc_no: string | null;
  transport_doc_date: string | null;

  status: EWayBillStatus;
  error_message: string | null;
  cancel_reason: string | null;
  cancelled_on: string | null;
}

export interface EWayBillTransport {
  transport_mode: TransportMode;
  vehicle_type: VehicleType;
  vehicle_no: string;
  transporter_id: string;
  transporter_name: string;
  transport_doc_no: string;
  transport_doc_date: string | null;  // yyyy-MM-dd
}

export interface EWayBillGenerateRequest {
  invoices: { invoice_id: number; distance_km: number }[];
  transport: EWayBillTransport;
}

/** An e-way bill is required when the consignment value exceeds ₹50,000. */
export const EWAY_BILL_THRESHOLD = 50000;

/**
 * Cancellation is allowed within 24 hours of generation, but the backend has no
 * cancel API yet, so the Cancel action stays hidden until it exists.
 */
export const EWAY_BILL_CANCEL_ENABLED = false;

export function canCancel(row: EWayBillRow): boolean {
  if (!EWAY_BILL_CANCEL_ENABLED || row.status !== 'generated' || !row.ewb_date) return false;
  return Date.now() - new Date(row.ewb_date).getTime() < 24 * 60 * 60 * 1000;
}

/** One goods line of the printable e-way bill. */
export interface EWayBillPrintItem {
  hsnCode: string | null;
  productName: string | null;
  qty: number;
  uom: string | null;
  taxableAmount: number;
  cgstRate: number;
  sgstRate: number;
  igstRate: number;
  cessRate: number;
  cessNonAdvolRate: number;
}

/**
 * Printable e-way bill (GET sales/e-way-bills/{invoiceId}/print). View shows it as the
 * Part-A slip, View with Details as the full e-Way Bill with goods.
 */
export interface EWayBillPrint {
  invoiceId: number;
  invoiceNo: string;
  invoiceDate: string | null;
  docType: string;
  irn: string | null;
  ewbNo: string | null;
  ewbDate: string | null;
  validUpto: string | null;
  status: 'generated' | 'cancelled';
  cancelReason: string | null;
  cancelledAt: string | null;
  supplyType: string;
  subSupplyType: string;
  transactionType: string;
  sellerGstin: string | null;
  sellerName: string | null;
  sellerAddress: string | null;
  sellerPlace: string | null;
  sellerState: string | null;
  sellerPincode: string | null;
  buyerGstin: string | null;
  buyerName: string | null;
  buyerState: string | null;
  shipToAddress: string | null;
  shipToPlace: string | null;
  shipToState: string | null;
  shipToPincode: string | null;
  distanceKm: number | null;
  transMode: string | null;
  vehicleType: string | null;
  vehicleNo: string | null;
  transporterId: string | null;
  transporterName: string | null;
  transDocNo: string | null;
  transDocDate: string | null;
  items: EWayBillPrintItem[];
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  cessAmount: number;
  cessNonAdvolAmount: number;
  otherAmount: number;
  totalInvoiceAmount: number;
}
