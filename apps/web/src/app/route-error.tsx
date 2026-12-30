import { useEffect } from 'react';
import { isRouteErrorResponse, Link, useRouteError } from 'react-router';
import { Button } from '../components/ui/button';
import { isChunkLoadError, reportClientError } from '../lib/error-reporting';
import { APP_NAME } from '../lib/page-title';

/**
 * Route-level error boundary: a crash in any page renders this instead of a blank screen.
 *
 * Phase 10:
 *   - the crash is reported to the API logs (lib/error-reporting), with its stack;
 *   - "couldn't download this page's code" gets its own message. That happens when a new
 *     version was deployed while the tab was open: the old page files are gone. Reloading
 *     fetches the new version, so we offer exactly that instead of "something went wrong".
 * Technical details are shown in development only.
 */
export function RouteError() {
  const error = useRouteError();
  const chunk = isChunkLoadError(error);
  const message = isRouteErrorResponse(error)
    ? `${error.status} ${error.statusText}`
    : error instanceof Error
      ? error.message
      : 'Unknown error';

  useEffect(() => {
    document.title = `Error · ${APP_NAME}`;
    if (isRouteErrorResponse(error) && error.status === 404) return; // a wrong link, not a bug
    reportClientError({
      kind: chunk ? 'chunk' : 'render',
      message,
      stack: error instanceof Error ? error.stack : undefined,
    });
  }, [error, chunk, message]);

  return (
    <main className="mx-auto max-w-lg px-4 py-16 text-center">
      {chunk ? (
        <>
          <h1 className="text-2xl font-semibold">A new version is available</h1>
          <p className="mt-2 text-slate-600">
            The app was updated while this tab was open. Reload to continue; nothing you saved is
            lost.
          </p>
          <Button className="mt-6" onClick={() => window.location.reload()}>
            Reload
          </Button>
        </>
      ) : (
        <>
          <h1 className="text-2xl font-semibold">Something went wrong</h1>
          <p className="mt-2 text-slate-600">
            The page could not be displayed. The problem has been reported. Please try again.
          </p>
          <div className="mt-6 flex justify-center gap-3">
            <Button variant="secondary" onClick={() => window.location.reload()}>
              Reload page
            </Button>
            <Link
              to="/"
              className="inline-flex items-center rounded-md px-3 py-2 text-sm font-medium text-blue-700 underline"
            >
              Back to start
            </Link>
          </div>
        </>
      )}
      {import.meta.env.DEV && (
        <pre className="mt-6 overflow-auto rounded bg-slate-100 p-3 text-left text-xs text-red-700">
          {message}
        </pre>
      )}
    </main>
  );
}
