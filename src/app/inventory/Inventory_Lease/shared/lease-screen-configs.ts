import { InventoryScreenConfig } from '../../Inventory_Shared/inventory-screen.model';

/* Lease & Meter Billing (v2) screen configs: the shared shell shows the guide panel from these.
   Later phases add the contract, handover / return, readings, billing and reports configs here. */

export const leaseMeterTypesConfig: InventoryScreenConfig = {
  key: 'leaseMeterTypes',
  title: 'Meter Types',
  subtitle: 'The counters your leased assets have (B/W copies, colour copies, running hours, kWh ...) and the company lease settings.',
  kind: 'master',
  icon: 'pi pi-gauge',
  dependsOn: [
    { name: 'Lease & Meter Billing switched on (Optional Features)', status: 'Required' }
  ],
  outputImpact: 'Meter types are picked for each leased asset in Lease Contracts; settings decide part-period rent, reading verification and invoice status.',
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
    { name: 'Charge items: Service marked "Can Be a Rent / Usage Charge"', status: 'Required' },
    { name: 'Meter Types', status: 'Required' }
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
  subtitle: 'Each running contract with its next period: preview the rent and usage lines, then create the bills as draft Sales Invoices.',
  kind: 'transaction',
  icon: 'pi pi-receipt',
  dependsOn: [
    { name: 'Assets handed over', status: 'Required' },
    { name: 'Verified meter readings (for usage)', status: 'Required' }
  ],
  outputImpact: 'Creates draft Sales Invoices (one per contract, or per customer). Post them in Sales Invoice; cancelling a draft releases its period and readings.',
  fields: []
};