import {main} from './app/main.js';
import {logger} from './platform/logger.js';

main().catch((error: unknown) => {
  logger.error('fatal', {error});
  process.exitCode = 1;
});
