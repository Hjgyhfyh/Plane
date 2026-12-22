declare module "*.css";

interface PlaneDesktopVaultState {
  configured: boolean;
  mode?: string | null;
  fresh?: boolean;
  canRecover: boolean;
  legacySettings: boolean;
  locale?: string;
  text?: {
    lock?: Record<string, string>;
    errors?: Record<string, string>;
  };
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
  vaultState(): Promise<PlaneDesktopVaultState | null>;
  helloAvailability(): Promise<{ available?: boolean; code?: string }>;
  getTheme(): string;
  setTheme(theme: string): Promise<{ ok?: boolean; theme?: string }>;
  unlock(password: string): Promise<{ ok?: boolean; error?: string; message?: string }>;
  unlockHello(): Promise<{ ok?: boolean; error?: string; message?: string }>;
  recover(password: string): Promise<{ ok?: boolean; error?: string; message?: string }>;
  onMaximized(callback: (maximized: boolean) => void): () => void;
}

interface Window {
  planeDesktop: PlaneDesktopBridge;
}
