-- The app now has its own page for choosing a new password.
INSERT INTO app_settings (key, value, description) VALUES
  ('space_reset_password_path', '/api/auth/password-reset.php', 'Account service: save a new password from an emailed link')
ON CONFLICT (key) DO NOTHING;
-- The sign-in pages no longer use a picture.
DELETE FROM app_settings WHERE key = 'auth_background';
