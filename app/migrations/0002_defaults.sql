-- Roles and default settings.
INSERT INTO roles (id, key, name) VALUES
  (1, 'admin', 'Adminisztrátor'),
  (2, 'shift_lead', 'Műszakvezető'),
  (3, 'operator', 'Raktáros'),
  (4, 'client', 'Ügyfél');

INSERT INTO settings (key, value) VALUES
  ('company', json('{"name":"Fully Logistics","address":"","email":"","phone":""}')),
  -- 14:00 cut-off (KS1, napi zárás), 24 hours to put away (BT), the two buttons of VR7 (still open)
  ('rules', json('{"cutoff":"14:00","putaway_hours":24,"return_choices":["Selejtezés","Visszakérem"]}')),
  -- e-mail sender (ÁT9, VR8): none until it is set up
  ('email', json('{"provider":"","from":""}'));
