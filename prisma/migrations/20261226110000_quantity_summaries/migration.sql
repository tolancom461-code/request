CREATE TABLE `report_quantity_summaries` (
  `kind` VARCHAR(16) NOT NULL,
  `document_id` CHAR(36) NOT NULL,
  `position` INTEGER NOT NULL,
  `occurred_at` DATETIME(3) NOT NULL,
  `number` VARCHAR(200) NOT NULL,
  `branch_id` CHAR(36) NULL,
  `source_branch` VARCHAR(500) NULL,
  `supplier_id` CHAR(36) NULL,
  `supplier` VARCHAR(500) NULL,
  `item_id` CHAR(36) NULL,
  `sku` VARCHAR(250) NULL,
  `name` VARCHAR(500) NOT NULL,
  `unit` VARCHAR(250) NOT NULL,
  `quantity` DECIMAL(48, 12) NOT NULL,
  `request_id` CHAR(36) NULL,
  `sheet_id` CHAR(36) NULL,
  `receipt_id` CHAR(36) NULL,
  `opening_id` CHAR(36) NULL,
  `history_id` CHAR(36) NULL,

  INDEX `qty_branch_id_occurred_at_idx` (`branch_id`, `occurred_at`),
  INDEX `qty_kind_occurred_at_idx` (`kind`, `occurred_at`),
  INDEX `qty_occurred_at_idx` (`occurred_at`),
  INDEX `qty_request_id_idx` (`request_id`),
  INDEX `qty_sheet_id_idx` (`sheet_id`),
  INDEX `qty_receipt_id_idx` (`receipt_id`),
  INDEX `qty_opening_id_idx` (`opening_id`),
  INDEX `qty_history_id_idx` (`history_id`),
  PRIMARY KEY (`kind`, `document_id`, `position`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `report_quantity_summaries` ADD CONSTRAINT `qty_request_fkey` FOREIGN KEY (`request_id`) REFERENCES `requests`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `report_quantity_summaries` ADD CONSTRAINT `qty_sheet_fkey` FOREIGN KEY (`sheet_id`) REFERENCES `warehouse_sheets`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `report_quantity_summaries` ADD CONSTRAINT `qty_receipt_fkey` FOREIGN KEY (`receipt_id`) REFERENCES `purchase_receipts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `report_quantity_summaries` ADD CONSTRAINT `qty_opening_fkey` FOREIGN KEY (`opening_id`) REFERENCES `opening_purchases`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `report_quantity_summaries` ADD CONSTRAINT `qty_history_fkey` FOREIGN KEY (`history_id`) REFERENCES `historical_documents`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
