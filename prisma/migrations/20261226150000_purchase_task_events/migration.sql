CREATE TABLE purchase_task_events (
 id CHAR(36) NOT NULL,
 assignment_id CHAR(36) NOT NULL,
 assignment_version INTEGER NOT NULL,
 status VARCHAR(16) NOT NULL,
 note VARCHAR(500) NULL,
 device_id CHAR(36) NOT NULL,
 device_sequence INTEGER NOT NULL,
 acted_at DATETIME(3) NOT NULL,
 offset_minutes INTEGER NOT NULL,
 received_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 conflict BOOLEAN NOT NULL DEFAULT false,
 PRIMARY KEY (id),
 INDEX purchase_task_events_assignment_id_assignment_version_idx (assignment_id,assignment_version),
 CONSTRAINT purchase_task_events_assignment_id_fkey FOREIGN KEY (assignment_id) REFERENCES purchase_assignments(id) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO permissions (id,code,name) VALUES (UUID(),'purchase.confirm','Mark own purchase tasks');
INSERT INTO role_permissions (role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE r.code IN ('system_admin','purchase_agent') AND p.code='purchase.confirm';
