INSERT INTO app_settings (key, value, description) VALUES
  ('auth_background', '/space-bg.png', 'Background image of the sign-in pages')
ON CONFLICT (key) DO NOTHING;
DELETE FROM app_settings WHERE key = 'space_reset_password_path';
