import { readFileSync } from 'node:fs';
import { Logger } from '@nestjs/common';
import mysql, { type Pool, type PoolOptions, type ResultSetHeader, type RowDataPacket } from 'mysql2/promise';
import type { AlertRecord, AlertStore, NewAlert } from './alert-store.js';

export interface MySqlOptions {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  /** Path to a CA bundle. When set, TLS is required (Azure MySQL / RDS). */
  sslCaPath?: string;
  /** Create the database when it is missing (RDS only creates one database at provisioning). */
  createDatabase: boolean;
}

interface AlertRow extends RowDataPacket {
  id: string;
  device_uuid: string;
  device_name: string;
  location_id: number | null;
  location_name: string | null;
  us_aqi: number;
  category: string;
  recorded_at: Date;
  notified: number;
  correlation_id: string | null;
  created_at: Date;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS aqi_alerts (
  id             CHAR(36)          NOT NULL PRIMARY KEY,
  device_uuid    CHAR(36)          NOT NULL,
  device_name    VARCHAR(100)      NOT NULL,
  location_id    BIGINT UNSIGNED   NULL,
  location_name  VARCHAR(255)      NULL,
  us_aqi         SMALLINT UNSIGNED NOT NULL,
  category       VARCHAR(32)       NOT NULL,
  recorded_at    DATETIME          NOT NULL,
  notified       TINYINT(1)        NOT NULL DEFAULT 0,
  correlation_id VARCHAR(128)      NULL,
  created_at     DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY aqi_alerts_device_recorded_unique (device_uuid, recorded_at),
  KEY aqi_alerts_recorded_at_index (recorded_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;

/** MySQL adapter. All timestamps are stored in UTC. */
export class MySqlAlertStore implements AlertStore {
  private readonly logger = new Logger(MySqlAlertStore.name);

  private constructor(private readonly pool: Pool) {}

  static async connect(options: MySqlOptions): Promise<MySqlAlertStore> {
    const base: PoolOptions = {
      host: options.host,
      port: options.port,
      user: options.user,
      password: options.password,
      timezone: 'Z',
      connectionLimit: 10,
      ssl: options.sslCaPath ? { ca: readFileSync(options.sslCaPath, 'utf8'), rejectUnauthorized: true } : undefined,
    };

    if (options.createDatabase) {
      const admin = await mysql.createConnection(base);
      await admin.query(`CREATE DATABASE IF NOT EXISTS \`${options.database.replace(/`/g, '')}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
      await admin.end();
    }

    const pool = mysql.createPool({ ...base, database: options.database });
    await pool.query(SCHEMA);

    const store = new MySqlAlertStore(pool);
    store.logger.log(`Connected to MySQL ${options.host}/${options.database}`);

    return store;
  }

  async insert(alert: NewAlert): Promise<AlertRecord | null> {
    const [result] = await this.pool.execute<ResultSetHeader>(
      `INSERT IGNORE INTO aqi_alerts
         (id, device_uuid, device_name, location_id, location_name, us_aqi, category, recorded_at, notified, correlation_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        alert.id,
        alert.deviceUuid,
        alert.deviceName,
        alert.locationId,
        alert.locationName,
        alert.usAqi,
        alert.categoryKey,
        alert.recordedAt,
        alert.notified ? 1 : 0,
        alert.correlationId,
      ],
    );

    return result.affectedRows === 0 ? null : { ...alert, createdAt: new Date() };
  }

  async latestNotified(deviceUuid: string): Promise<AlertRecord | null> {
    const [rows] = await this.pool.execute<AlertRow[]>(
      'SELECT * FROM aqi_alerts WHERE device_uuid = ? AND notified = 1 ORDER BY recorded_at DESC LIMIT 1',
      [deviceUuid],
    );

    return rows[0] ? this.hydrate(rows[0]) : null;
  }

  async setNotified(id: string, notified: boolean): Promise<void> {
    await this.pool.execute('UPDATE aqi_alerts SET notified = ? WHERE id = ?', [notified ? 1 : 0, id]);
  }

  async recent(limit: number): Promise<AlertRecord[]> {
    // LIMIT cannot be a bound parameter with execute(), so the value is clamped integer input.
    const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
    const [rows] = await this.pool.query<AlertRow[]>(`SELECT * FROM aqi_alerts ORDER BY recorded_at DESC LIMIT ${safeLimit}`);

    return rows.map((row) => this.hydrate(row));
  }

  async ping(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private hydrate(row: AlertRow): AlertRecord {
    return {
      id: row.id,
      deviceUuid: row.device_uuid,
      deviceName: row.device_name,
      locationId: row.location_id === null ? null : Number(row.location_id),
      locationName: row.location_name,
      usAqi: row.us_aqi,
      categoryKey: row.category,
      recordedAt: row.recorded_at,
      notified: row.notified === 1,
      correlationId: row.correlation_id,
      createdAt: row.created_at,
    };
  }
}
