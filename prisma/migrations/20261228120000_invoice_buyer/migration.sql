CREATE TABLE `invoice_buyer_settings` (
    `id` INTEGER NOT NULL,
    `tax_number` CHAR(15) NULL,
    `revision` INTEGER NOT NULL DEFAULT 0,
    `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `invoice_buyer_settings` (`id`) VALUES (1);
