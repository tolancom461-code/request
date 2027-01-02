-- CreateTable
CREATE TABLE `training_systems` (
    `id` CHAR(36) NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `company` VARCHAR(80) NOT NULL,
    `profile` JSON NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `revision` INTEGER NOT NULL DEFAULT 1,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `author_id` CHAR(36) NOT NULL,

    INDEX `training_systems_author_id_idx`(`author_id`),
    UNIQUE INDEX `training_systems_name_company_key`(`name`, `company`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `training_lessons` (
    `id` CHAR(36) NOT NULL,
    `system_id` CHAR(36) NOT NULL,
    `task` VARCHAR(24) NOT NULL,
    `version` INTEGER NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'draft',
    `steps` JSON NOT NULL,
    `rehearsal` JSON NULL,
    `author_id` CHAR(36) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `training_lessons_author_id_idx`(`author_id`),
    UNIQUE INDEX `training_lessons_system_id_task_version_key`(`system_id`, `task`, `version`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `training_systems` ADD CONSTRAINT `training_systems_author_id_fkey` FOREIGN KEY (`author_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `training_lessons` ADD CONSTRAINT `training_lessons_system_id_fkey` FOREIGN KEY (`system_id`) REFERENCES `training_systems`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `training_lessons` ADD CONSTRAINT `training_lessons_author_id_fkey` FOREIGN KEY (`author_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
