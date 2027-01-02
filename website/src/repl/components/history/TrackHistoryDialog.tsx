/**
 * The kept versions of a track, what each would change, and Restore (spec 034 §2.2). Restoring changes
 * the editor's text and nothing that plays.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from '@src/i18n';
import { formatDateTimeIntl } from '@src/i18n/dateFormat';
import cx from '@src/cx';
import { toastActions } from '@src/stores/toastStore';
import { secureApi, type Track, type TrackVersionContent, type TrackVersionInfo } from '@src/lib/secureApi';
import { diffVersion, type DiffLine, type DiffSection } from '@src/lib/lineDiff';
import type { RestoreOutcome } from '../sidebar/hooks/useSupabaseFileManager';
import { usePanelViewport } from '../panel/panelViewport';
import { Modal } from '../ui/Modal';
import { actionButton, DialogBody } from './DialogBody';

export interface TrackHistoryActions {
  sync: (trackId: string) => Promise<void> | undefined;
  now: (trackId: string) => Track | null;
  restore: (trackId: string, versionId: number) => Promise<RestoreOutcome>;
}

interface Props {
  trackId: string;
  trackName: string;
  /** This track is the one in the editor. */
  isOpen: boolean;
  history: TrackHistoryActions;
  onClose: () => void;
}

const MARK: Record<DiffLine['type'], string> = { same: ' ', added: '+', removed: '−' };
const LINE_CLASS: Record<DiffLine['type'], string> = {
  same: 'opacity-70',
  added: 'bg-green-500/20',
  removed: 'bg-red-500/20',
};

function Section({ section, view }: { section: DiffSection; view: 'changes' | 'code' }) {
  const { t } = useTranslation('files');
  if (view === 'code' && section.status === 'removed') return null;
  const note = {
    same: t('trackHistory.same'),
    added: section.name === null ? null : t('trackHistory.stepAdded'),
    removed: section.name === null ? null : t('trackHistory.stepRemoved'),
    changed: section.renamedFrom ? t('trackHistory.stepRenamed', { name: section.renamedFrom }) : null,
  }[section.status];
  const lines: DiffLine[] =
    view === 'code' ? section.code.split('\n').map((text) => ({ type: 'same', text })) : section.lines;
  return (
    <section data-testid="history-section" data-status={section.status} className="mb-3">
      {section.name !== null && <h4 className="text-sm font-semibold">{section.name}</h4>}
      {view === 'changes' && note && <p className="text-xs opacity-80">{note}</p>}
      {view === 'changes' && section.coarse && <p className="text-xs opacity-80">{t('trackHistory.tooLong')}</p>}
      {/* Code reads left to right in every language. Inline: the RTL styles turn `text-left` around. */}
      <pre
        dir="ltr"
        style={{ textAlign: 'left' }}
        className="mt-1 text-xs font-mono overflow-x-auto border border-lineHighlight rounded"
      >
        <code className="block min-w-max py-1">
          {lines.map((line, i) => (
            <span
              key={i}
              data-line={line.type}
              className={cx('block px-2', view === 'changes' && LINE_CLASS[line.type])}
            >
              {view === 'changes' && <span className="select-none me-2">{MARK[line.type]}</span>}
              {line.text}
            </span>
          ))}
        </code>
      </pre>
    </section>
  );
}

export function TrackHistoryDialog({ trackId, trackName, isOpen, history, onClose }: Props) {
  const { t, i18n } = useTranslation('files');
  const { compact } = usePanelViewport();
  const [versions, setVersions] = useState<TrackVersionInfo[] | 'loading' | 'failed'>('loading');
  const [selected, setSelected] = useState<number | null>(null);
  const [shown, setShown] = useState<
    { version: TrackVersionContent; sections: DiffSection[] } | 'loading' | 'failed' | null
  >(null);
  const [view, setView] = useState<'changes' | 'code'>('changes');
  const [restoring, setRestoring] = useState(false);
  const [failed, setFailed] = useState(false);
  // The hook's functions change on every render; the effects below must not follow that.
  const historyRef = useRef(history);
  historyRef.current = history;
  // The latest request wins, and none does once the dialog has gone.
  const request = useRef(0);
  useEffect(() => {
    request.current = 0;
    return () => void (request.current = -1);
  }, []);

  const load = useCallback(async () => {
    setVersions('loading');
    try {
      const [{ versions: found }] = await Promise.all([
        secureApi.getTrackHistory(trackId),
        // What's compared against has to be what the server has, whoever changed it.
        historyRef.current.sync(trackId),
      ]);
      if (request.current >= 0) setVersions(found);
    } catch (error: unknown) {
      console.error('TrackHistory - could not load the versions:', error);
      if (request.current >= 0) setVersions('failed');
    }
  }, [trackId]);
  useEffect(() => void load(), [load]);

  const compare = (version: TrackVersionContent) => {
    const now = historyRef.current.now(trackId);
    setShown({ version, sections: diffVersion(now ?? { code: '' }, version) });
  };

  const choose = async (versionId: number) => {
    const mine = ++request.current;
    setSelected(versionId);
    setFailed(false);
    setShown('loading');
    try {
      const { version } = await secureApi.getTrackVersion(versionId);
      if (request.current === mine) compare(version);
    } catch (error: unknown) {
      console.error('TrackHistory - could not load a version:', error);
      if (request.current === mine) setShown('failed');
    }
  };

  const restore = async () => {
    if (!shown || typeof shown === 'string' || restoring) return;
    setRestoring(true);
    setFailed(false);
    const outcome = await historyRef.current.restore(trackId, shown.version.id);
    if (outcome === 'restored') {
      toastActions.success(t(isOpen ? 'trackHistory.restoredOpen' : 'trackHistory.restored'));
    } else if (outcome !== 'failed') {
      toastActions.warning(t('trackConflict.message'));
    }
    if (request.current < 0) return;
    setRestoring(false);
    // A conflict's own notice, with its two choices, is behind this dialog.
    if (outcome === 'restored' || outcome === 'conflict') return onClose();
    if (outcome === 'changed') compare(shown.version);
    else setFailed(true);
  };

  const date = (value: string) => formatDateTimeIntl(new Date(value), i18n.language);
  const row = cx('w-full text-start px-3 py-2 rounded text-sm hover:bg-lineHighlight', compact && 'min-h-11');
  const showList = !compact || selected === null;
  const showVersion = !compact || selected !== null;

  return (
    <Modal isOpen onClose={onClose} title={t('trackHistory.title', { name: trackName })} size="xl">
      <DialogBody testId="track-history">
        {versions === 'loading' && <p className="text-sm opacity-80">{t('trackHistory.loading')}</p>}
        {versions === 'failed' && (
          <div role="alert" className="text-sm">
            <p className="mb-2">{t('trackHistory.loadFailed')}</p>
            <button type="button" className={actionButton(compact)} onClick={() => void load()}>
              {t('trackHistory.retry')}
            </button>
          </div>
        )}
        {Array.isArray(versions) && versions.length === 0 && <p className="text-sm">{t('trackHistory.empty')}</p>}
        {Array.isArray(versions) && versions.length > 0 && (
          <div className={cx('flex gap-4', compact && 'flex-col')}>
            {showList && (
              <ul className={cx('overflow-y-auto max-h-[60vh]', !compact && 'w-56 shrink-0')}>
                {versions.map((version) => (
                  <li key={version.id}>
                    <button
                      type="button"
                      data-testid="history-version"
                      aria-current={selected === version.id ? 'true' : undefined}
                      disabled={restoring}
                      className={cx(row, selected === version.id && 'bg-selection')}
                      onClick={() => void choose(version.id)}
                    >
                      {date(version.savedAt)}
                      {version.name !== trackName && (
                        <span className="block text-xs opacity-70 truncate">{version.name}</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {showVersion && (
              <div className="flex-1 min-w-0">
                {selected === null && <p className="text-sm opacity-80">{t('trackHistory.choose')}</p>}
                {shown === 'loading' && <p className="text-sm opacity-80">{t('trackHistory.loading')}</p>}
                {shown === 'failed' && (
                  <p role="alert" className="text-sm">
                    {t('trackHistory.loadFailed')}
                  </p>
                )}
                {shown && typeof shown !== 'string' && (
                  <>
                    <div className="flex flex-wrap items-center gap-2 mb-2">
                      {(['changes', 'code'] as const).map((name) => (
                        <button
                          key={name}
                          type="button"
                          aria-pressed={view === name}
                          className={cx(actionButton(compact), view === name && 'bg-selection')}
                          onClick={() => setView(name)}
                        >
                          {t(`trackHistory.${name}`)}
                        </button>
                      ))}
                    </div>
                    {view === 'changes' && <p className="text-xs opacity-80 mb-2">{t('trackHistory.legend')}</p>}
                    <div className="overflow-y-auto max-h-[45vh]">
                      {shown.sections.map((section) => (
                        <Section key={section.key} section={section} view={view} />
                      ))}
                    </div>
                  </>
                )}
                {failed && (
                  <p role="alert" className="text-sm mt-2">
                    {t('trackHistory.failed')}
                  </p>
                )}
                <div className="flex flex-wrap justify-end gap-2 mt-3">
                  {compact && (
                    <button
                      type="button"
                      data-testid="history-back"
                      className={actionButton(compact)}
                      disabled={restoring}
                      onClick={() => {
                        request.current++;
                        setSelected(null);
                        setShown(null);
                      }}
                    >
                      {t('trackHistory.back')}
                    </button>
                  )}
                  {shown && typeof shown !== 'string' && (
                    <button
                      type="button"
                      data-testid="history-restore"
                      className={cx(actionButton(compact), 'font-semibold')}
                      disabled={restoring}
                      onClick={() => void restore()}
                    >
                      {t(restoring ? 'trackHistory.restoring' : 'trackHistory.restore')}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </DialogBody>
    </Modal>
  );
}
