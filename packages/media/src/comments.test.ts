import { describe, expect, it } from 'vitest';
import { commentsUnchanged, hotspots, parseTimestamps, toCommentRows } from './comments.ts';

const starts = (text: string, duration: number | null = 7200) =>
  parseTimestamps(text, duration).map((a) =>
    a.endSec === null ? a.startSec : [a.startSec, a.endSec],
  );

describe('parseTimestamps', () => {
  it('reads m:ss, h:mm:ss, long-stream minutes, ranges and several stamps', () => {
    expect(starts('12:34 when he falls off the chair')).toEqual([754]);
    expect(starts('1:02:03 💀')).toEqual([3723]);
    expect(starts('at 105:20 in the stream', null)).toEqual([6320]);
    expect(starts('12:34-13:10 and 45:10 – 46:00')).toEqual([
      [754, 790],
      [2710, 2760],
    ]);
    expect(starts('0:45 then 0:45 again, then 3:15')).toEqual([45, 195]);
  });

  it('ignores scores, clock times, spelled-out times and bad clocks', () => {
    expect(starts('they won 3:2 at 3:30 pm, at 12 mins in')).toEqual([]);
    expect(starts('12:34:56:78 and 1:75 and 4.2:30')).toEqual([]);
    // Seen in real comments.
    expect(starts('it took until 5-6:30 in the morning, home by 11:15 at night')).toEqual([]);
    expect(starts('so true 1:11:38 I would')).toEqual([4298]);
  });

  it('drops stamps past the video end and backwards ranges', () => {
    expect(starts('59:00 and 1:30:00', 3600)).toEqual([3540]);
    expect(starts('10:00-9:00')).toEqual([600]);
    expect(starts('50:00-70:00', 3600)).toEqual([3000]);
  });
});

describe('toCommentRows', () => {
  it('keeps the uploader name only, maps replies, skips junk', () => {
    const rows = toCommentRows(
      [
        {
          id: 'a',
          parent: 'root',
          text: '2:00 lol',
          like_count: 10,
          author: '@fan',
          author_is_uploader: false,
        },
        {
          id: 'a.b',
          parent: 'a',
          text: 'yes',
          author: '@Host',
          author_is_uploader: true,
          is_favorited: true,
        },
        { id: 'a', parent: 'root', text: 'duplicate' },
        { parent: 'root', text: 'no id' },
      ],
      600,
    );
    expect(rows.map((r) => [r.commentId, r.parentId, r.uploaderName, r.ordinal])).toEqual([
      ['a', null, null, 0],
      ['a.b', 'a', '@Host', 1],
    ]);
    expect(rows[0]!.anchors).toEqual([{ startSec: 120, endSec: null }]);
    expect(rows[1]!.hearted).toBe(true);
  });
});

describe('hotspots', () => {
  it('groups stamps within the window and ranks by likes plus a per-comment bonus', () => {
    const a = (commentId: string, likeCount: number, startSec: number) => ({
      sessionId: 's',
      commentId,
      text: commentId,
      likeCount,
      startSec,
      endSec: null,
    });
    const [best, next] = hotspots([
      a('x', 100, 600),
      a('y', 3, 615),
      a('z', 50, 2000),
      a('x', 100, 610),
    ]);
    expect(best).toMatchObject({ startSec: 600, endSec: 615, comments: 2, likes: 103, score: 113 });
    expect(best!.top.map((t) => t.id)).toEqual(['x', 'y']);
    expect(next).toMatchObject({ startSec: 2000, comments: 1, score: 55 });
  });

  it('splits a comment with several timestamps between them', () => {
    const list = hotspots([
      {
        sessionId: 's',
        commentId: 'two',
        text: '',
        likeCount: 100,
        startSec: 100,
        endSec: null,
        stamps: 2,
      },
      {
        sessionId: 's',
        commentId: 'two',
        text: '',
        likeCount: 100,
        startSec: 900,
        endSec: null,
        stamps: 2,
      },
      {
        sessionId: 's',
        commentId: 'one',
        text: '',
        likeCount: 60,
        startSec: 500,
        endSec: null,
        stamps: 1,
      },
    ]);
    // 60 + 5 beats (100 + 5) / 2 = 52.5 at each of the list's moments.
    expect(list.map((h) => [h.startSec, h.likes, h.score])).toEqual([
      [500, 60, 65],
      [100, 50, 53],
      [900, 50, 53],
    ]);
  });
});

describe('commentsUnchanged', () => {
  it('allows max(5, 1%) and never skips unknown counts', () => {
    expect(commentsUnchanged(100, 105)).toBe(true);
    expect(commentsUnchanged(100, 106)).toBe(false);
    expect(commentsUnchanged(10000, 9900)).toBe(true);
    expect(commentsUnchanged(10000, 9899)).toBe(false);
    expect(commentsUnchanged(null, 5)).toBe(false);
    expect(commentsUnchanged(5, null)).toBe(false);
  });
});
