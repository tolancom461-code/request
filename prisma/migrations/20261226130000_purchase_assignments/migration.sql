ALTER TABLE warehouse_runs ADD COLUMN assignment_revision INTEGER NOT NULL DEFAULT 0;

CREATE TABLE purchase_assignments (
  id CHAR(36) NOT NULL,
  sheet_id CHAR(36) NOT NULL,
  line_key VARCHAR(64) NOT NULL,
  request_item_id CHAR(36) NOT NULL,
  agent_id CHAR(36) NOT NULL,
  quantity DECIMAL(24,6) NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE INDEX purchase_assignments_sheet_id_line_key_agent_id_key (sheet_id,line_key,agent_id),
  INDEX purchase_assignments_agent_id_idx (agent_id),
  INDEX purchase_assignments_request_item_id_idx (request_item_id),
  CONSTRAINT purchase_assignments_sheet_id_fkey FOREIGN KEY (sheet_id) REFERENCES warehouse_sheets(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT purchase_assignments_request_item_id_fkey FOREIGN KEY (request_item_id) REFERENCES request_items(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT purchase_assignments_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO roles (id,code,name) VALUES
(UUID(),'purchase_agent','مندوب المشتريات'),
(UUID(),'data_entry','مدخل البيانات');

INSERT INTO permissions (id,code,name) VALUES
(UUID(),'purchase.assign','Assign issued purchase sheets'),
(UUID(),'purchase.tasks','Read own purchase assignments'),
(UUID(),'invoice.workspace','Access invoice workspace');

INSERT INTO role_permissions (role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE (r.code='system_admin' AND p.code IN ('purchase.assign','purchase.tasks','invoice.workspace'))
OR (r.code='warehouse_manager' AND p.code='purchase.assign')
OR (r.code='purchase_agent' AND p.code IN ('profile.read','purchase.tasks'))
OR (r.code='data_entry' AND p.code IN ('profile.read','invoice.workspace'));
