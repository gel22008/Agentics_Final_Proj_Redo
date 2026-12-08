import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { RoleCards } from './RoleCards';

describe('RoleCards', () => {
  it('keeps the Mafia card classified (visually and for screen readers) until revealed', async () => {
    render(<RoleCards />);
    expect(screen.queryByRole('heading', { name: 'Mafia' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Classified' })).toBeInTheDocument();

    const reveal = screen.getByRole('button', { name: 'Reveal the hidden role' });
    expect(reveal).toHaveAttribute('aria-pressed', 'false');
    await userEvent.setup().click(reveal);

    expect(screen.getByRole('heading', { name: 'Mafia' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Classified' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hide the Mafia card' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows the three team roles with the same mission', () => {
    render(<RoleCards />);
    for (const name of ['Detective', 'Hacker', 'Civilian']) {
      const card = screen.getByRole('heading', { name }).closest('li')!;
      expect(within(card).getByText(/same mission as the rest of the team/i)).toBeInTheDocument();
    }
  });

  it('flips a team card with its button and back again', async () => {
    render(<RoleCards />);
    const user = userEvent.setup();
    const flip = screen.getByRole('button', { name: 'Flip the Hacker card' });

    await user.click(flip);
    expect(flip).toHaveAttribute('aria-pressed', 'true');
    expect(flip.closest('li')).toHaveAttribute('data-flipped', 'true');

    await user.click(flip);
    expect(flip).toHaveAttribute('aria-pressed', 'false');
    expect(flip.closest('li')).not.toHaveAttribute('data-flipped');
  });
});
