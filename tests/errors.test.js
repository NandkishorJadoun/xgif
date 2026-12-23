import { describe, expect, test } from 'bun:test';
import { XgifError, errorMessage, isXgifError } from '../src/errors.js';

describe('XgifError', () => {
  test('carries code, message and optional details', () => {
    const err = new XgifError('NOT_FOUND', 'Post 1 was not found.', 'fxtwitter: post not found');
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(XgifError);
    expect(err.name).toBe('XgifError');
    expect(err.code).toBe('NOT_FOUND');
    expect(err.message).toBe('Post 1 was not found.');
    expect(err.details).toBe('fxtwitter: post not found');
    expect(isXgifError(err)).toBe(true);
  });

  test('details is optional', () => {
    const err = new XgifError('CONVERT', 'failed');
    expect(err.details).toBeUndefined();
    expect(isXgifError(err)).toBe(true);
  });

  test('isXgifError is false for other errors and non-errors', () => {
    expect(isXgifError(new Error('x'))).toBe(false);
    expect(isXgifError(null)).toBe(false);
    expect(isXgifError({ code: 'NOT_FOUND' })).toBe(false);
  });
});

describe('errorMessage', () => {
  test('reads Error messages and stringifies everything else', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom');
    expect(errorMessage(new XgifError('E', 'coded'))).toBe('coded');
    expect(errorMessage('plain')).toBe('plain');
    expect(errorMessage(42)).toBe('42');
    expect(errorMessage(null)).toBe('null');
  });
});
