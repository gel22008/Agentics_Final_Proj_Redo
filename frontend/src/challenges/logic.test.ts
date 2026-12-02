import { describe, expect, it } from 'vitest';
import { answerBlock, codeLines, formatClock, secondsLeft, triesLabel } from './logic';
import { makeBoard, makeCard } from './testData';

describe('secondsLeft', () => {
  it('counts down from the server value using local elapsed time', () => {
    const board = makeBoard({ secondsRemaining: 120 });
    expect(secondsLeft(board, 1_000, 1_000)).toBe(120);
    expect(secondsLeft(board, 1_000, 11_000)).toBe(110);
    expect(secondsLeft(board, 1_000, 10_500)).toBe(111); // rounds up, like the server
  });

  it('never goes below zero, and is zero outside the challenge phase', () => {
    expect(secondsLeft(makeBoard({ secondsRemaining: 5 }), 0, 60_000)).toBe(0);
    expect(secondsLeft(makeBoard({ phase: 'DISCUSSION', secondsRemaining: 50 }), 0, 0)).toBe(0);
  });
});

describe('formatClock', () => {
  it.each([
    [120, '2:00'],
    [65, '1:05'],
    [9, '0:09'],
    [0, '0:00'],
    [-3, '0:00'],
  ])('%s seconds -> %s', (s, text) => {
    expect(formatClock(s)).toBe(text);
  });
});

describe('codeLines', () => {
  it('keeps blank lines so line numbers match the question', () => {
    expect(codeLines('a\n\nb')).toEqual(['a', '', 'b']);
    expect(codeLines('a\r\nb')).toEqual(['a', 'b']);
  });
});

describe('answerBlock: the answer box is removed whenever the server would refuse', () => {
  const board = makeBoard();

  it('shows the box for an open challenge the player has not tried', () => {
    expect(answerBlock(makeCard(), board, 60)).toBeNull();
  });

  it.each([
    ['solved', makeCard({ status: 'SOLVED' }), board, 60],
    ['time-up', makeCard(), board, 0],
    ['time-up', makeCard({ status: 'CLOSED', triesLeft: 2 }), board, 0],
    ['no-tries', makeCard({ status: 'CLOSED', triesLeft: 0 }), board, 60],
    ['you-tried', makeCard({ attemptsLeft: 0, youTried: true, triesLeft: 2 }), board, 60],
    ['cannot-answer', makeCard({ attemptsLeft: 0, youTried: false }), board, 60],
    ['not-open', makeCard(), makeBoard({ phase: 'DISCUSSION' }), 0],
  ] as const)('%s', (expected, card, b, left) => {
    expect(answerBlock(card, b, left)).toBe(expected);
  });
});

describe('triesLabel', () => {
  it('uses singular and plural', () => {
    expect(triesLabel(makeCard({ triesLeft: 1 }))).toBe('1 team try left');
    expect(triesLabel(makeCard({ triesLeft: 3 }))).toBe('3 team tries left');
  });
});
