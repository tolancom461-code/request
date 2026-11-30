-- CreateTable
CREATE TABLE `historical_entities` (
    `id` CHAR(36) NOT NULL,
    `kind` VARCHAR(20) NOT NULL,
    `source_key` VARCHAR(80) NOT NULL,
    `source_code` VARCHAR(250) NULL,
    `name` VARCHAR(500) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `historical_entities_source_key_key`(`source_key`),
    INDEX `historical_entities_kind_name_idx`(`kind`, `name`(100)),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `historical_import_batches` (
    `id` CHAR(36) NOT NULL,
    `kind` VARCHAR(20) NOT NULL,
    `file_name` VARCHAR(255) NOT NULL,
    `file_hash` VARCHAR(64) NOT NULL,
    `row_count` INTEGER NOT NULL,
    `created_by_user_id` CHAR(36) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `historical_import_batches_created_by_user_id_idx`(`created_by_user_id`),
    UNIQUE INDEX `historical_import_batches_kind_file_hash_key`(`kind`, `file_hash`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `historical_import_rows` (
    `id` CHAR(36) NOT NULL,
    `batch_id` CHAR(36) NOT NULL,
    `source_row` INTEGER NOT NULL,
    `source_document_number` VARCHAR(200) NULL,
    `sheet_name` VARCHAR(100) NOT NULL,
    `raw_data` JSON NOT NULL,
    `normalized_data` JSON NOT NULL,
    `issues` JSON NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'pending',
    `document_id` CHAR(36) NULL,

    INDEX `historical_import_rows_batch_id_status_idx`(`batch_id`, `status`),
    INDEX `hist_rows_batch_status_number_idx`(`batch_id`, `status`, `source_document_number`),
    INDEX `historical_import_rows_document_id_idx`(`document_id`),
    UNIQUE INDEX `historical_import_rows_batch_id_source_row_key`(`batch_id`, `source_row`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `historical_documents` (
    `id` CHAR(36) NOT NULL,
    `kind` VARCHAR(20) NOT NULL,
    `source_system` VARCHAR(40) NOT NULL DEFAULT 'digetra',
    `number` VARCHAR(200) NOT NULL,
    `source_url` VARCHAR(1000) NULL,
    `document_date` DATE NULL,
    `source_status` VARCHAR(100) NULL,
    `supplier_id` CHAR(36) NULL,
    `branch_id` CHAR(36) NULL,
    `warehouse_id` CHAR(36) NULL,
    `content_hash` VARCHAR(64) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `historical_documents_supplier_id_document_date_idx`(`supplier_id`, `document_date`),
    INDEX `historical_documents_branch_id_document_date_idx`(`branch_id`, `document_date`),
    INDEX `historical_documents_warehouse_id_document_date_idx`(`warehouse_id`, `document_date`),
    INDEX `historical_documents_kind_document_date_idx`(`kind`, `document_date`),
    UNIQUE INDEX `historical_documents_kind_source_system_number_key`(`kind`, `source_system`, `number`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `historical_document_lines` (
    `id` CHAR(36) NOT NULL,
    `document_id` CHAR(36) NOT NULL,
    `position` INTEGER NOT NULL,
    `source_row` INTEGER NOT NULL,
    `item_id` CHAR(36) NULL,
    `unit_id` CHAR(36) NULL,
    `source_code` VARCHAR(250) NULL,
    `source_name` VARCHAR(500) NOT NULL,
    `source_unit` VARCHAR(250) NOT NULL,
    `quantity` DECIMAL(24, 6) NULL,
    `unit_cost` DECIMAL(24, 12) NULL,
    `total_cost` DECIMAL(36, 12) NULL,
    `tax_label` VARCHAR(250) NULL,
    `reference` VARCHAR(1000) NULL,
    `issues` JSON NOT NULL,
    `source_data` JSON NOT NULL,

    INDEX `historical_document_lines_item_id_document_id_idx`(`item_id`, `document_id`),
    INDEX `historical_document_lines_unit_id_idx`(`unit_id`),
    UNIQUE INDEX `historical_document_lines_document_id_position_key`(`document_id`, `position`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `historical_import_batches` ADD CONSTRAINT `historical_import_batches_created_by_user_id_fkey` FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `historical_import_rows` ADD CONSTRAINT `historical_import_rows_batch_id_fkey` FOREIGN KEY (`batch_id`) REFERENCES `historical_import_batches`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `historical_import_rows` ADD CONSTRAINT `historical_import_rows_document_id_fkey` FOREIGN KEY (`document_id`) REFERENCES `historical_documents`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `historical_documents` ADD CONSTRAINT `historical_documents_supplier_id_fkey` FOREIGN KEY (`supplier_id`) REFERENCES `historical_entities`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `historical_documents` ADD CONSTRAINT `historical_documents_branch_id_fkey` FOREIGN KEY (`branch_id`) REFERENCES `historical_entities`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `historical_documents` ADD CONSTRAINT `historical_documents_warehouse_id_fkey` FOREIGN KEY (`warehouse_id`) REFERENCES `historical_entities`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `historical_document_lines` ADD CONSTRAINT `historical_document_lines_document_id_fkey` FOREIGN KEY (`document_id`) REFERENCES `historical_documents`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `historical_document_lines` ADD CONSTRAINT `historical_document_lines_item_id_fkey` FOREIGN KEY (`item_id`) REFERENCES `historical_entities`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `historical_document_lines` ADD CONSTRAINT `historical_document_lines_unit_id_fkey` FOREIGN KEY (`unit_id`) REFERENCES `historical_entities`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
