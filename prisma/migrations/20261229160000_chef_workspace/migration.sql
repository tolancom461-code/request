-- CreateTable
CREATE TABLE `chef_recipes` (
    `id` CHAR(36) NOT NULL,
    `family` CHAR(36) NOT NULL,
    `version` INTEGER NOT NULL,
    `branch_id` CHAR(36) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `servings` INTEGER NOT NULL,
    `notes` VARCHAR(1000) NOT NULL,
    `lines` JSON NOT NULL,
    `state` VARCHAR(20) NOT NULL DEFAULT 'ready',
    `revision` INTEGER NOT NULL DEFAULT 1,
    `photos` JSON NOT NULL,
    `tasting` VARCHAR(1000) NOT NULL DEFAULT '',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `decided_at` DATETIME(3) NULL,

    INDEX `chef_recipes_branch_id_state_created_at_idx`(`branch_id`, `state`, `created_at`),
    UNIQUE INDEX `chef_recipes_family_version_key`(`family`, `version`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `chef_trials` (
    `id` CHAR(36) NOT NULL,
    `branch_id` CHAR(36) NOT NULL,
    `name` VARCHAR(200) NOT NULL,
    `unit_id` CHAR(36) NOT NULL,
    `photo_id` CHAR(36) NOT NULL,
    `item_id` CHAR(36) NULL,
    `revision` INTEGER NOT NULL DEFAULT 1,

    UNIQUE INDEX `chef_trials_branch_id_name_key`(`branch_id`, `name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `chef_photos` (
    `id` CHAR(36) NOT NULL,
    `branch_id` CHAR(36) NOT NULL,
    `object_key` VARCHAR(500) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `chef_photos_branch_id_idx`(`branch_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `chef_purchases` (
    `id` CHAR(36) NOT NULL,
    `recipe_id` CHAR(36) NOT NULL,
    `number` VARCHAR(40) NOT NULL,
    `state` VARCHAR(20) NOT NULL DEFAULT 'sent',
    `lines` JSON NOT NULL,
    `notes` VARCHAR(500) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `chef_purchases_recipe_id_key`(`recipe_id`),
    UNIQUE INDEX `chef_purchases_number_key`(`number`),
    INDEX `chef_purchases_state_created_at_idx`(`state`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `chef_recipes` ADD CONSTRAINT `chef_recipes_branch_id_fkey` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `chef_trials` ADD CONSTRAINT `chef_trials_branch_id_fkey` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `chef_trials` ADD CONSTRAINT `chef_trials_unit_id_fkey` FOREIGN KEY (`unit_id`) REFERENCES `units`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `chef_trials` ADD CONSTRAINT `chef_trials_photo_id_fkey` FOREIGN KEY (`photo_id`) REFERENCES `chef_photos`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `chef_trials` ADD CONSTRAINT `chef_trials_item_id_fkey` FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `chef_photos` ADD CONSTRAINT `chef_photos_branch_id_fkey` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `chef_purchases` ADD CONSTRAINT `chef_purchases_recipe_id_fkey` FOREIGN KEY (`recipe_id`) REFERENCES `chef_recipes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

UPDATE roles SET name = 'الشيف التنفيذي' WHERE code = 'branch_manager';
INSERT INTO permissions (id, code, name) VALUES (UUID(),'chef.manage','إدارة أصناف المطاعم وتجارب الوجبات') ON DUPLICATE KEY UPDATE name='إدارة أصناف المطاعم وتجارب الوجبات';
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id,p.id FROM roles r JOIN permissions p ON p.code='chef.manage'
WHERE r.code IN ('branch_manager','system_admin')
ON DUPLICATE KEY UPDATE permission_id=p.id;
