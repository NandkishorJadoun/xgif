import { describe, expect, test } from 'bun:test';
import { humanBytes } from '../src/cli.ts';

const PROJECT_DIR = new URL('..', import.meta.url).pathname;

function runCli(args: string[]): { exitCode: number; stdout: string; stderr: string } {
  const proc = Bun.spawnSync(['bun', 'run', 'src/cli.ts', ...args], {
    cwd: PROJECT_DIR,
    stdout: 'pipe',
    stderr: 'pipe',
    stdin: 'ignore',
  });
  return {
    exitCode: proc.exitCode,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  };
}

describe('humanBytes', () => {
  test('formats bytes, KB and MB', () => {
    expect(humanBytes(0)).toBe('0 B');
    expect(humanBytes(512)).toBe('512 B');
    expect(humanBytes(1024)).toBe('1.00 KB');
    expect(humanBytes(1536)).toBe('1.50 KB');
    expect(humanBytes(95_200)).toBe('93.0 KB');
    expect(humanBytes(1_048_576)).toBe('1.00 MB');
    expect(humanBytes(5_500_000)).toBe('5.25 MB');
    expect(humanBytes(11_000_000)).toBe('10.5 MB');
  });
});

describe('cli', () => {
  test('--help prints usage and exits 0', () => {
    const res = runCli(['--help']);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain('Usage:');
    expect(res.stdout).toContain('--keep-mp4');
  });

  test('--version prints the version', () => {
    const res = runCli(['--version']);
    expect(res.exitCode).toBe(0);
    expect(res.stdout.trim()).toBe('xgif 1.0.0');
  });

  test('missing URL is a usage error (exit 2)', () => {
    const res = runCli([]);
    expect(res.exitCode).toBe(2);
    expect(res.stderr).toContain('Missing post URL');
  });

  test('a link that is not a post on X is rejected without network access (exit 2)', () => {
    const res = runCli(['https://example.com/not-a-post']);
    expect(res.exitCode).toBe(2);
    expect(res.stderr).toContain('does not look like a link to a post on X');
  });

  test('--json turns errors into JSON on stderr and keeps stdout empty', () => {
    const res = runCli(['https://example.com/not-a-post', '--json']);
    expect(res.exitCode).toBe(2);
    expect(res.stdout).toBe('');
    const parsed = JSON.parse(res.stderr);
    expect(parsed.error.code).toBe('INVALID_URL');
  });

  test('bad numeric option values are rejected before any network access', () => {
    const res = runCli(['https://x.com/jack/status/20', '--width', 'abc']);
    expect(res.exitCode).toBe(2);
    expect(res.stderr).toContain('--width expects a number');
  });

  test('out-of-range option values are rejected by validation', () => {
    const res = runCli(['https://x.com/jack/status/20', '--colors', '1']);
    expect(res.exitCode).toBe(2);
    expect(res.stderr).toContain('--colors must be an integer between 2 and 256');
  });

  test('unknown options are usage errors', () => {
    const res = runCli(['--frobnicate']);
    expect(res.exitCode).toBe(2);
    expect(res.stderr).toContain('Unknown option --frobnicate');
  });

  test('info without a URL is a usage error', () => {
    const res = runCli(['info']);
    expect(res.exitCode).toBe(2);
    expect(res.stderr).toContain('Missing post URL');
  });
});
