// The module on its own: object key layout (stored keys must never change) and configuration
// with a fake host. Database behaviour (cleanup, delete paths, orphans) is tested through the
// AutoLogger variant in apps/autologger/server/src/test (mediaCleanup, mediaSweep, sessionMedia).

import { describe, expect, it } from 'vitest';
import {
  compilationKeyFor,
  configureMedia,
  extForMime,
  type MediaHost,
  type MediaSettings,
  mediaHost,
  mediaSettings,
  peaksKeyFor,
  recordingKeyFor,
} from './index.ts';

describe('object keys', () => {
  it('keep the layout existing objects were stored under', () => {
    expect(recordingKeyFor('ses_1', 'aud_1', 'webm')).toBe('sessions/ses_1/aud_1.webm');
    expect(peaksKeyFor('ses_1', 'aud_1')).toBe('sessions/ses_1/aud_1.peaks.json');
    expect(compilationKeyFor('shw_1', 'cmp_1')).toBe('shows/shw_1/compilations/cmp_1.mp4');
    expect(extForMime('audio/webm;codecs=opus')).toBe('webm');
    expect(extForMime('application/x-unknown', 'Lecture 3.MKV')).toBe('mkv');
    expect(extForMime('application/x-unknown')).toBe('bin');
  });
});

describe('configuration', () => {
  it('reads settings on each use and calls the host it was given', async () => {
    // A lecture-style variant: sources are lectures in courses.
    const deleted: string[] = [];
    const host: MediaHost = {
      spaceTeam: async (_db, courseId) => (courseId === 'crs_1' ? 'tm_1' : null),
      sourceVideos: async () => [
        { id: 'lec_1', spaceId: 'crs_1', title: 'Lecture 1', kind: 'youtube', url: null },
      ],
      recordingsDeleted: async (_db, ids) => {
        deleted.push(...ids);
      },
    };
    let ffmpegPath = 'ffmpeg';
    const settings = (): MediaSettings => ({
      ytDlpPath: 'yt-dlp',
      ytDlpCookiesFile: undefined,
      ytDlpProxy: undefined,
      ytDlpJsRuntime: null,
      ytDlpExtraArgs: [],
      youtubeEnabled: false,
      ffmpegPath,
    });
    configureMedia(host, settings);
    expect(mediaSettings().ffmpegPath).toBe('ffmpeg');
    ffmpegPath = '/opt/ffmpeg';
    expect(mediaSettings().ffmpegPath).toBe('/opt/ffmpeg');
    const db = {} as Parameters<MediaHost['spaceTeam']>[0];
    expect(await mediaHost().spaceTeam(db, 'crs_1')).toBe('tm_1');
    await mediaHost().recordingsDeleted(db, ['aud_1']);
    expect(deleted).toEqual(['aud_1']);
  });
});
