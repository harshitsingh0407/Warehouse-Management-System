import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from 'react-router';
import { Toaster } from 'sonner';
import { AuthProvider } from '../features/auth/auth-provider';
import { queryClient } from './query-client';
import { router } from './router';

/**
 * App root. Provider order matters: AuthProvider needs the QueryClient (to clear cached data
 * on sign-out), and every route needs both.
 */
export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
      {/* Toast notifications ("Item SKU-100 saved"), announced to screen readers by sonner */}
      <Toaster richColors position="top-right" closeButton />
    </QueryClientProvider>
  );
}
