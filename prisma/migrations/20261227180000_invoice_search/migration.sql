-- AlterTable
ALTER TABLE `invoice_jobs` ADD COLUMN `provider_response` LONGTEXT NULL;

-- CreateTable
CREATE TABLE `supplier_search_terms` (
    `supplier_id` CHAR(36) NOT NULL,
    `term` CHAR(64) NOT NULL,

    INDEX `supplier_search_terms_supplier_id_idx`(`supplier_id`),
    PRIMARY KEY (`term`, `supplier_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `item_search_terms` (
    `item_id` CHAR(36) NOT NULL,
    `term` CHAR(64) NOT NULL,

    INDEX `item_search_terms_item_id_idx`(`item_id`),
    PRIMARY KEY (`term`, `item_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `supplier_aliases` (
    `id` CHAR(36) NOT NULL,
    `supplier_id` CHAR(36) NOT NULL,
    `name` VARCHAR(250) NOT NULL,
    `name_key` CHAR(64) NOT NULL,
    `manual_key` CHAR(64) NULL,
    `rule_id` CHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `supplier_aliases_manual_key_key`(`manual_key`),
    UNIQUE INDEX `supplier_aliases_rule_id_key`(`rule_id`),
    INDEX `supplier_aliases_supplier_id_idx`(`supplier_id`),
    INDEX `supplier_aliases_name_key_idx`(`name_key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `invoice_match_targets` (
    `invoice_id` CHAR(36) NOT NULL,
    `version` INTEGER NOT NULL,
    `name_key` CHAR(64) NOT NULL,
    `requested_by` CHAR(36) NULL,
    `requested_at` DATETIME(3) NULL,

    INDEX `invoice_match_targets_name_key_idx`(`name_key`),
    INDEX `invoice_match_targets_requested_at_idx`(`requested_at`),
    INDEX `invoice_match_targets_requested_by_idx`(`requested_by`),
    PRIMARY KEY (`invoice_id`, `name_key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `supplier_search_terms` ADD CONSTRAINT `supplier_search_terms_supplier_id_fkey` FOREIGN KEY (`supplier_id`) REFERENCES `suppliers`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `item_search_terms` ADD CONSTRAINT `item_search_terms_item_id_fkey` FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `supplier_aliases` ADD CONSTRAINT `supplier_aliases_supplier_id_fkey` FOREIGN KEY (`supplier_id`) REFERENCES `suppliers`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `supplier_aliases` ADD CONSTRAINT `supplier_aliases_rule_id_fkey` FOREIGN KEY (`rule_id`) REFERENCES `invoice_supplier_rules`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_match_targets` ADD CONSTRAINT `invoice_match_targets_invoice_id_fkey` FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_match_targets` ADD CONSTRAINT `invoice_match_targets_requested_by_fkey` FOREIGN KEY (`requested_by`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
