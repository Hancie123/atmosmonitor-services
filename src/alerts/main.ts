import 'reflect-metadata';
import { bootstrapService } from '../common/bootstrap.js';
import { AlertsModule } from './alerts.module.js';

await bootstrapService(AlertsModule, 'alerts', 3002);
