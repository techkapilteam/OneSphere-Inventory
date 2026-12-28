import { InventoryScreenConfig } from '../../Inventory_Shared/inventory-screen.model';

/* Lease & Meter Billing (v2) screen configs: the shared shell shows the guide panel from these.
   Later phases add the contract, handover / return, readings, billing and reports configs here. */

export const leaseSettingsConfig: InventoryScreenConfig = {
  key: 'leaseSettings',
  title: 'Lease Settings',
  subtitle: 'Company-wide lease rules. Meters are metered services: Product Master, Service, Metered = Yes (the UOM is the meter unit).',
  kind: 'master',
  icon: 'pi pi-cog',
  dependsOn: [
    { name: 'Lease & Meter Billing switched on (Optional Features)', status: 'Required' },
    { name: 'Metered services in Product Master (e.g. B/W Copy Charges, UOM Copies)', status: 'Required' }
  ],
  outputImpact: 'Settings decide part-period rent, reading verification, invoice status (draft or posted directly) and document prefixes for every lease contract.',
  fields: []
};

export const leaseContractConfig: InventoryScreenConfig = {
  key: 'leaseContract',
  title: 'Lease Contracts',
  subtitle: 'Agreement with a customer: the assets leased, where they stand, their rent per cycle and the meters billed by usage.',
  kind: 'transaction',
  icon: 'pi pi-file-edit',
  dependsOn: [
    { name: 'Customer Master', status: 'Ready' },
    { name: 'Fixed Asset marked "Can Be Leased Out" (Product Master), in stock', status: 'Required' },
    { name: 'Rent item: a Service (Lease Rental by default)', status: 'Required' },
    { name: 'Meters: Services with Metered = Yes in Product Master (UOM = meter unit)', status: 'Required' }
  ],
    outputImpact: 'Active contracts feed Handover / Return, Meter Readings and Lease Billing (which creates the Sales Invoice). ' +
    'A contract past its end date becomes Expired (Extend to continue); Terminate ends it early with an optional charge on the last bill; ' +
    'Close it once the assets are back and the last period is billed.',
  // the shared customer picker (with "+ Add Customer") comes from the screen shell
  fields: [{ key: 'customer', label: 'Customer', type: 'select', options: [], addMaster: 'Customer' }]
};

export const leaseMovementConfig: InventoryScreenConfig = {
  key: 'leaseMovement',
  title: 'Handover / Return',
  subtitle: 'Hand leased assets over to the customer with a Lease Delivery Challan, and take them back with a return note (with the closing meter readings).',
  kind: 'transaction',
  icon: 'pi pi-truck',
  dependsOn: [
    { name: 'Active Lease Contract', status: 'Required' },
    { name: 'Asset in stock at the contract\'s branch (serial in stock)', status: 'Required' }
  ],
  outputImpact: 'Handover takes the asset out of stock (serial on lease) and starts its rent; a return brings it back at the same cost and gives the closing readings for billing.',
  fields: []
};

export const leaseReadingConfig: InventoryScreenConfig = {
  key: 'leaseMeterReading',
  title: 'Meter Readings',
  subtitle: 'Enter the counter each leased asset shows. Usage = this reading minus the last one; a reset or replaced counter, an estimate or a plain quantity are handled too.',
  kind: 'transaction',
  icon: 'pi pi-gauge',
  dependsOn: [
    { name: 'Asset handed over (Handover / Return)', status: 'Required' }
  ],
  outputImpact: 'Verified readings are billed by Lease Billing. Only the latest unbilled reading of a meter can be corrected or voided.',
  fields: []
};

export const leaseBillingConfig: InventoryScreenConfig = {
  key: 'leaseBilling',
  title: 'Lease Billing',
  subtitle: 'Each running contract with its next period: preview the rent and usage lines with GST, then create the Sales Invoices (draft, or posted directly as set in Lease Settings).',
  kind: 'transaction',
  icon: 'pi pi-receipt',
  dependsOn: [
    { name: 'Assets handed over', status: 'Required' },
    { name: 'Verified meter readings (for usage)', status: 'Required' }
  ],
  outputImpact: 'Creates Sales Invoices (one per contract, or per customer): drafts to post in Sales Invoice, or posted at once when Lease Settings says so. Cancelling a draft releases its period and readings.',
  fields: []
};

export const leaseRentalConversionConfig: InventoryScreenConfig = {
  key: 'leaseRentalConversion',
  title: 'Convert to Lease Asset',
  subtitle: 'Only Lease Assets go on a lease contract. Mark a unit as a Lease Asset once (from sale stock or from your own Fixed Assets), ' +
    'or bring a Lease Asset back to own use. Machines bought for renting can be bought directly as Lease Assets.',
  kind: 'transaction',
  icon: 'pi pi-sync',
  dependsOn: [
    { name: 'Serial-tracked unit in stock at your branch (not on a lease contract)', status: 'Required' },
    { name: 'Product Type "Lease Asset"', status: 'Required' },
    { name: 'Naming: if the same model is also traded, the Lease Asset product is "<name> (Lease)" (this screen names new ones so)', status: 'Required' }
  ],
  outputImpact: 'One JV per document, at the unit\'s cost: To Lease Asset = Dr Lease Asset - <category> / Cr <category> - Purchase (sale stock) ' +
    'or Cr Fixed Asset - <category> (own use). Back to own use = Dr Fixed Asset - <category> / Cr Lease Asset - <category>. ' +
    'Sale stock never goes back to stock. Cancel reverses the JV.',
  fields: []
};