declare module "*.css";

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
  vaultState(): Promise<{ configured: boolean, canRecover: boolean, legacySettings: boolean } | null>;
  unlock(password: string): Promise<{ ok?: boolean, error?: string }>;
  recover(password: string): Promise<{ ok?: boolean, error?: string }>;
  onMaximized(callback: (maximized: boolean) => void): () => void;
}

interface Window {
  planeDesktop: PlaneDesktopBridge;
}
