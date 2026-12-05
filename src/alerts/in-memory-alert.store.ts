import type { AlertRecord, AlertStore, NewAlert } from './alert-store.js';

/** Test double with the same uniqueness semantics as the MySQL store. */
export class InMemoryAlertStore implements AlertStore {
  readonly alerts: AlertRecord[] = [];

  async insert(alert: NewAlert): Promise<AlertRecord | null> {
    const duplicate = this.alerts.some(
      (existing) => existing.deviceUuid === alert.deviceUuid && existing.recordedAt.getTime() === alert.recordedAt.getTime(),
    );

    if (duplicate) {
      return null;
    }

    const record = { ...alert, createdAt: new Date() };
    this.alerts.push(record);

    return record;
  }

  async latestNotified(deviceUuid: string): Promise<AlertRecord | null> {
    return (
      this.alerts
        .filter((alert) => alert.deviceUuid === deviceUuid && alert.notified)
        .sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime())[0] ?? null
    );
  }

  async setNotified(id: string, notified: boolean): Promise<void> {
    const alert = this.alerts.find((candidate) => candidate.id === id);

    if (alert) {
      alert.notified = notified;
    }
  }

  async recent(limit: number): Promise<AlertRecord[]> {
    return [...this.alerts].sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime()).slice(0, limit);
  }

  async ping(): Promise<void> {}

  async close(): Promise<void> {}
}
