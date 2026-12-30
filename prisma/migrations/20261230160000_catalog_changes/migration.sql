CREATE TABLE `catalog_revision` (
    `id` INTEGER NOT NULL,
    `revision` BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `catalog_revision` (`id`, `revision`) VALUES (1, 0);

CREATE TABLE `catalog_changes` (
    `revision` BIGINT NOT NULL,
    `branch_id` CHAR(36) NULL,
    `item_ids` JSON NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (`revision`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
