/** Deleted tracks: restore one, or delete it for good after a question (spec 034 §2.3). */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from '@src/i18n';
import { formatDateTimeIntl } from '@src/i18n/dateFormat';
import { toastActions } from '@src/stores/toastStore';
import { secureApi, type DeletedTrack, type Track } from '@src/lib/secureApi';
import { usePanelViewport } from '../panel/panelViewport';
import { ConfirmModal } from '../ui/ConfirmModal';
import { Modal } from '../ui/Modal';
import { actionButton, DialogBody } from './DialogBody';

const DAY_MS = 24 * 60 * 60 * 1000;
export const TRASH_DAYS = 30;

/** Whole days before a deleted track is out of reach, counting the one it's in. */
export function trashDaysLeft(deletedAt: string, now = Date.now()): number {
  const left = Math.ceil((new Date(deletedAt).getTime() + TRASH_DAYS * DAY_MS - now) / DAY_MS);
  return Math.min(TRASH_DAYS, Math.max(0, left));
}

interface Props {
  /** The name of the folder a track was in, or null if it's gone or there was none. */
  folderName: (folder: string | null) => string | null;
  restore: (trackId: string) => Promise<Track>;
  onClose: () => void;
}

export function TrashDialog({ folderName, restore, onClose }: Props) {
  const { t, i18n } = useTranslation('files');
  const { compact } = usePanelViewport();
  const [tracks, setTracks] = useState<DeletedTrack[] | 'loading' | 'failed'>('loading');
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<DeletedTrack | 'all' | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);

  const load = useCallback(async () => {
    setTracks('loading');
    try {
      const { tracks: found } = await secureApi.getTrash();
      if (mounted.current) setTracks(found);
    } catch (error: unknown) {
      console.error('Trash - could not load it:', error);
      if (mounted.current) setTracks('failed');
    }
  }, []);
  useEffect(() => void load(), [load]);

  const run = async (action: () => Promise<void>, failure: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (error: unknown) {
      console.error('Trash - action failed:', error);
      toastActions.error(t(failure));
      // It may be gone already, from another tab: show what's there.
      if (mounted.current) await load();
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const drop = (id: string) =>
    setTracks((list) => (Array.isArray(list) ? list.filter((track) => track.id !== id) : list));

  const restoreOne = (track: DeletedTrack) =>
    run(async () => {
      const restored = await restore(track.id);
      drop(track.id);
      toastActions.success(t('trash.restored', { name: restored.name }));
    }, 'trash.restoreFailed');

  const purge = (what: DeletedTrack | 'all') =>
    run(async () => {
      await secureApi.purgeTrash(what === 'all' ? { all: true } : { trackId: what.id });
      if (what === 'all') setTracks([]);
      else drop(what.id);
    }, 'trash.deleteFailed');

  // Escape reaches every open dialog. With the question up, it answers only the question.
  const close = () => (asking ? setAsking(null) : onClose());
  const button = actionButton(compact);

  return (
    <>
      <Modal isOpen onClose={close} title={t('trash.title')} size="lg">
        <DialogBody testId="trash">
          <p className="text-xs opacity-80 mb-3">{t('trash.note')}</p>
          {tracks === 'loading' && <p className="text-sm opacity-80">{t('trackHistory.loading')}</p>}
          {tracks === 'failed' && (
            <div role="alert" className="text-sm">
              <p className="mb-2">{t('trash.loadFailed')}</p>
              <button type="button" className={button} onClick={() => void load()}>
                {t('trackHistory.retry')}
              </button>
            </div>
          )}
          {Array.isArray(tracks) && tracks.length === 0 && <p className="text-sm">{t('trash.empty')}</p>}
          {Array.isArray(tracks) && tracks.length > 0 && (
            <>
              <ul>
                {tracks.map((track) => {
                  const folder = folderName(track.folder);
                  return (
                    <li
                      key={track.id}
                      data-testid="trash-track"
                      className="flex flex-wrap items-center gap-2 py-2 border-b border-lineHighlight"
                    >
                      <div className="flex-1 min-w-[12rem]">
                        <p className="text-sm font-medium break-words">
                          {folder && <span className="opacity-70">{folder} / </span>}
                          {track.name}
                        </p>
                        <p className="text-xs opacity-80">
                          {t('trash.deletedAt', { date: formatDateTimeIntl(new Date(track.deletedAt), i18n.language) })}
                          {' · '}
                          {t('trash.daysLeft', { days: trashDaysLeft(track.deletedAt) })}
                        </p>
                      </div>
                      <button
                        type="button"
                        data-testid="trash-restore"
                        disabled={busy}
                        className={button}
                        onClick={() => void restoreOne(track)}
                      >
                        {t('trackHistory.restore')}
                      </button>
                      <button
                        type="button"
                        data-testid="trash-purge"
                        disabled={busy}
                        className={`${button} text-red-400`}
                        onClick={() => setAsking(track)}
                      >
                        {t('trash.deleteForever')}
                      </button>
                    </li>
                  );
                })}
              </ul>
              <div className="flex justify-end mt-3">
                <button
                  type="button"
                  data-testid="trash-empty"
                  disabled={busy}
                  className={`${button} text-red-400`}
                  onClick={() => setAsking('all')}
                >
                  {t('trash.emptyTrash')}
                </button>
              </div>
            </>
          )}
        </DialogBody>
      </Modal>
      <ConfirmModal
        isOpen={asking !== null}
        onClose={() => setAsking(null)}
        onConfirm={() => asking && void purge(asking)}
        title={t(asking === 'all' ? 'trash.emptyTrash' : 'trash.deleteForever')}
        message={asking === 'all' ? t('trash.confirmAll') : asking ? t('trash.confirmOne', { name: asking.name }) : ''}
        confirmText={t(asking === 'all' ? 'trash.emptyTrash' : 'trash.deleteForever')}
        variant="danger"
      />
    </>
  );
}
