// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DiagnosticLabResults } from '../DiagnosticLabResults';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        'healthcare.consultation.labResultsHeading': 'Laboratory Orders & Results',
        'healthcare.consultation.labResultsLoadError':
          'Laboratory results could not be loaded. Check your access and retry.',
        'common.retry': 'Try Again',
      })[key] ?? key,
  }),
}));

describe('DiagnosticLabResults', () => {
  it('shows a clear query error and invokes retry when requested', () => {
    const retry = vi.fn();
    render(
      <DiagnosticLabResults
        orders={[]}
        isLoading={false}
        isError
        onRetry={retry}
      />,
    );

    expect(screen.getByRole('alert').textContent).toContain(
      'Laboratory results could not be loaded. Check your access and retry.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(retry).toHaveBeenCalledOnce();
  });
});
