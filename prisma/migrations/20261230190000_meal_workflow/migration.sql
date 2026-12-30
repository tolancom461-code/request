-- Historical orders keep their original states and have no workflow owner.
ALTER TABLE chef_purchases
  ADD COLUMN chef_id CHAR(36) NULL,
  ADD COLUMN agent_id CHAR(36) NULL,
  ADD COLUMN workflow JSON NULL;
CREATE INDEX chef_purchases_chef_id_state_idx ON chef_purchases(chef_id,state);
CREATE INDEX chef_purchases_agent_id_state_idx ON chef_purchases(agent_id,state);
ALTER TABLE chef_purchases ADD CONSTRAINT chef_purchases_chef_id_fkey FOREIGN KEY (chef_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE chef_purchases ADD CONSTRAINT chef_purchases_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE CASCADE;

INSERT INTO permissions (id,code,name) VALUES (UUID(),'meal.approve','اعتماد الوجبات النهائي');
INSERT INTO roles (id,code,name) VALUES (UUID(),'senior_management','الإدارة العليا');
INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE (r.code='senior_management' AND p.code IN ('profile.read','meal.approve'))
   OR (r.code='system_admin' AND p.code='meal.approve');
