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
  vaultState(): Promise<{ configured: boolean, canRecover: boolean, legacySettings: boolean } | null>;
  unlock(password: string): Promise<{ ok?: boolean, error?: string }>;
  recover(password: string): Promise<{ ok?: boolean, error?: string }>;
  onMaximized(callback: (maximized: boolean) => void): () => void;
}

interface Window {
  planeDesktop: PlaneDesktopBridge;
}
