declare module "*.css";

declare module "liquid-glass-react" {
  import type { ComponentType, CSSProperties, ReactNode } from "react";
  interface LiquidGlassProps {
    children?: ReactNode;
    className?: string;
    displacementScale?: number;
    blurAmount?: number;
    saturation?: number;
    aberrationIntensity?: number;
    elasticity?: number;
    cornerRadius?: number;
    padding?: string;
    mode?: "standard" | "polar" | "prominent" | "shader";
    style?: CSSProperties;
    [key: string]: unknown;
  }
  const LiquidGlass: ComponentType<LiquidGlassProps>;
  export default LiquidGlass;
}

interface AppSettings {
  trayEnabled: boolean;
  autoStart: boolean;
  loginNotifications: boolean;
  copyLoginCode: boolean;
}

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
  exportSession(id: string, format: string): Promise<any>;
  exportBackup(options: any): Promise<any>;
  restoreBackup(password: string): Promise<any>;
  setLocale(locale: string): Promise<boolean> | boolean;
  desktopSettings(): Promise<AppSettings | null>;
  setDesktopSetting(key: string, value: boolean): Promise<{ settings: AppSettings, error?: string }>;
  quit(): void;
  startLoginWatch(accountId: string, locale: string): Promise<number | null>;
  stopLoginWatch(session?: number): void;
  notifyLoginEvent(accountId: string, id: number): void;
  onDesktopSettings(callback: (settings: AppSettings) => void): () => void;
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
  __uiTest: any;
  __harness: any;
  __fileInputClicks: number;
  __copiedLoginCode: any;
}
