import { Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './layout/Layout';
import { ChallengePage } from './pages/ChallengePage';
import { GamePage } from './pages/GamePage';
import { HomePage } from './pages/HomePage';
import { LobbyPage } from './pages/LobbyPage';
import { MatchHistoryPage } from './pages/MatchHistoryPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { ResultPage } from './pages/ResultPage';
import { RolePage } from './pages/RolePage';

/** Route table only; providers and the router are set up in main.tsx (and by tests). */
export function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<HomePage />} />
        <Route path="history" element={<MatchHistoryPage />} />
        <Route path="room/:code" element={<LobbyPage />} />
        <Route path="room/:code/role" element={<RolePage />} />
        <Route path="room/:code/challenge" element={<ChallengePage />} />
        <Route path="room/:code/play" element={<GamePage />} />
        <Route path="room/:code/vote" element={<Navigate to="../play" relative="path" replace />} />
        <Route path="room/:code/result" element={<ResultPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
