-- AlterTable
ALTER TABLE `requests` ADD COLUMN `fulfillment_kind` VARCHAR(12) NULL,
    ADD COLUMN `warehouse_run_id` CHAR(36) NULL;

-- CreateTable
CREATE TABLE `warehouse_runs` (
    `id` CHAR(36) NOT NULL,
    `kind` VARCHAR(12) NOT NULL,
    `revision` INTEGER NOT NULL DEFAULT 1,
    `state` JSON NOT NULL,
    `created_by_user_id` CHAR(36) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `issued_at` DATETIME(3) NULL,

    INDEX `warehouse_runs_kind_issued_at_idx`(`kind`, `issued_at`),
    INDEX `warehouse_runs_created_by_user_id_idx`(`created_by_user_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `warehouse_sheets` (
    `id` CHAR(36) NOT NULL,
    `run_id` CHAR(36) NOT NULL,
    `supplier_id` CHAR(36) NOT NULL,
    `number` VARCHAR(80) NOT NULL,
    `snapshot` JSON NOT NULL,

    UNIQUE INDEX `warehouse_sheets_number_key`(`number`),
    INDEX `warehouse_sheets_supplier_id_idx`(`supplier_id`),
    UNIQUE INDEX `warehouse_sheets_run_id_supplier_id_key`(`run_id`, `supplier_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `requests_warehouse_run_id_idx` ON `requests`(`warehouse_run_id`);

-- CreateIndex
CREATE INDEX `requests_fulfillment_kind_status_idx` ON `requests`(`fulfillment_kind`, `status`);

-- AddForeignKey
ALTER TABLE `warehouse_runs` ADD CONSTRAINT `warehouse_runs_created_by_user_id_fkey` FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `warehouse_sheets` ADD CONSTRAINT `warehouse_sheets_run_id_fkey` FOREIGN KEY (`run_id`) REFERENCES `warehouse_runs`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `warehouse_sheets` ADD CONSTRAINT `warehouse_sheets_supplier_id_fkey` FOREIGN KEY (`supplier_id`) REFERENCES `suppliers`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `requests` ADD CONSTRAINT `requests_warehouse_run_id_fkey` FOREIGN KEY (`warehouse_run_id`) REFERENCES `warehouse_runs`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


INSERT INTO permissions (id, code, name) VALUES (UUID(),'warehouse.inspect','Inspect daily stock')
ON DUPLICATE KEY UPDATE code=code;
INSERT INTO roles (id, code, name) VALUES (UUID(),'warehouse_worker','عامل المستودع')
ON DUPLICATE KEY UPDATE code=code;
INSERT INTO role_permissions (role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE (r.code='warehouse_worker' AND p.code IN ('profile.read','warehouse.inspect'))
 OR (r.code='system_admin' AND p.code='warehouse.inspect')
ON DUPLICATE KEY UPDATE permission_id=VALUES(permission_id);
