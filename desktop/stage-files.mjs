/**
 * Явный список файлов, которые `desktop/build.mjs` копирует в stage установленной сборки.
 * `desktop/electron-builder.yml` упаковывает содержимое stage целиком,
 * поэтому новый runtime-модуль обязан быть добавлен сюда. Тест `test/packaging.test.js`
 * вычисляет замыкание импортов от точек входа и не даёт забыть новый модуль.
 */
export const stageFiles = [
  "package.json",
  "package-lock.json",
  "plane-paths.js",
  "plane-server.js",
  "telegram.js",
  "backups.js",
  "migrations.js",
  "backup-import.js",
  "import-formats.js",
  "language.js",
  "premium.js",
  "session-health.js",
  "session-import.js",
  "request-error.js",
  "login-events.js",
  "refresh-jobs.js",
  "telegram-profile.js",
  "telegram-queue.js",
  "telegram-session.js",
  "vault-paths.js",
  "vault-storage.js",
  "desktop/vault-key.mjs",
  "desktop/locked.html",
  "desktop/locked.css",
  "desktop/locked.js",
  "desktop/main.mjs",
  "desktop/preload.cjs",
  "desktop/releases.mjs",
  "desktop/icon.ico",
  "desktop/electron-builder.yml",
  "desktop/service.mjs",
];
