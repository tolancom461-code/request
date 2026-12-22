-- CreateTable
CREATE TABLE `purchase_price_state` (
    `id` INTEGER NOT NULL,
    `revision` INTEGER NOT NULL DEFAULT 1,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `purchase_price_summaries` (
    `item_id` CHAR(36) NOT NULL,
    `supplier_id` CHAR(36) NOT NULL,
    `base_unit_id` CHAR(36) NULL,
    `history_revision` INTEGER NOT NULL,
    `input_key` CHAR(64) NOT NULL,
    `native_count` INTEGER NOT NULL,
    `purchase_count` INTEGER NOT NULL,
    `historical_count` INTEGER NOT NULL,
    `excluded_unit` INTEGER NOT NULL,
    `excluded_tax` INTEGER NOT NULL,
    `excluded_invalid` INTEGER NOT NULL,
    `total_amount` DECIMAL(65, 24) NOT NULL,
    `total_base_quantity` DECIMAL(65, 24) NOT NULL,
    `average_cost` DECIMAL(65, 6) NULL,
    `minimum_cost` DECIMAL(65, 6) NULL,
    `maximum_cost` DECIMAL(65, 6) NULL,
    `last_cost` DECIMAL(65, 6) NULL,
    `last_amount` DECIMAL(65, 24) NULL,
    `last_base_quantity` DECIMAL(65, 24) NULL,
    `last_purchased_on` DATE NULL,
    `last_document` VARCHAR(1000) NULL,
    `last_source` VARCHAR(12) NULL,
    `last_movement_id` CHAR(36) NULL,
    `refreshed_at` DATETIME(3) NOT NULL,

    INDEX `purchase_price_summaries_supplier_id_idx`(`supplier_id`),
    INDEX `purchase_price_summaries_base_unit_id_idx`(`base_unit_id`),
    PRIMARY KEY (`item_id`, `supplier_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `purchase_price_summaries` ADD CONSTRAINT `purchase_price_summaries_item_id_fkey` FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `purchase_price_summaries` ADD CONSTRAINT `purchase_price_summaries_supplier_id_fkey` FOREIGN KEY (`supplier_id`) REFERENCES `suppliers`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `purchase_price_summaries` ADD CONSTRAINT `purchase_price_summaries_base_unit_id_fkey` FOREIGN KEY (`base_unit_id`) REFERENCES `units`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO `purchase_price_state` (`id`, `revision`) VALUES (1, 1);
