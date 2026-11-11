export const WORK: string;

export interface HostEnv {
  loadPyodide(options: { indexURL: string }): Promise<any>;
  indexURL: string;
  packages?: string[];
  fetchBytes(url: string): Promise<Uint8Array | null>;
  post(msg: any, transfer?: Transferable[]): void;
}

export function createPythonHost(env: HostEnv): { handle(msg: any): Promise<void> };
