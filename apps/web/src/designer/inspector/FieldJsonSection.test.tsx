import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { FieldJsonSection } from './FieldJsonSection';

describe('FieldJsonSection', () => {
  it('shows the canonical JSON heading and the element id', () => {
    render(<FieldJsonSection element={{ id: 'text-puls-1', element: 'TextInput', label: 'Text: Puls' }} />);

    expect(screen.getByText('Canonical Field JSON')).toBeInTheDocument();
    expect(screen.getByText(/text-puls-1/)).toBeInTheDocument();
  });
});
