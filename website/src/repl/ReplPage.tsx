/**
 * The REPL as /repl/* shows it: loads the library, then mounts the REPL with it. Until the library is
 * here there is no editor, because an editor over an empty library could save over a track.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from '@src/i18n';
import { Repl } from './Repl';
import { loadLibrary, NoSessionError } from '../lib/loadLibrary';
import { clearSessionCookies } from '../lib/authCookies';
import { loginUrlForCurrentLocation } from '../lib/authRedirect';
import { TreeDataTransformer } from '../lib/TreeDataTransformer';
import type { SSRData } from '../types/ssr';

const RETRY_DELAYS_MS = [500, 2000];
/** A stalled download never fails by itself: after this long the button is there anyway. */
const SLOW_MS = 20_000;

/** The cookie outlived the browser's session. Left in place it would bring the user straight back here. */
function signInAgain() {
  clearSessionCookies();
  window.location.href = loginUrlForCurrentLocation();
}

export async function withLibrary(page: SSRData): Promise<SSRData> {
  const { tracks, folders } = await loadLibrary();
  const tree = TreeDataTransformer.transformToTree(tracks as never, folders as never);
  return {
    ...page,
    libraryPending: false,
    tracks,
    folders,
    hierarchical: { id: 'root', children: (tree.root.children || []) as never },
  };
}

export function ReplPage({ ssrData = null }: { ssrData?: SSRData | null }) {
  const { t } = useTranslation('files');
  const [data, setData] = useState(ssrData);
  const [failed, setFailed] = useState(false);
  const [slow, setSlow] = useState(false);
  const cancelRef = useRef(() => {});
  const pending = Boolean(data?.libraryPending);

  const load = useCallback(() => {
    cancelRef.current();
    let cancelled = false;
    setFailed(false);
    setSlow(false);
    const slowTimer = setTimeout(() => setSlow(true), SLOW_MS);
    cancelRef.current = () => {
      cancelled = true;
      clearTimeout(slowTimer);
    };
    (async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          const loaded = await withLibrary(ssrData!);
          if (!cancelled) setData(loaded);
          return;
        } catch (error) {
          console.error('ReplPage - could not load the library:', error);
          if (cancelled) return;
          if (error instanceof NoSessionError) return signInAgain();
          if (attempt >= RETRY_DELAYS_MS.length) return setFailed(true);
          await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
        }
      }
    })();
  }, [ssrData]);

  useEffect(() => {
    if (!pending) return;
    load();
    return () => cancelRef.current();
  }, [pending, load]);

  if (!pending) return <Repl ssrData={data} />;
  return (
    <div className="h-app-height flex flex-col items-center justify-center gap-4 bg-background text-foreground">
      <p role="status">{failed ? t('trackHistory.loadFailed') : t('trackHistory.loading')}</p>
      {(failed || slow) && (
        <button type="button" onClick={load} className="px-4 py-2 rounded border border-lineHighlight">
          {t('trackHistory.retry')}
        </button>
      )}
    </div>
  );
}
