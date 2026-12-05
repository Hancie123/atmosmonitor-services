import { aqiCategoryByKey } from '../common/aqi.js';

export const ALERT_STORE = Symbol('ALERT_STORE');

export interface NewAlert {
  id: string;
  deviceUuid: string;
  deviceName: string;
  locationId: number | null;
  locationName: string | null;
  usAqi: number;
  categoryKey: string;
  recordedAt: Date;
  notified: boolean;
  correlationId: string | null;
}

export interface AlertRecord extends NewAlert {
  createdAt: Date;
}

/** Persistence port for the alerts service. It owns its own database (database-per-service). */
export interface AlertStore {
  /** Inserts the alert. Returns null when one already exists for (device, recordedAt), which makes redelivery idempotent. */
  insert(alert: NewAlert): Promise<AlertRecord | null>;
  latestNotified(deviceUuid: string): Promise<AlertRecord | null>;
  setNotified(id: string, notified: boolean): Promise<void>;
  recent(limit: number): Promise<AlertRecord[]>;
  ping(): Promise<void>;
  close(): Promise<void>;
}

/** JSON shape served by GET /api/alerts and consumed by the core admin dashboard. */
export function presentAlert(alert: AlertRecord) {
  const category = aqiCategoryByKey(alert.categoryKey);

  return {
    id: alert.id,
    device_uuid: alert.deviceUuid,
    device_name: alert.deviceName,
    location_id: alert.locationId,
    location_name: alert.locationName,
    us_aqi: alert.usAqi,
    category: category ? { key: category.key, label: category.label } : null,
    recorded_at: alert.recordedAt.toISOString(),
    notified: alert.notified,
    created_at: alert.createdAt.toISOString(),
  };
}
