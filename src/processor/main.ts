import 'reflect-metadata';
import { bootstrapService } from '../common/bootstrap.js';
import { ProcessorModule } from './processor.module.js';

// The processor is a queue worker. It only serves HTTP for container health probes.
await bootstrapService(ProcessorModule, 'processor', 3001);
