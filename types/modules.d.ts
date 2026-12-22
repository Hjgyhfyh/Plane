/**
 * Минимальные объявления внешних модулей без поставляемых типов.
 * Они не подменяют runtime-зависимости, а дают checkJs контракт вызовов.
 */

declare module "*.css";
declare module "@fontsource-variable/manrope";
declare module "liquid-glass-react";

interface PlaneDesktopApi {
  minimize(): void;
  toggleMaximize(): void;
  close(): void;
  activity(): void;
  lock(): void;
  releaseStatus(): Promise<import("./contracts.js").ReleaseStatus | null>;
  checkReleases(): Promise<import("./contracts.js").ReleaseStatus | null>;
  openReleases(): Promise<boolean>;
  saveDiagnostics?(): Promise<{ saved?: boolean; canceled?: boolean; fileName?: string; entries?: number; error?: string } | null>;
  protectLoginCodes(enabled: boolean): Promise<boolean>;
  exportSession(id: string, format: string): Promise<any>;
  exportBackup(options: any): Promise<any>;
  restoreBackup(password: string): Promise<any>;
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
  planeDesktop: PlaneDesktopApi;
}

interface PlaneEvent<T = any> {
  target: T;
  currentTarget: T;
  key: string;
  dataTransfer: any;
  relatedTarget: any;
  submitter: any;
  preventDefault(): void;
  stopPropagation(): void;
  [name: string]: any;
}

interface PlaneCommonProps {
  key?: string | number | null;
  children?: any;
  ref?: any;
  onClick?: (event: PlaneEvent) => void;
  onChange?: (event: PlaneEvent) => void;
  onKeyDown?: (event: PlaneEvent) => void;
  onSubmit?: (event: PlaneEvent) => void;
  onDragEnter?: (event: PlaneEvent) => void;
  onDragLeave?: (event: PlaneEvent) => void;
  onDragOver?: (event: PlaneEvent) => void;
  onDrop?: (event: PlaneEvent) => void;
  onCancel?: (event: PlaneEvent) => void;
  onClose?: (event: PlaneEvent) => void;
  onToggle?: (event: PlaneEvent) => void;
  onCopy?: (event: PlaneEvent) => void;
  onContextMenu?: (event: PlaneEvent) => void;
  onError?: (event: PlaneEvent) => void;
  [name: string]: any;
}

declare namespace JSX {
  type Element = any;
  interface IntrinsicAttributes {
    key?: string | number | null;
  }
  interface IntrinsicElements {
    [name: string]: PlaneCommonProps;
  }
}

declare module "react" {
  export type ReactNode = any;
  export type SetStateAction<T> = T | ((previous: T) => T);
  export type Dispatch<T> = (value: T) => void;
  export type SyntheticEvent<T = any> = PlaneEvent<T>;
  export type FormEvent<T = any> = PlaneEvent<T>;
  export type ChangeEvent<T = any> = PlaneEvent<T>;
  export type MouseEvent<T = any> = PlaneEvent<T>;
  export type KeyboardEvent<T = any> = PlaneEvent<T>;
  export type DragEvent<T = any> = PlaneEvent<T>;
  export type ComponentType<P = any> = any;
  export namespace JSX {
    type Element = any;
    interface IntrinsicAttributes {
      key?: string | number | null;
    }
    interface IntrinsicElements {
      [name: string]: PlaneCommonProps;
    }
  }
  export interface MutableRefObject<T> {
    current: T;
  }
  export function useState(initial: null | undefined): [any, Dispatch<any>];
  export function useState(initial: never[]): [any[], Dispatch<any>];
  export function useState<T>(initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>];
  export function useRef<T = any>(): MutableRefObject<T>;
  export function useRef(initial: null | undefined): MutableRefObject<any>;
  export function useRef<T = any>(initial: T): MutableRefObject<T>;
  export function useRef<T = any>(initial: T | null): MutableRefObject<T | null>;
  export function useEffect(effect: () => void | (() => void), dependencies?: readonly unknown[]): void;
  export function useCallback<T extends (...args: any[]) => any>(callback: T, dependencies: readonly unknown[]): T;
  export function useMemo<T>(factory: () => T, dependencies: readonly unknown[]): T;
  const React: any;
  export default React;
}

declare module "react-dom" {
  export function createPortal(children: any, container: any, key?: any): any;
}

declare module "react-dom/client" {
  export function createRoot(container: Element | null): { render(children: any): void; unmount(): void };
}

declare module "react/jsx-runtime" {
  export function jsx(type: any, props: any, key?: any): JSX.Element;
  export const jsxs: typeof jsx;
  export const Fragment: any;
  export namespace JSX {
    type Element = any;
    interface IntrinsicAttributes {
      key?: string | number | null;
    }
    interface IntrinsicElements {
      [name: string]: PlaneCommonProps;
    }
  }
}

declare module "express" {
  import type { IncomingMessage, Server, ServerResponse } from "node:http";
  export interface Request extends IncomingMessage {
    body?: any;
    params: Record<string, string>;
    query: Record<string, string | string[] | undefined>;
    file?: { originalname: string; buffer: Buffer; size?: number; mimetype?: string; fieldname?: string; encoding?: string };
    files?: Array<{ originalname: string; buffer: Buffer; size?: number; mimetype?: string; fieldname?: string; encoding?: string }>;
    get(name: string): string | undefined;
    socket: any;
  }
  export interface Response extends ServerResponse {
    locals: Record<string, any>;
    status(code: number): Response;
    json(body: any): Response;
    send(body?: any): Response;
    sendStatus(code: number): Response;
    set(name: string, value: string): Response;
    set(fields: Record<string, string>): Response;
    attachment(name: string): Response;
  }
  export type NextFunction = (error?: any) => void;
  export type RequestHandler = (req: Request, res: Response, next: NextFunction) => any;
  export type ErrorRequestHandler = (error: any, req: Request, res: Response, next: NextFunction) => any;
  export interface Router {
    (req: Request, res: Response, next: NextFunction): any;
    stop?: () => Promise<void>;
    use(handler: RequestHandler): Router;
    use(path: string, ...handlers: RequestHandler[]): Router;
    use(...handlers: RequestHandler[]): Router;
    use(errorHandler: ErrorRequestHandler): Router;
    get(path: string, ...handlers: RequestHandler[]): Router;
    post(path: string, ...handlers: RequestHandler[]): Router;
    put(path: string, ...handlers: RequestHandler[]): Router;
    patch(path: string, ...handlers: RequestHandler[]): Router;
    delete(path: string, ...handlers: RequestHandler[]): Router;
    all(path: string, ...handlers: RequestHandler[]): Router;
  }
  export function Router(): Router;
  export function json(options?: { limit?: string | number }): RequestHandler;
  export function static(root: string): RequestHandler;
  interface App {
    disable(name: string): void;
    use(handler: RequestHandler): void;
    use(path: string, ...handlers: RequestHandler[]): void;
    use(...handlers: RequestHandler[]): void;
    use(errorHandler: ErrorRequestHandler): void;
    listen(port: number, host: string, callback: (error?: Error | null) => void): Server;
  }
  interface ExpressStatic {
    (): App;
    Router(): Router;
    json(options?: { limit?: string | number }): RequestHandler;
    static(root: string): RequestHandler;
  }
  const express: ExpressStatic;
  export default express;
}

declare module "multer" {
  import type { RequestHandler } from "express";
  export interface MulterFile {
    fieldname: string;
    originalname: string;
    encoding: string;
    mimetype: string;
    buffer: Buffer;
    size: number;
  }
  export interface MulterOptions {
    dest?: string;
    storage?: any;
    limits?: Record<string, number>;
    preservePath?: boolean;
    fileFilter?: any;
  }
  export interface Multer {
    single(name: string): RequestHandler;
    array(name: string, maxCount?: number): RequestHandler;
    fields(fields: unknown): RequestHandler;
    none(): RequestHandler;
    any(): RequestHandler;
  }
  function multer(options?: MulterOptions): Multer;
  namespace multer {
    function memoryStorage(): any;
    class MulterError extends Error {
      code: string;
      field?: string;
    }
  }
  export default multer;
}

declare module "better-sqlite3" {
  interface RunResult {
    changes: number;
    lastInsertRowid: number | bigint;
  }
  export interface Statement<Row = any> {
    run(...params: any[]): RunResult;
    get(...params: any[]): Row | undefined;
    all(...params: any[]): Row[];
    pluck(toggle?: boolean): Statement<any>;
    iterate(...params: any[]): IterableIterator<Row>;
  }
  interface Transaction<F extends (...args: any[]) => any> {
    (...args: Parameters<F>): ReturnType<F>;
    default(...args: Parameters<F>): ReturnType<F>;
    deferred(...args: Parameters<F>): ReturnType<F>;
    immediate(...args: Parameters<F>): ReturnType<F>;
    exclusive(...args: Parameters<F>): ReturnType<F>;
  }
  export interface DatabaseOptions {
    readonly?: boolean;
    fileMustExist?: boolean;
    timeout?: number;
    nativeBinding?: string;
  }
  class Database {
    constructor(filename: string | Buffer, options?: DatabaseOptions);
    pragma(source: string, options: { simple: true }): any;
    pragma(source: string): any[];
    exec(source: string): this;
    prepare<Row = any>(source: string): Statement<Row>;
    transaction<F extends (...args: any[]) => any>(fn: F): Transaction<F>;
    close(): this;
    serialize(options?: { avoidedTableNames?: string[] }): Buffer;
  }
  export default Database;
}

declare module "archiver" {
  import { EventEmitter } from "node:events";
  export class ZipArchive extends EventEmitter {
    constructor(options?: Record<string, unknown>);
    pipe(destination: any): any;
    append(source: any, data?: Record<string, unknown>): this;
    finalize(): Promise<void>;
  }
}

declare module "yauzl" {
  import type { Readable } from "node:stream";
  export interface Entry {
    fileName: string;
    uncompressedSize: number;
    isEncrypted(): boolean;
  }
  export class ZipFile {
    entryCount: number;
    eachEntry(): AsyncIterableIterator<Entry>;
    openReadStreamPromise(entry: Entry): Promise<Readable>;
    close(): void;
  }
  export function fromBufferPromise(
    buffer: Buffer,
    options?: { validateEntrySizes?: boolean },
  ): Promise<ZipFile>;
  const yauzl: { fromBufferPromise: typeof fromBufferPromise; ZipFile: typeof ZipFile };
  export default yauzl;
}

declare module "semver" {
  interface SemverApi {
    valid(value: unknown): string | null;
    prerelease(version: string): readonly string[] | null;
    gt(first: string, second: string): boolean;
    rcompare(first: string, second: string): number;
  }
  const semver: SemverApi;
  export default semver;
}
