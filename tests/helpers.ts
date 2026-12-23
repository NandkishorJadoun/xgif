import { XgifError, errorMessage } from '../src/errors.ts';

/** Generate a small test MP4 with ffmpeg's built-in testsrc2 pattern. */
export async function makeSampleMp4(
  ffmpeg: string,
  outPath: string,
  opts: { width?: number; height?: number; rate?: number; duration?: number } = {},
): Promise<void> {
  const width = opts.width ?? 320;
  const height = opts.height ?? 180;
  const rate = opts.rate ?? 30;
  const duration = opts.duration ?? 1.5;
  const proc = Bun.spawn(
    [
      ffmpeg,
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `testsrc2=size=${width}x${height}:rate=${rate}:duration=${duration}`,
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      outPath,
    ],
    { stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' },
  );
  const [stderr, exitCode] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  if (exitCode !== 0) {
    throw new XgifError('CONVERT', 'Could not generate the test MP4.', errorMessage(stderr));
  }
}
