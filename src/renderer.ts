// Рендерер загружается как обычный <script>, поэтому файл не должен
// компилироваться в модуль CommonJS (иначе в браузере появится `exports is not defined`).

type MeterKey = 'rolling' | 'weekly' | 'monthly';
type MeterStatus = 'ok' | 'rate-limited';

interface UsageMeter {
  status: MeterStatus;
  percent: number;
  resetsAt: string | null;
}

interface UsageWindow {
  rolling: UsageMeter;
  weekly: UsageMeter;
  monthly: UsageMeter;
}

interface Settings {
  refreshSeconds: number;
  clickThrough: boolean;
}

interface WidgetState {
  usage: UsageWindow | null;
  fetchedAt: number | null;
  error: string | null;
}

interface WidgetApi {
  getSettings(): Promise<Settings>;
  getState(): Promise<WidgetState>;
  onState(callback: (state: WidgetState) => void): void;
  onSettings(callback: (settings: Settings) => void): void;
  ready(): void;
}

declare const widget: WidgetApi;

interface RowRefs {
  badge: HTMLSpanElement;
  reset: HTMLSpanElement;
  fill: HTMLDivElement;
}

const KEYS: MeterKey[] = ['rolling', 'weekly', 'monthly'];
const rows = {} as Record<MeterKey, RowRefs>;

document.querySelectorAll<HTMLElement>('.row[data-meter]').forEach((row) => {
  const key = row.dataset.meter as MeterKey;
  rows[key] = {
    badge: row.querySelector<HTMLSpanElement>('.badge')!,
    reset: row.querySelector<HTMLSpanElement>('.reset')!,
    fill: row.querySelector<HTMLDivElement>('.fill')!,
  };
});

const statusEl = document.getElementById('status') as HTMLElement;
const latest: Record<MeterKey, UsageMeter | null> = {
  rolling: null,
  weekly: null,
  monthly: null,
};
let fetchedAt: number | null = null;
let errorMessage: string | null = null;

function tone(percent: number): 'good' | 'warn' | 'danger' {
  if (percent >= 95) return 'danger';
  if (percent >= 75) return 'warn';
  return 'good';
}

function formatReset(resetsAt: string | null): string {
  if (!resetsAt) return '—';
  const diff = new Date(resetsAt).getTime() - Date.now();
  if (!Number.isFinite(diff) || diff <= 0) return 'Resets soon';

  const totalMinutes = Math.ceil(diff / 60_000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;

  if (days > 0) return `Resets in ${days}d ${hours}h`;
  if (hours > 0) return `Resets in ${hours}h ${minutes}m`;
  return `Resets in ${minutes}m`;
}

function renderRow(key: MeterKey): void {
  const meter = latest[key];
  const row = rows[key];
  if (!row) return;

  if (!meter) {
    row.badge.textContent = '—';
    row.badge.className = 'badge';
    row.reset.textContent = '—';
    row.fill.style.width = '0%';
    row.fill.className = 'fill';
    row.badge.title = '';
    return;
  }

  const clamped = Math.max(0, Math.min(100, Math.round(Number(meter.percent) || 0)));
  const color = meter.status === 'rate-limited' ? 'danger' : tone(clamped);
  const label = meter.status === 'rate-limited' ? 'Limit reached' : `${clamped}% used`;

  row.badge.textContent = label;
  row.badge.className = `badge ${color}`;
  row.fill.style.width = `${clamped}%`;
  row.fill.className = `fill ${color}`;
  row.reset.textContent = formatReset(meter.resetsAt);
  row.badge.title = meter.resetsAt ? `Resets ${new Date(meter.resetsAt).toLocaleString()}` : '';
}

function renderStatus(): void {
  if (!errorMessage) {
    statusEl.hidden = true;
    return;
  }
  statusEl.hidden = false;
  const time = fetchedAt
    ? new Date(fetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '—';
  statusEl.textContent = `Offline · last update ${time}`;
  statusEl.title = errorMessage;
}

function applyState(state: WidgetState): void {
  if (!state) return;
  latest.rolling = state.usage ? state.usage.rolling : null;
  latest.weekly = state.usage ? state.usage.weekly : null;
  latest.monthly = state.usage ? state.usage.monthly : null;
  fetchedAt = state.fetchedAt;
  errorMessage = state.error || null;
  KEYS.forEach(renderRow);
  renderStatus();
}

async function init(): Promise<void> {
  const settings = await widget.getSettings();
  document.body.classList.toggle('click-through', !!settings.clickThrough);

  applyState(await widget.getState());
  widget.onState(applyState);
  widget.onSettings((next) => {
    document.body.classList.toggle('click-through', !!next.clickThrough);
  });
  widget.ready();

  setInterval(() => KEYS.forEach(renderRow), 1000);
}

void init();
