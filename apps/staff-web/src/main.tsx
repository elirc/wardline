import '@wardline/ui/styles.css';
import { QueryClientProvider } from '@tanstack/react-query';
import { createQueryClient } from '@wardline/ui';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { routes } from './routes';

const router = createBrowserRouter(routes);
// Holds the session and nothing else. What is loaded for a person has a cache of its own.
const queryClient = createQueryClient();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
