import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadBlob } from './download';

describe('downloadBlob', () => {
  const anchor = { href: '', download: '', click: vi.fn() };
  let createSpy: ReturnType<typeof vi.spyOn>;
  let revokeSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    anchor.href = '';
    anchor.download = '';
    anchor.click = vi.fn();
    vi.stubGlobal('document', { createElement: vi.fn(() => anchor) });
    createSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test-url');
    revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('points the anchor at the object URL with the filename and clicks it once', () => {
    const blob = new Blob(['x']);
    downloadBlob(blob, 'program.json');
    expect(createSpy).toHaveBeenCalledWith(blob);
    expect(anchor.href).toBe('blob:test-url');
    expect(anchor.download).toBe('program.json');
    expect(anchor.click).toHaveBeenCalledTimes(1);
  });

  it('does not revoke the URL before returning, or at 999ms; revokes it once at 1000ms', () => {
    downloadBlob(new Blob(['x']), 'a.json');
    expect(revokeSpy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(999);
    expect(revokeSpy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(revokeSpy).toHaveBeenCalledTimes(1);
    expect(revokeSpy).toHaveBeenCalledWith('blob:test-url');
  });

  it('respects a custom revoke delay', () => {
    downloadBlob(new Blob(['x']), 'a.json', 5000);
    vi.advanceTimersByTime(4999);
    expect(revokeSpy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(revokeSpy).toHaveBeenCalledTimes(1);
  });
});
