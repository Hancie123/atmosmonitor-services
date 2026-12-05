import 'reflect-metadata';
import { bootstrapService } from '../common/bootstrap.js';
import { IngestionModule } from './ingestion.module.js';

await bootstrapService(IngestionModule, 'ingestion', 3000);
