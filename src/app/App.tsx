import { ErrorBoundary } from '../components/ui/ErrorBoundary';
import { StudioPage } from '../pages/StudioPage';
import { StudioProvider } from '../state/StudioContext';

export function App() {
  return (
    <ErrorBoundary fallbackTitle="NUMORA Studio encountered an error">
      <StudioProvider>
        <StudioPage />
      </StudioProvider>
    </ErrorBoundary>
  );
}
