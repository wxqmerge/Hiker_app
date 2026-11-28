import { describe, it, expect, afterAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import UnofficialBanner from '../../components/UnofficialBanner';
import { setGroupConfig } from '../../utils/config';

describe('UnofficialBanner', () => {
  afterAll(() => {
    setGroupConfig({ name: null });
  });

  it('renders nothing for groups that own their app (sothh)', () => {
    setGroupConfig({ name: 'sothh' });
    const { container } = render(<UnofficialBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders a loud UNOFFICIAL notice for the ramblers group', () => {
    setGroupConfig({ name: 'ramblers' });
    render(<UnofficialBanner />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('UNOFFICIAL');
    expect(alert).toHaveTextContent('not run by the Monday Ramblers');
    expect(alert).toHaveTextContent('mondayramblers.bravesites.com');
  });

  it('links the whole strip to the official club site in a new tab', () => {
    setGroupConfig({ name: 'ramblers' });
    render(<UnofficialBanner />);
    const link = screen.getByRole('alert').querySelector('a');
    expect(link).toHaveAttribute('href', 'https://mondayramblers.bravesites.com');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
  });
});
