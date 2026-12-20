'use strict';

const app = require('./app');
const config = require('./config');
const db = require('./db');
const storage = require('./services/storage');
const worker = require('./worker');

// Fail before listening, not on the first upload.
let storageDriver;
try {
  storageDriver = storage.assertConfigured();
} catch (err) {
  // eslint-disable-next-line no-console
  console.error(JSON.stringify({ level: 'fatal', msg: 'storage_misconfigured', error: err.message }));
  process.exit(1);
}

const server = app.listen(config.port, '0.0.0.0', () => {
  // eslint-disable-next-line no-console
  console.log(
    JSON.stringify({
      level: 'info',
      msg: 'orbis_backend_started',
      ts: new Date().toISOString(),
      env: config.env,
      port: config.port,
      dbPath: config.dbPath,
      uploadDir: config.uploadDir,
      storageDriver,
      aiConfigured: config.ai.enabled,
      worker: workerStart,
    })
  );
});

// The trends desk starts after the server is listening: a source that cannot
// answer must not stop the app from coming up.
const workerStart = worker.start();

function shutdown(signal) {
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ level: 'info', msg: 'shutting_down', signal }));
  worker.stop();
  server.close(() => {
    try {
      db.close();
    } catch (err) {
      /* ignore */
    }
    process.exit(0);
  });
  // Do not hang forever on open keep-alive sockets.
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

module.exports = server;
