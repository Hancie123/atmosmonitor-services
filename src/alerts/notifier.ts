import { Logger } from '@nestjs/common';
import type { AlertRecord } from './alert-store.js';
import { presentAlert } from './alert-store.js';

export const NOTIFIER = Symbol('NOTIFIER');

export interface Notifier {
  notify(alert: AlertRecord): Promise<void>;
}

/**
 * Posts alerts to an incoming webhook (Slack, Microsoft Teams workflow, Discord, ntfy …).
 * The payload carries a human-readable `text` (or `content`) plus the structured alert.
 * When no URL is configured, alerts are only logged.
 */
export class WebhookNotifier implements Notifier {
  private readonly logger = new Logger(WebhookNotifier.name);

  constructor(
    private readonly url: string | undefined,
    private readonly timeoutMs = 5000,
  ) {}

  async notify(alert: AlertRecord): Promise<void> {
    const presented = presentAlert(alert);
    const text =
      `⚠️ AQI ${alert.usAqi} (${presented.category?.label ?? alert.categoryKey}) at ${alert.locationName ?? 'unassigned location'} ` +
      `reported by ${alert.deviceName} at ${presented.recorded_at}`;

    if (!this.url) {
      this.logger.log(`[no webhook configured] ${text}`);

      return;
    }

    const response = await fetch(this.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, content: text, alert: presented }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      throw new Error(`Webhook responded with HTTP ${response.status}`);
    }
  }
}
