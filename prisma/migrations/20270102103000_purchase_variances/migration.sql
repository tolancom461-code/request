-- AlterTable
ALTER TABLE `invoice_cost_lines` ADD COLUMN `outside_reason` VARCHAR(500) NULL;

-- CreateTable
CREATE TABLE `invoice_purchase_shares` (
    `cost_id` CHAR(36) NOT NULL,
    `sheet_id` CHAR(36) NOT NULL,
    `line_key` CHAR(36) NOT NULL,
    `quantity` DECIMAL(40, 12) NOT NULL,
    `net` DECIMAL(36, 12) NOT NULL,

    INDEX `invoice_purchase_shares_sheet_id_line_key_idx`(`sheet_id`, `line_key`),
    PRIMARY KEY (`cost_id`, `sheet_id`, `line_key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `purchase_variance_decisions` (
    `id` CHAR(36) NOT NULL,
    `target` VARCHAR(80) NOT NULL,
    `fingerprint` CHAR(64) NOT NULL,
    `action` VARCHAR(24) NOT NULL,
    `quantity` DECIMAL(40, 12) NOT NULL,
    `note` VARCHAR(500) NOT NULL,
    `actor_id` CHAR(36) NOT NULL,
    `evidence` JSON NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `purchase_variance_decisions_actor_id_idx`(`actor_id`),
    INDEX `purchase_variance_decisions_target_created_at_idx`(`target`, `created_at`),
    UNIQUE INDEX `purchase_variance_decisions_target_fingerprint_key`(`target`, `fingerprint`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `purchase_variance_policies` (
    `scope` VARCHAR(48) NOT NULL,
    `shortage` DECIMAL(12, 6) NOT NULL,
    `surplus` DECIMAL(12, 6) NOT NULL,
    `ceiling` DECIMAL(24, 6) NULL,
    `revision` INTEGER NOT NULL DEFAULT 1,

    PRIMARY KEY (`scope`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `invoice_purchase_shares` ADD CONSTRAINT `invoice_purchase_shares_cost_id_fkey` FOREIGN KEY (`cost_id`) REFERENCES `invoice_cost_lines`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_purchase_shares` ADD CONSTRAINT `invoice_purchase_shares_sheet_id_fkey` FOREIGN KEY (`sheet_id`) REFERENCES `warehouse_sheets`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `purchase_variance_decisions` ADD CONSTRAINT `purchase_variance_decisions_actor_id_fkey` FOREIGN KEY (`actor_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
