import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

// Runs the real scripts/backup.sh against a throwaway local restic repository, with
// `docker` replaced by a stub that prints a fake dump and exits as told.
const hasRestic = spawnSync('restic', ['version']).status === 0;
const skip = hasRestic ? false : 'restic is not installed';

let dir: string;
let env: NodeJS.ProcessEnv;

const backup = (dumpExit: number) =>
    spawnSync('bash', ['scripts/backup.sh'], { env: { ...env, FAKE_DUMP_EXIT: String(dumpExit) }, encoding: 'utf8' });
const snapshots = (tag: string): { paths: string[]; time: string }[] =>
    JSON.parse(execFileSync('restic', ['snapshots', '--tag', tag, '--json'], { env, encoding: 'utf8' }));

before(() => {
    if (!hasRestic) return;
    dir = mkdtempSync(path.join(tmpdir(), 'tubechat-backup-'));
    mkdirSync(path.join(dir, 'bin'));
    const docker = path.join(dir, 'bin', 'docker');
    writeFileSync(docker, '#!/bin/sh\necho "dump $(date +%s%N)"\nexit "${FAKE_DUMP_EXIT:-0}"\n');
    chmodSync(docker, 0o755);
    writeFileSync(path.join(dir, '.env'), 'POSTGRES_PASSWORD=fake\n');
    writeFileSync(path.join(dir, '.backup.env'), `RESTIC_REPOSITORY=${dir}/repo\nRESTIC_PASSWORD=fake\n`);
    env = {
        ...process.env,
        APP_DIR: dir,
        PATH: `${dir}/bin:${process.env.PATH}`,
        RESTIC_REPOSITORY: `${dir}/repo`,
        RESTIC_PASSWORD: 'fake',
        RESTIC_CACHE_DIR: `${dir}/cache`,
    };
});
after(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

test('a failed dump exits non-zero and leaves no snapshot behind', { skip }, () => {
    assert.equal(backup(0).status, 0);
    const good = snapshots('db');
    assert.equal(good.length, 1);

    const failed = backup(1);
    assert.notEqual(failed.status, 0);
    assert.match(failed.stdout, /removing its incomplete snapshot/);
    assert.deepEqual(snapshots('db'), good);
});

test('retention keeps the newest 11 dumps, including the one just taken', { skip }, () => {
    // Backdate 13 older dumps, then run one real backup on top.
    for (let day = 10; day < 23; day++) {
        execFileSync('restic', [
            'backup', '--stdin', '--stdin-filename', `tubechat-2020-01-${day}.dump`, '--time', `2020-01-${day} 03:30:00`,
            '--tag', 'tubechat', '--tag', 'db', '--tag', 'nightly',
        ], { env, input: `old ${day}`, stdio: ['pipe', 'ignore', 'inherit'] });
    }
    const run = backup(0);
    assert.equal(run.status, 0, run.stderr);
    const kept = snapshots('db').sort((a, b) => a.time.localeCompare(b.time));
    assert.equal(kept.length, 11);
    assert.ok(kept.at(-1)!.time > '2026', 'newest snapshot survived');
    assert.ok(!kept.some((s) => s.paths[0].includes('2020-01-10')), 'oldest snapshot was pruned');
});
