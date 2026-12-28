# AGENTS.md — Plane

Единая точка входа для любого нового треда: прочитай этот файл целиком до начала работы, чтобы не собирать контекст проекта заново. Файл живой — после работы смотри раздел «Ведение AGENTS.md» и дописывай только переиспользуемые проверенные сведения.

## О проекте

- Plane — локальное приложение для Windows для работы с аккаунтами Telegram: импорт `.session`/`tdata`/ZIP, каталог и поиск, Premium и Stars, коды входа, управление 2FA, прокси, зашифрованные резервные копии, темы и обновления.
- Версия `1.1.0`, репозиторий `Hjgyhfyh/Plane`, основная ветка `main`.
- Стек: Node.js 26 и npm, ESM (`"type": "module"`); сервер Express 5; клиент React 19 + Vite 8 + i18next; Electron 45 + electron-builder 26 в `desktop/`; SQLite через better-sqlite3, защищённое хранилище — SQLCipher; тесты `node --test`, Electron smoke — Playwright; ESLint 10 и TypeScript 7 в режиме `checkJs`.
- Данные: `%LOCALAPPDATA%\Plane` (desktop) и `%LOCALAPPDATA%\Plane-dev` (dev), переопределение — `PLANE_DATA_DIR`. Основная БД — `accounts.sqlite` (в desktop зашифрована SQLCipher), ключ — `vault-key.json` (мастер-пароль + DPAPI или Windows Hello).
- Языки интерфейса: `ru`, `en`, `es`, `zh-CN`. Основная пользовательская документация — [README.md](README.md), краткие переводы — [docs/README.en.md](docs/README.en.md), [docs/README.es.md](docs/README.es.md), [docs/README.zh-CN.md](docs/README.zh-CN.md).
- Глобальные правила владельца (`C:\Users\lesab\AGENTS.md` и `~/.config/opencode/AGENTS.md`) продолжают действовать; этот файл добавляет проектные факты и уточнения.

## Карта репозитория

Корень проекта плоский: серверные, браузерные и общие модули лежат рядом.

- Запуск и сервер: `server.js`, `plane-server.js`, `launcher.mjs`, `Start Plane.cmd`.
- Desktop/Electron: `desktop/main.mjs`, `desktop/service.mjs`, `desktop/preload.cjs`, `desktop/build.mjs`, `desktop/build-sqlcipher.mjs`, `desktop/stage-files.mjs`, `desktop/electron-builder.yml`, `desktop/vault-key.mjs`, `desktop/windows-hello.mjs`, `desktop/locked.*`, `desktop/releases.mjs`, `desktop/tray.mjs`, `desktop/backup-dialogs.mjs`, `desktop/app-settings.mjs`, `desktop/login-notify.mjs`.
- Клиент: `main.jsx`, `index.html`, компоненты `*.jsx` в корне (`Accounts.jsx`, `AccountRefresh.jsx`, `AddAccount.jsx`, `LoginMessages.jsx`, `ProxySettings.jsx`, `PlaneBackup.jsx`, `DiagnosticsPanel.jsx`, `ReleaseUpdates.jsx`, `LanguageMenu.jsx`, `AppearanceSettings.jsx`, `DesktopSettings.jsx`, `GroupExport.jsx`, `BackupImport.jsx`, `PremiumDetails.jsx`, `TwoFactorSettings.jsx`, `ApiSettings.jsx`, `PhoneFlag.jsx`, `WindowControls.jsx`), стили `style.css`, `theme.css`, `desktop.css`, `diagnostics.css`, `desktop/window-controls.css`, `desktop/locked.css`.
- Локализация: `i18n.js`, `ui-text.js`, `desktop-text.js`, `release-text.js`, `login-event-text.js`, `language.js`, `language-change.js`, `language-menu.js`.
- Данные, бэкапы и безопасность: `backups.js`, `migrations.js`, `vault-storage.js`, `vault-paths.js`, `backup-container.js`, `backup-database.js`, `backup-files.js`, `backup-import.js`, `backup-options.js`, `backup-restore.js`, `backup-service.js`, `import-formats.js`, `legacy-settings.js`, `session-import.js`, `session-worker.mjs`, `session-health.js`, `sqlite-maintenance.js`.
- Telegram, сеть и логика приложения: `telegram.js`, `two-factor.js`, `telegram-profile.js`, `telegram-queue.js`, `telegram-session.js`, `refresh-jobs.js`, `login-events.js`, `proxy-profile.js`, `proxy-check.js`, `diagnostics.js`, `filters.js`, `catalog-values.js`, `premium.js`, `premium-display.js`, `local-accounts.js`, `request-error.js`, `theme-settings.js`, `theme-values.js`, `appearance.js`, `release-notes.js`.
- Типы и контракты: `types/contracts.d.ts`, `types/globals.d.ts`, `types/modules.d.ts`; статика — `public/theme-init.js`.
- Тесты: `test/*.test.js` (unit), `test/*.smoke.js` (Electron/SQLCipher smoke), `test/fixtures.js`, `test/ui-harness.*`, `test/release-ui-harness.*`, `test/windows-profile-smoke.ps1`, `test/agents-md.test.js`.
- Документация и служебное: `docs/sqlite.md`, `docs/sqlite-measurements.json`, `docs/vault-modes.md`, `docs/refactor-plan.md`, `scripts/measure-sqlite.mjs`, `.github/workflows/windows.yml`, `eslint.config.js`, `jsconfig.json`, `jsconfig.strict.json`.

## Команды и проверки

```text
npm ci                              # корневые зависимости
npm ci --prefix desktop             # зависимости сборки Electron
npm run dev                         # сервер + Vite, данные в Plane-dev
npm start                           # prod-сервер из dist/
npm test                            # unit: node --test test/*.test.js
npm run test:desktop                # smoke: node --test test/*.smoke.js (Windows + собранный release/)
npm run lint                        # eslint .
npm run typecheck                   # tsc -p jsconfig.json && tsc -p jsconfig.strict.json
npm run build                       # vite build -> dist/
npm run desktop:build               # установщик Windows x64 -> release/
node --test test/agents-md.test.js  # быстрая проверка этого файла
```

- Минимум перед сдачей изменения кода: `npm run lint`, `npm run typecheck`, `npm test`; для клиента/сборки — `npm run build`; для desktop, упаковки и SQLCipher — `npm run desktop:build` и `npm run test:desktop` (нужен Windows-стенд).
- `npm run desktop:build` требует Windows x64, Git, Python и Visual Studio Build Tools с C++ и Windows SDK; он сам вызывает `npm run build`, скачивает runtime Node и собирает SQLCipher из исходников (`desktop/build.mjs`, `desktop/build-sqlcipher.mjs`).
- CI — [.github/workflows/windows.yml](.github/workflows/windows.yml): `windows-latest`, Node 26.15.1, шаги lint → typecheck → test → build → desktop:build → тихая установка установщика → test:desktop → проверка изоляции DPAPI между профилями Windows. Локально нужен Node 26.x (проверено на 26.15.0).

## Правила работы

### Код и архитектура

- Только ESM; исходники — JS/JSX/MJS/CJS с JSDoc и `checkJs`, без новых `.ts`-исходников. Общие контракты и типы — в `types/*.d.ts`.
- Серверный модуль не использует DOM/browser API, браузерный — `node:*` (кроме тестов и сборки). Планируемое разделение зон описано в [docs/refactor-plan.md](docs/refactor-plan.md); массовый перенос отложен — не смешивать рефакторинг с изменением поведения.
- Любой новый runtime-модуль, импортируемый из `desktop/main.mjs`, `desktop/service.mjs` или `desktop/preload.cjs`, обязательно добавляется в `desktop/stage-files.mjs`: `test/packaging.test.js` проверяет замыкание импортов, а `desktop/build.mjs` копирует только `stageFiles`.
- Схема БД меняется только новой миграцией в конце `migrations.js` (версия в `PRAGMA user_version`), старые миграции не редактируются. Текущая `schemaVersion` — 6.
- В Electron не отключать запуск службы через `fork` из `desktop/main.mjs` с `runtime/node.exe`; проверки ASAR Integrity и Fuses выполнять только после реальной сборки на Windows.
- Секреты и приватность: не выводить в ответы, логи и тесты токены, пароли, API Hash, содержимое сессий и `.env`; не коммитить `.env*` (кроме `.env.example`), `*.session*`, `*.sqlite*`, `tdata/`, `*.zip`. Тестовые данные — только синтетические (`test/fixtures.js`). Пароли и подсказки 2FA не сохраняются в базе, диагностике и логах; API 2FA возвращает только `enabled`, `hint` и `hasRecovery` и валидирует ввод через `two-factor.js`.
- Хранилище и бэкапы: пароли и коды входа не сохраняются; при отказе прокси прямого подключения нет; архивы и файлы пишутся через временный файл, проверку и атомарную замену. Детали и инварианты — в [docs/sqlite.md](docs/sqlite.md) и [docs/vault-modes.md](docs/vault-modes.md); не ослаблять проверки шифрования, целостности и подтверждения.
- Локализация: все видимые пользователю строки — через i18next/react-i18next и одновременно для `ru`, `en`, `es`, `zh-CN`. Строки интерфейса — в `ui-text.js`, диалоги и desktop-only ошибки — в `desktop-text.js`, обновления — в `release-text.js`, события входа — в `login-event-text.js`, подписи языков — в `language.js`. Не хардкодить русский текст в JSX и обработчиках; полноту и контраст проверяют `test/i18n.test.js`, `test/desktop-localization.test.js`, `test/ui-contrast.test.js`.
- Дизайн: по глобальным правилам владельца использовать скилл `unslop` и `liquid-glass-react`; не заменять их самодельными решениями без прямой просьбы. Цвета и темы — через существующие токены (`theme.css`, `theme-values.js`, `appearance.js`), не ломая тесты контраста.
- Тесты: `node:test` + `node:assert/strict`; временные каталоги — через `temporaryDirectory(t)` из `test/fixtures.js`, реальный `%LOCALAPPDATA%` не трогать. Тесты не ослаблять, не пропускать и не удалять ради прохождения. На исправление бага — регрессионный тест; на новое поведение — тест в `test/*.test.js` (или smoke для Electron/SQLCipher).

### Git и документация

- В истории коммитов сообщение кратко описывает изменение и ссылается на issue: `Refs #N` / `(Refs #N)`. Чужую историю не переписывать, пользовательские файлы и отчёты не удалять; коммитить и пушить только в рамках поручения.
- Изменение готово, когда проходят lint, typecheck и тесты (и сборка затронутых частей), а документация и этот файл отражают новое поведение.
- [README.md](README.md) — основная пользовательская документация (RU), переводы в `docs/README.*.md` — краткие. При изменении лимитов, форматов, команд и ограничений обновлять README и профильные документы в `docs/`.

## Известные подводные камни

- `npm run desktop:build` сам запускает `npm run build`; отдельный `npm run build` перед ним не нужен (в CI Vite собирается дважды — известная лишняя работа).
- `test:desktop` и `test/vault-storage.smoke.js` тяжёлые: требуют Windows и собранного `release/` (или `sqlcipher.node` из сборки), на других платформах пропускаются; без собранного релиза локальный запуск может упасть с ENOENT.
- В `desktop/` свой `package-lock.json` и только devDependencies Electron, но код импортирует корневые модули и корневой `node_modules` (`hash-wasm` и др.) — зависимости ставятся и в корне, и в `desktop/`.
- `@mtcute/core` импортируется напрямую, но объявлен только транзитивно через `@mtcute/node` и `@mtcute/convert`; при обновлении зависимостей или смене пакетного менеджера импорт может сломаться.
- ESLint применяет базовые правила ко всем JS/MJS/CJS/JSX, а строгий набор (`eqeqeq`, `no-unused-vars`, `no-shadow`, `prefer-const` и др.) — только к `desktop/stage-files.mjs`, `test/contracts.test.js`, `test/packaging.test.js`. `typecheck` проверяет корень, `desktop/`, `test/`, `public/`; `jsconfig.strict.json` включает `strict` только для перечисленных в нём модулей.
- SQLite: WAL защищённой БД включается только при SQLite >= 3.51.3 и не на UNC-путях; снимок — только через SQLCipher-экспорт; `VACUUM` и `PRAGMA optimize` — только явными операциями; `PLANE_DATA_DIR` держать на локальном диске. В [docs/sqlite.md](docs/sqlite.md) указан `schemaVersion` 5 — сверяться с `migrations.js` (сейчас 6).
- Windows Hello (`mode: "windows-hello"`): автоматического переключения режимов нет, реальное подтверждение TPM + Hello в CI не проверяется и требует ручной проверки на совместимой Windows (см. [docs/vault-modes.md](docs/vault-modes.md)).
- `ui-text.js` и `desktop-text.js` — большие словари; ключи должны совпадать во всех четырёх локалях, иначе падают i18n-тесты. Строки desktop-диалогов и desktop-only ошибок — только в `desktop-text.js`.
- `Start Plane.cmd` и `launcher.mjs` — отдельный режим запуска из распакованного ZIP; защищённую базу открывает установленное приложение Plane, а не launcher.

## Ведение AGENTS.md

AGENTS.md — накопительный список инструкций проекта для всех агентов и разработчиков. Новый тред читает его целиком и не пересказывает проект с нуля; файл обновляется по ходу работы, а не отдельными «большими уборками».

### Что дописывать

- Только проверенные и долговечные сведения, которые пригодятся следующему треду: команды, инварианты, архитектурные факты, конвенции, подводные камни, принятые решения, пути к каноническим документам.
- Короткие императивные формулировки с конкретным путём или командой; один факт — один пункт.
- Если тема разрастается больше чем на ~10 строк — вынести её в `docs/<тема>.md`, а в AGENTS.md оставить 1–3 строки и ссылку.
- Не дописывать: секреты, токены, пароли, API Hash, номера и содержимое сессий; временное состояние задач, номера веток и PR; непроверенные гипотезы; дубли README и длинных документов; сырые логи и дампы.

### Когда обновлять

- В начале нового треда: прочитать AGENTS.md; если найден устаревший факт — исправить его в рамках текущей задачи.
- В том же изменении или PR, где изменились команды, архитектура, конвенции, тесты, безопасность или процесс — обновить соответствующий раздел.
- В конце задачи: если по ходу выяснилось новое переиспользуемое знание — дописать; если ничего нового нет — файл не трогать.
- При обнаружении ошибки в самом AGENTS.md — исправить запись и отметить это в журнале.

### Кто обновляет

- Автор изменения — агент или разработчик, который первым получил проверенный факт или изменил поведение проекта. Отдельной роли «ответственного за AGENTS.md» нет.
- Ревьюер изменения проверяет, что AGENTS.md и документация не устарели из-за этого изменения.
- При параллельной работе нескольких тредов каждый правит свою часть; конфликт решается обычным rebase/merge, актуальная версия — в `main`.

### Как обновлять

1. Прочитать нужный раздел и сверить факт с кодом, тестом или фактическим запуском, а не с памятью.
2. Внести правку в существующий раздел; устаревшее исправлять на месте, а не дописывать противоречащий пункт рядом.
3. Добавить строку в «Журнал обновлений»: дата, что изменилось, основание.
4. Запустить `node --test test/agents-md.test.js` (или `npm test`): тест проверяет разделы, ссылки, ключевые пути, упомянутые npm-скрипты и наличие датированной записи в журнале.
5. Если правка меняет правила для других тредов — упомянуть обновление AGENTS.md в коммите или PR.

### Шаблон записи

- Правило: «…»
- Факт: «…» (подтверждено: файл, тест или команда)
- Подводный камень: «…»
- Решение: «…» (когда и почему)

## Журнал обновлений

| Дата | Что изменено | Кто/основание |
|---|---|---|
| 2026-12-28 | Создан AGENTS.md: собраны и упорядочены актуальные сведения о проекте, командах, правилах и подводных камнях; зафиксированы правило ведения файла и журнал обновлений; добавлен тест `test/agents-md.test.js`. | Агент по поручению владельца |
| 2026-12-29 | Добавлено управление 2FA: `TwoFactorSettings.jsx`, `two-factor.js`, API `/api/accounts/:id/two-factor`, тесты, README; зафиксировано, что пароли и подсказки 2FA не сохраняются. | Issue #49 |
| 2026-12-29 | Добавлено отключение 2FA действием `remove` с подтверждением текущим паролем, UI-режим и тесты. | Issue #51 |

## Быстрый старт нового треда

1. Прочитать AGENTS.md и относящиеся к задаче документы из `docs/`.
2. Проверить состояние рабочей копии: `git status --short` и `git log --oneline -5`.
3. Найти затронутые модули и тесты; читать только нужные участки кода, не весь репозиторий.
4. Внести изменение и тест; запустить `npm run lint`, `npm run typecheck`, `npm test`; для сборки/desktop — `npm run build` и при возможности `npm run desktop:build`.
5. Перед завершением решить, появилось ли переиспользуемое знание; если да — обновить AGENTS.md по разделу «Ведение AGENTS.md» и прогнать `node --test test/agents-md.test.js`.
