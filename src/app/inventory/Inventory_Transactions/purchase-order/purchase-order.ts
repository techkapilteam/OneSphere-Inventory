import { CommonModule } from '@angular/common';
import { Component } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { NgSelectModule } from '@ng-select/ng-select';
import { DatePickerModule } from 'primeng/datepicker';
import { InventoryScreenShell } from '../../Inventory_Shared/inventory-screen-shell/inventory-screen-shell';
import { purchaseOrderConfig } from '../../Inventory_Shared/inventory-screen.model';
import { InventoryQuickAddModalComponent } from '../../Inventory_Shared/inventory-quick-add-modal/inventory-quick-add-modal.component';
import { InventoryLineProductPickerComponent } from '../../Inventory_Shared/inventory-line-product-picker/inventory-line-product-picker.component';

@Component({
  selector: 'app-inventory-purchase-order',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule, NgSelectModule, DatePickerModule, InventoryScreenShell, InventoryQuickAddModalComponent, InventoryLineProductPickerComponent],
  templateUrl: './purchase-order.html',
  styles: [`
    /* Same as Sales Order: the product cell holds only the compact picker button. */
    :host ::ng-deep .purchase-order-line-grid .erp-table.compact th.inventory-line-col-product,
    :host ::ng-deep .purchase-order-line-grid .erp-table.compact td.inventory-line-col-product {
      min-width: 190px;
      width: 190px;
    }
  `]
})
export class InventoryPurchaseOrderComponent extends InventoryScreenShell {
  override readonly config = purchaseOrderConfig;
}