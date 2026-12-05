import { aqiCategoryByKey } from '../common/aqi.js';
import type { AlertRecord } from './alert-store.js';

/**
 * Decides whether an alert should notify people, to avoid alert fatigue.
 *
 * Notify when the device has no recent notified alert (outside the cooldown), or when
 * conditions have got worse (a higher AQI category) since the last notification.
 */
export function shouldNotify(
  previous: AlertRecord | null,
  next: { categoryKey: string; recordedAt: Date },
  cooldownMs: number,
): boolean {
  if (!previous) {
    return true;
  }

  if (next.recordedAt.getTime() - previous.recordedAt.getTime() >= cooldownMs) {
    return true;
  }

  const previousSeverity = aqiCategoryByKey(previous.categoryKey)?.severity ?? -1;
  const nextSeverity = aqiCategoryByKey(next.categoryKey)?.severity ?? -1;

  return nextSeverity > previousSeverity;
}
