import { Link, useParams } from 'react-router-dom';
import { PlaceholderPage } from './PlaceholderPage';

// REDO STAND-IN: the real role screen is Jiya's. This only adds a way to reach the challenges,
// since the redo has no round engine to move players there automatically.
export function RolePage() {
  const code = useParams().code ?? '';
  return (
    <PlaceholderPage title="Your role">
      <p>The role reveal comes from Jiya’s part of the game.</p>
      <p>
        <Link to={`/room/${encodeURIComponent(code)}/challenge`}>Go to the challenges</Link>
      </p>
    </PlaceholderPage>
  );
}
