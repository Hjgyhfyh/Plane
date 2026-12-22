declare module "*.css";

interface AppSettings {
  trayEnabled: boolean;
  autoStart: boolean;
  loginNotifications: boolean;
  copyLoginCode: boolean;
}

interface PlaneDesktopBridge {
  minimize(): void;
  toggleMaximize(): void;
  close(): void;
  activity(): void;
  lock(): void;
  releaseStatus(): Promise<any> | any;
  checkReleases(): Promise<any> | any;
  openReleases(): Promise<boolean>;
  saveDiagnostics?(): Promise<{ saved?: boolean; canceled?: boolean; fileName?: string; entries?: number; error?: string } | null>;
  protectLoginCodes(enabled: boolean): Promise<boolean>;
  setLocale(locale: string): Promise<boolean> | boolean;
  desktopSettings(): Promise<AppSettings | null>;
  setDesktopSetting(key: string, value: boolean): Promise<{ settings: AppSettings, error?: string }>;
  quit(): void;
  startLoginWatch(accountId: string, locale: string): Promise<number | null>;
  stopLoginWatch(session?: number): void;
  notifyLoginEvent(accountId: string, id: number): void;
  onDesktopSettings(callback: (settings: AppSettings) => void): () => void;
  vaultState(): Promise<{
    configured: boolean, canRecover: boolean, legacySettings: boolean, locale: string, text: any,
  } | null>;
  unlock(password: string): Promise<{ ok?: boolean, error?: string, message?: string }>;
  recover(password: string): Promise<{ ok?: boolean, error?: string, message?: string }>;
  onMaximized(callback: (maximized: boolean) => void): () => void;
}

interface Window {
  planeDesktop: PlaneDesktopBridge;
  __uiTest: any;
  __harness: any;
  __fileInputClicks: number;
  __copiedLoginCode: any;
}
