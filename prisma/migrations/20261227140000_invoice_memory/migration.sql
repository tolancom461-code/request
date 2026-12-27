-- AlterTable
ALTER TABLE `invoices` ADD COLUMN `grand_total` DECIMAL(24, 6) NULL;

-- Index the printed total only, never a computed value or a reader's raw response.
UPDATE `invoices` i JOIN `invoice_revisions` r ON r.invoice_id = i.id AND r.version = i.version
SET i.grand_total = CAST(JSON_UNQUOTE(JSON_EXTRACT(r.payload, '$.total')) AS DECIMAL(24,6))
WHERE r.kind IN ('draft', 'processed_json', 'reviewed_json')
  AND JSON_UNQUOTE(JSON_EXTRACT(r.payload, '$.total')) REGEXP '^-?[0-9]{1,12}([.][0-9]{1,6})?$';

-- AlterTable
ALTER TABLE `invoice_rules` ADD COLUMN `withdrawn_at` DATETIME(3) NULL,
    ADD COLUMN `withdrawn_by` CHAR(36) NULL;

-- CreateTable
CREATE TABLE `invoice_purchase_drafts` (
    `invoice_id` CHAR(36) NOT NULL,
    `version` INTEGER NOT NULL,
    `snapshot` JSON NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `invoice_purchase_drafts_invoice_id_version_key`(`invoice_id`, `version`),
    PRIMARY KEY (`invoice_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `invoice_supplier_rules` (
    `id` CHAR(36) NOT NULL,
    `invoice_id` CHAR(36) NOT NULL,
    `version` INTEGER NOT NULL,
    `supplier_id` CHAR(36) NOT NULL,
    `source` JSON NOT NULL,
    `match_key` CHAR(64) NOT NULL,
    `active_key` CHAR(64) NULL,
    `effective` DATE NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'pending',
    `decided_by` CHAR(36) NULL,
    `decided_at` DATETIME(3) NULL,
    `withdrawn_at` DATETIME(3) NULL,
    `withdrawn_by` CHAR(36) NULL,

    UNIQUE INDEX `invoice_supplier_rules_active_key_key`(`active_key`),
    INDEX `invoice_supplier_rules_supplier_id_idx`(`supplier_id`),
    INDEX `invoice_supplier_rules_decided_by_idx`(`decided_by`),
    INDEX `invoice_supplier_rules_withdrawn_by_idx`(`withdrawn_by`),
    INDEX `invoice_supplier_rules_status_id_idx`(`status`, `id`),
    UNIQUE INDEX `invoice_supplier_rules_invoice_id_version_key`(`invoice_id`, `version`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `invoices_grand_total_idx` ON `invoices`(`grand_total`);

-- CreateIndex
CREATE INDEX `invoice_rules_withdrawn_by_idx` ON `invoice_rules`(`withdrawn_by`);

-- AddForeignKey
ALTER TABLE `invoice_purchase_drafts` ADD CONSTRAINT `invoice_purchase_drafts_invoice_id_fkey` FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_purchase_drafts` ADD CONSTRAINT `invoice_purchase_drafts_invoice_id_version_fkey` FOREIGN KEY (`invoice_id`, `version`) REFERENCES `invoice_revisions`(`invoice_id`, `version`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_rules` ADD CONSTRAINT `invoice_rules_withdrawn_by_fkey` FOREIGN KEY (`withdrawn_by`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_supplier_rules` ADD CONSTRAINT `invoice_supplier_rules_invoice_id_fkey` FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_supplier_rules` ADD CONSTRAINT `invoice_supplier_rules_supplier_id_fkey` FOREIGN KEY (`supplier_id`) REFERENCES `suppliers`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_supplier_rules` ADD CONSTRAINT `invoice_supplier_rules_decided_by_fkey` FOREIGN KEY (`decided_by`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_supplier_rules` ADD CONSTRAINT `invoice_supplier_rules_withdrawn_by_fkey` FOREIGN KEY (`withdrawn_by`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
