CREATE TABLE `image_jobs` (
  `id` CHAR(36) NOT NULL,
  `kind` VARCHAR(16) NOT NULL,
  `owner_id` CHAR(36) NOT NULL,
  `source` VARCHAR(500) NOT NULL,
  `attempts` INTEGER NOT NULL DEFAULT 0,
  `run_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX `image_jobs_run_at_id_idx` (`run_at`, `id`),
  INDEX `image_jobs_kind_owner_id_idx` (`kind`, `owner_id`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `invoice_previews` (
  `file_id` CHAR(36) NOT NULL,
  `bytes` MEDIUMBLOB NULL,
  `object_key` VARCHAR(255) NULL,
  `digest` CHAR(64) NOT NULL,
  PRIMARY KEY (`file_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `invoice_previews` ADD CONSTRAINT `invoice_previews_file_id_fkey` FOREIGN KEY (`file_id`) REFERENCES `invoice_files` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
