/**
 * Общие DTO хранилища, очереди Telegram и HTTP-контракта Plane.
 * JSDoc-модули импортируют эти типы через `import("../types/contracts.js")`.
 */

export type SqliteDatabase = import("better-sqlite3").default;
export type IsoDate = string;
export type LocaleCode = "ru" | "en" | "es" | "zh-CN";
export type ErrorCode = string;

/** Баланс Telegram Stars без потери точности. */
export interface Stars {
  amount: string;
  nanos: number;
}

/** Дата продления или окончания Premium из разметки Telegram. */
export interface PremiumDate {
  timestamp: number;
  kind: "renewal" | "expiry";
}

/** Разобранные сведения о Premium. */
export interface PremiumDetails {
  active: boolean;
  months: number | null;
  status: string | null;
  date: PremiumDate | null;
}

/** Состояние сессии аккаунта после последней проверки. */
export interface SessionHealth {
  state: "active" | "inactive" | "unknown";
  checkedAt?: number | null;
  lastSuccessAt?: number | null;
  code?: ErrorCode | null;
  retryAt?: number | null;
  scope?: string | null;
  reason?: string | null;
}

/** Метки времени успешного обновления полей профиля. */
export type Freshness = Record<string, number>;

/** Профиль аккаунта, который отдаёт локальный API. */
export interface AccountProfile {
  id: AccountId;
  name?: string;
  username?: string;
  twoFactor?: boolean;
  premium?: boolean;
  phone?: string | null;
  stars?: Stars | null;
  premiumDetails?: PremiumDetails | null;
  photoId?: string | null;
  photo?: string;
  addedAt?: number;
  favorite?: boolean;
  notes?: string;
  folderId?: string | null;
  tags?: string[];
  premiumEndsOn?: IsoDate | null;
  premiumEndsOnSource?: "manual" | null;
  sessionHealth?: SessionHealth | null;
  freshness?: Freshness;
  sessionVersion?: string | null;
}

/** Сохранённая сессия и её версия для защиты от поздних ответов. */
export interface SessionEntry {
  session: string;
  version: string;
}

/** Telegram-пауза, хранимая в network_pauses. */
export interface Pause {
  scope: string;
  code: ErrorCode;
  retryAt: number | null;
  resumeAfter?: number | null;
}

/** Результат проверки одного аккаунта в пакетном задании. */
export interface RefreshResult {
  id: AccountId;
  state: "updated" | "failed" | "partial" | "skipped";
  code?: ErrorCode;
  reason?: string | null;
  retryAt?: number | null;
  scope?: string | null;
  lastSuccessAt?: number | null;
  transient?: boolean;
  fields?: string[];
}

/** Результат проверки одного аккаунта без идентификатора. */
export type RefreshUpdate = Omit<RefreshResult, "id">;

/** Публичное представление пакетного задания обновления. */
export interface RefreshJobView {
  id: string;
  current: { id: AccountId; name?: string } | null;
  total: number;
  etaMs: number;
  results: RefreshResult[];
  done: boolean;
}

/** Тело ошибки локального HTTP API. */
export interface ApiErrorBody {
  error: string;
  code?: ErrorCode;
  retryAt?: number | null;
  scope?: string | null;
  resumeAfter?: number | null;
}

/** Поля, общие для ошибок HTTP-клиента и сервера. */
export interface HttpFailureFields {
  status: number;
  code?: ErrorCode;
  retryAt?: number | null;
  scope?: string | null;
  resumeAfter?: number | null;
}

/** Событие входа, которое разрешено показывать интерфейсу. */
export interface LoginEvent {
  id: number;
  type: "login_code" | "new_login" | "settings_changed";
  receivedAt: number;
  canReveal?: boolean;
  code?: string;
}

/** Тексты вкладки кодов входа на всех поддерживаемых языках. */
export interface LoginText {
  tab: string;
  group: string;
  profile: string;
  list: string;
  start: string;
  stop: string;
  waiting: string;
  empty: string;
  instructions: string;
  hidden: string;
  login_code: string;
  new_login: string;
  settings_changed: string;
  show: string;
  hide: string;
  showing: string;
  received: (age: string) => string;
  copyCode: string;
  copied: string;
  desktopOnly: string;
  protectionError: string;
  paused: string;
  pausedUntil: (date: string) => string;
  inactive: string;
  missing: string;
  failed: string;
  history: string;
  historyOptIn: string;
  historyEmpty: string;
  historyInfo: string;
  historyError: string;
}

/** Ответ API локальной истории входов. */
export interface LoginHistory {
  enabled: boolean;
  events: LoginEvent[];
}

/** Настройки из legacy `.env` или `app_settings`. */
export type AppSettings = Record<string, string | undefined>;

/** Сохранённые учётные данные Telegram API. */
export interface TelegramCredentials {
  apiId: number;
  apiHash: string;
}

/** Локальная папка аккаунтов Plane. */
export interface Folder {
  id: string;
  name: string;
  createdAt: number;
}

/** Результат версионированного удаления аккаунтов. */
export interface RemovalResult {
  removed: AccountId[];
  skipped: Array<{ id: AccountId; reason: "changed" | "active" }>;
}

/** Публичный контракт локального хранилища аккаунтов. */
export interface BackupStore {
  close(): void;
  exportSnapshot(options?: any): any;
  credentials(): TelegramCredentials | undefined;
  saveCredentials(apiId: number, apiHash: string): unknown;
  setting(name: string): string | undefined;
  saveSetting(name: string, value: string): unknown;
  deleteSetting(name: string): unknown;
  loginHistory(id: AccountId, now: number, extra?: LoginEvent[]): LoginHistory;
  setLoginHistory(id: AccountId, enabled: boolean): void;
  cleanupLoginHistories(now: number): void;
  maintenance(now: number): { connections: number; pauses: number };
  optimize(): unknown;
  importSettings(settings: AppSettings): void;
  save(data: Partial<AccountProfile> & { id: AccountId }, session: string, freshness?: Freshness): AccountProfile;
  beginAccountWrite(): AccountWrite;
  updateProfile(
    id: AccountId, version: string, fields: Partial<AccountProfile>,
    health?: SessionHealth | null, freshness?: Freshness,
  ): AccountProfile | null;
  setPremiumEnd(id: AccountId, date: IsoDate | null): boolean;
  setFavorite(id: AccountId, favorite: boolean): AccountProfile | null;
  setTags(id: AccountId, tags: string[]): AccountProfile | null;
  setLocal(id: AccountId, changes: { favorite?: boolean; tags?: string[] }): AccountProfile | null;
  health(): Array<{ id: AccountId; health: SessionHealth | null }>;
  acquireConnection(key: string, owner: string, now: number): boolean;
  renewConnection(key: string, owner: string, now: number): boolean;
  releaseConnection(key: string, owner: string): unknown;
  pause(scope: string, now?: number): Pause | null;
  setPause(scope: string, code: ErrorCode, retryAt: number | null): unknown;
  setUnknownPause(resumeAfter: number): unknown;
  initializeUnknownPause(resumeAfter: number): unknown;
  clearUnknownPause(now: number): { changes: number };
  removeInactive(entries: Array<{ id: AccountId; version: string | null }>): RemovalResult;
  removeConfirmed(entries: Array<{ id: AccountId; version: string | null }>): RemovalResult;
  list(): AccountProfile[];
  listFolders(): Folder[];
  createFolder(name: unknown): Folder;
  renameFolder(id: unknown, name: unknown): Folder;
  deleteFolder(id: unknown): void;
  setNotes(id: AccountId, notes: unknown): { id: AccountId; notes: string };
  moveAccount(id: AccountId, folderId: unknown): { id: AccountId; folderId: string | null };
  profile(id: AccountId): AccountProfile | null;
  sessionEntry(id: AccountId): SessionEntry | undefined;
  sessionVersion(id: AccountId): string | undefined;
  session(id: AccountId): string | undefined;
  remove(id: AccountId, version?: string | null): { changes: number };
}

/** Запись обновления Plane из GitHub Releases. */
export interface ReleaseRecord {
  version: string;
  publishedAt: number;
  notes: string;
}

/** Статус ручной проверки обновлений desktop-приложения. */
export interface ReleaseStatus {
  currentVersion: string;
  lastCheckedAt: number | null;
  availableVersion: string | null;
  releases: ReleaseRecord[];
  error?: string;
}

/** Поля, которые разрешено обновлять в профиле. */
export type ProfileField = "profile" | "twoFactor" | "stars" | "premium";

/** Снимок версий сессий для атомарной проверки записи импорта. */
export interface AccountWrite {
  revision: number;
  isCurrent(id: AccountId): boolean;
  save(
    data: Partial<AccountProfile> & { id: AccountId },
    session: string,
    freshness?: Freshness,
  ): { profile: AccountProfile; version: string } | null;
  release(): void;
}

/** Запись одного импорта или входа в очередь. */
export interface WriteLease {
  revision: number;
  versions: Map<AccountId, string>;
}

/** Опции проверки и повторов сетевых вызовов Telegram. */
export interface QueueOptions {
  now?: () => number;
  interval?: number;
  jitter?: () => number;
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
  onPause?: () => Promise<void> | void;
}

/** Контекст, который очередь передаёт рабочей функции. */
export interface QueueContext {
  signal: AbortSignal;
  now: () => number;
  guard: (key?: string) => void;
  read: (action: SdkAction, lease?: { key: string; renew(): void }) => Promise<any>;
  call: (action: SdkAction, lease?: { key: string; renew(): void }) => Promise<any>;
  assertCurrent?: () => void;
}

/** Минимальный контракт SDK-клиента Telegram. */
export interface TelegramClientLike {
  importSession(session: string | object): Promise<void>;
  exportSession(): Promise<string>;
  destroy(): Promise<void> | void;
  withParams(options: Record<string, unknown>): any;
  notifyLoggedIn?(auth: unknown): Promise<void>;
  call?(request: unknown): Promise<any>;
}

/** Функция запроса к SDK с опциями отмены. */
export type SdkAction = (options?: any) => Promise<any>;

/** Аргументы очереди для одной операции. */
export interface QueueRunOptions {
  key?: string;
  target?: string;
  accountId?: AccountId;
  signal?: AbortSignal;
}

/** Публичный контракт очереди Telegram. */
export interface TelegramQueue {
  now: () => number;
  interval: number;
  pause: () => Pause | null;
  run(options: QueueRunOptions, work: (context: QueueContext) => Promise<any>): Promise<any>;
  isIdle(): boolean;
  cancelAccount(id: AccountId): void;
  cancelAll(): Promise<void>;
  stop(): Promise<void>;
}
