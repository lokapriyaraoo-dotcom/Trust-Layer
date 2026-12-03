const test = require('node:test');
const assert = require('node:assert/strict');

test('API module refuses to start without required secrets', () => {
  const { spawnSync } = require('node:child_process');
  const result = spawnSync(process.execPath, ['-e', "require('./src/server')"], {
    cwd: __dirname + '/..',
    env: { PATH: process.env.PATH, NODE_ENV: 'test' },
    encoding: 'utf8'
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /DATABASE_URL environment variable is required/);
});
