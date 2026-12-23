// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useDialogFocus } from '../useDialogFocus';

function DialogHarness({
  onClose,
  closeOnEscape = true,
}: {
  onClose: () => void;
  closeOnEscape?: boolean;
}) {
  const dialogRef = useDialogFocus(true, onClose, { closeOnEscape });
  return (
    <>
      <button type="button" data-testid="trigger">Open dialog</button>
      <section ref={dialogRef} role="dialog" aria-modal="true" aria-label="Test dialog">
        <button type="button">First action</button>
        <button type="button">Last action</button>
      </section>
      <button type="button" data-testid="outside">Outside action</button>
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

beforeEach(() => {
  // jsdom does not calculate layout; treat rendered focusable elements as visible.
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue(
    [{}] as unknown as DOMRectList,
  );
});

describe('useDialogFocus', () => {
  it('moves focus into the dialog and restores it when the dialog unmounts', () => {
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();

    const { unmount } = render(<DialogHarness onClose={() => {}} />);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'First action' }));

    unmount();
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  it('keeps Tab and Shift+Tab navigation inside the dialog', () => {
    render(<DialogHarness onClose={() => {}} />);
    const first = screen.getByRole('button', { name: 'First action' });
    const last = screen.getByRole('button', { name: 'Last action' });

    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it('returns focus to the dialog on the next Tab if focus is moved outside it', () => {
    render(<DialogHarness onClose={() => {}} />);
    const first = screen.getByRole('button', { name: 'First action' });
    const outside = screen.getByTestId('outside');

    outside.focus();
    fireEvent.keyDown(outside, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
  });

  it('closes on Escape by default but supports non-dismissible alerts', () => {
    const onClose = vi.fn();
    const { rerender } = render(<DialogHarness onClose={onClose} />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'First action' }), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    onClose.mockClear();
    rerender(<DialogHarness onClose={onClose} closeOnEscape={false} />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'First action' }), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('makes an empty dialog focusable as a fallback', () => {
    function EmptyDialog() {
      const ref = useDialogFocus(true, () => {});
      return <section ref={ref} role="dialog" aria-modal="true" aria-label="Empty dialog" />;
    }

    render(<EmptyDialog />);
    const dialog = screen.getByRole('dialog', { name: 'Empty dialog' });
    expect(document.activeElement).toBe(dialog);
    expect(dialog.getAttribute('tabindex')).toBe('-1');
  });
});
