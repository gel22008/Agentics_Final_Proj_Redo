/** How each side wins (SPECIFICATION.md §6). */
export function WinConditions() {
  return (
    <div className="win-grid">
      <section className="win-card win-card--team" aria-labelledby="win-team">
        <p className="win-card__eyebrow">3 players</p>
        <h3 id="win-team">The team escapes</h3>
        <ul>
          <li>Solve 8 unique challenges, or</li>
          <li>Vote the Mafia out.</li>
        </ul>
      </section>
      <p className="win-grid__vs" aria-hidden="true">
        VS
      </p>
      <section className="win-card win-card--mafia" aria-labelledby="win-mafia">
        <p className="win-card__eyebrow">1 player</p>
        <h3 id="win-mafia">The Mafia wins</h3>
        <ul>
          <li>Survive until round 5 ends, or</li>
          <li>Be left with only one other active player.</li>
        </ul>
      </section>
    </div>
  );
}
