-- CreateTable
CREATE TABLE `invoices` (
    `id` CHAR(36) NOT NULL,
    `number` VARCHAR(40) NOT NULL,
    `fingerprint` CHAR(64) NOT NULL,
    `status` VARCHAR(24) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `creator_id` CHAR(36) NOT NULL,
    `supplier_id` CHAR(36) NULL,
    `reference` VARCHAR(150) NULL,
    `supplier_name` VARCHAR(250) NULL,
    `issued_on` DATE NULL,
    `review_key` CHAR(64) NULL,
    `historical_id` CHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `invoices_number_key`(`number`),
    UNIQUE INDEX `invoices_fingerprint_key`(`fingerprint`),
    UNIQUE INDEX `invoices_review_key_key`(`review_key`),
    UNIQUE INDEX `invoices_historical_id_key`(`historical_id`),
    INDEX `invoices_status_created_at_id_idx`(`status`, `created_at`, `id`),
    INDEX `invoices_supplier_id_reference_idx`(`supplier_id`, `reference`),
    INDEX `invoices_issued_on_idx`(`issued_on`),
    INDEX `invoices_creator_id_idx`(`creator_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `invoice_files` (
    `id` CHAR(36) NOT NULL,
    `invoice_id` CHAR(36) NOT NULL,
    `position` INTEGER NOT NULL,
    `name` VARCHAR(255) NOT NULL,
    `mime` VARCHAR(40) NOT NULL,
    `size` INTEGER NOT NULL,
    `pages` INTEGER NOT NULL,
    `digest` CHAR(64) NOT NULL,
    `object_key` VARCHAR(255) NULL,

    INDEX `invoice_files_digest_idx`(`digest`),
    UNIQUE INDEX `invoice_files_invoice_id_position_key`(`invoice_id`, `position`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `invoice_parts` (
    `file_id` CHAR(36) NOT NULL,
    `position` INTEGER NOT NULL,
    `bytes` MEDIUMBLOB NOT NULL,

    PRIMARY KEY (`file_id`, `position`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `invoice_revisions` (
    `invoice_id` CHAR(36) NOT NULL,
    `version` INTEGER NOT NULL,
    `kind` VARCHAR(24) NOT NULL,
    `actor_id` CHAR(36) NOT NULL,
    `payload` JSON NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `invoice_revisions_actor_id_idx`(`actor_id`),
    INDEX `invoice_revisions_invoice_id_kind_version_idx`(`invoice_id`, `kind`, `version`),
    PRIMARY KEY (`invoice_id`, `version`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `invoice_lines` (
    `invoice_id` CHAR(36) NOT NULL,
    `position` INTEGER NOT NULL,
    `item_id` CHAR(36) NULL,
    `source_name` VARCHAR(500) NOT NULL,
    `detail` JSON NOT NULL,

    INDEX `invoice_lines_item_id_invoice_id_idx`(`item_id`, `invoice_id`),
    PRIMARY KEY (`invoice_id`, `position`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `invoice_jobs` (
    `id` CHAR(36) NOT NULL,
    `invoice_id` CHAR(36) NOT NULL,
    `actor_id` CHAR(36) NOT NULL,
    `model` VARCHAR(100) NOT NULL,
    `state` VARCHAR(20) NOT NULL,
    `attempt` INTEGER NOT NULL DEFAULT 0,
    `due` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `version` INTEGER NOT NULL,
    `error` VARCHAR(60) NULL,
    `usage` JSON NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `invoice_jobs_state_due_idx`(`state`, `due`),
    INDEX `invoice_jobs_actor_id_idx`(`actor_id`),
    UNIQUE INDEX `invoice_jobs_invoice_id_version_key`(`invoice_id`, `version`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `invoice_rules` (
    `id` CHAR(36) NOT NULL,
    `invoice_id` CHAR(36) NOT NULL,
    `version` INTEGER NOT NULL,
    `position` INTEGER NOT NULL,
    `supplier_id` CHAR(36) NOT NULL,
    `item_id` CHAR(36) NOT NULL,
    `base_unit_id` CHAR(36) NOT NULL,
    `match_key` CHAR(64) NOT NULL,
    `source` JSON NOT NULL,
    `factor` DECIMAL(18, 6) NOT NULL,
    `effective` DATE NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'pending',
    `decided_by` CHAR(36) NULL,
    `decided_at` DATETIME(3) NULL,

    INDEX `invoice_rules_lookup_idx`(`supplier_id`, `match_key`, `status`, `effective`),
    INDEX `invoice_rules_status_idx`(`status`),
    INDEX `invoice_rules_item_id_idx`(`item_id`),
    INDEX `invoice_rules_base_unit_id_idx`(`base_unit_id`),
    INDEX `invoice_rules_decided_by_idx`(`decided_by`),
    UNIQUE INDEX `invoice_rules_invoice_id_version_position_key`(`invoice_id`, `version`, `position`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_creator_id_fkey` FOREIGN KEY (`creator_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_supplier_id_fkey` FOREIGN KEY (`supplier_id`) REFERENCES `suppliers`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_historical_id_fkey` FOREIGN KEY (`historical_id`) REFERENCES `historical_documents`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_files` ADD CONSTRAINT `invoice_files_invoice_id_fkey` FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_parts` ADD CONSTRAINT `invoice_parts_file_id_fkey` FOREIGN KEY (`file_id`) REFERENCES `invoice_files`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_revisions` ADD CONSTRAINT `invoice_revisions_invoice_id_fkey` FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_revisions` ADD CONSTRAINT `invoice_revisions_actor_id_fkey` FOREIGN KEY (`actor_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_lines` ADD CONSTRAINT `invoice_lines_invoice_id_fkey` FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_lines` ADD CONSTRAINT `invoice_lines_item_id_fkey` FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_jobs` ADD CONSTRAINT `invoice_jobs_invoice_id_fkey` FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_jobs` ADD CONSTRAINT `invoice_jobs_actor_id_fkey` FOREIGN KEY (`actor_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_rules` ADD CONSTRAINT `invoice_rules_invoice_id_fkey` FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_rules` ADD CONSTRAINT `invoice_rules_supplier_id_fkey` FOREIGN KEY (`supplier_id`) REFERENCES `suppliers`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_rules` ADD CONSTRAINT `invoice_rules_item_id_fkey` FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_rules` ADD CONSTRAINT `invoice_rules_base_unit_id_fkey` FOREIGN KEY (`base_unit_id`) REFERENCES `units`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_rules` ADD CONSTRAINT `invoice_rules_decided_by_fkey` FOREIGN KEY (`decided_by`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
