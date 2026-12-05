import 'reflect-metadata';
import { Logger } from '@nestjs/common';

// Keep test output readable; assertions cover the behaviour that the logs describe.
Logger.overrideLogger(false);
