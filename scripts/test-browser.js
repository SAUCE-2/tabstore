// Share one lock across worktrees. SQLite provides OS locks on Linux, macOS and
// Windows and releases them even if the runner crashes. No data is stored.
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const files = process.argv.slice(2);
if (!files.length) files.push('test/browser/*.test.js');

const lock = new DatabaseSync(join(homedir(), '.tabstore-browser.sqlite'));
try {
  console.log('Waiting for the TabStore browser test lock…');
  lock.exec('PRAGMA busy_timeout = 1800000; BEGIN EXCLUSIVE');
  const result = spawnSync(process.execPath, ['--test', '--test-concurrency=2', ...files], {
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  lock.close();
}
