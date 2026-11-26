export type MeterStatus = 'ok' | 'rate-limited';
export type MeterKey = 'rolling' | 'weekly' | 'monthly';

export interface UsageMeter {
  status: MeterStatus;
  percent: number;
  resetsAt: string | null;
}

export interface UsageWindow {
  rolling: UsageMeter;
  weekly: UsageMeter;
  monthly: UsageMeter;
}

export interface UsageResponse {
  usage: UsageWindow;
}

export interface Settings {
  refreshSeconds: number;
  alwaysOnTop: boolean;
  clickThrough: boolean;
  autoLaunch: boolean;
  margin: number;
  apiKey: string;
  position: { x: number; y: number } | null;
}

export interface WidgetState {
  usage: UsageWindow | null;
  fetchedAt: number | null;
  error: string | null;
}

export interface WidgetApi {
  getSettings(): Promise<Settings>;
  getState(): Promise<WidgetState>;
  onState(callback: (state: WidgetState) => void): void;
  onSettings(callback: (settings: Settings) => void): void;
  ready(): void;
}
