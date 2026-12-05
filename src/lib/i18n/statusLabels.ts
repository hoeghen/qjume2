import type { QueueStatus } from '../../types/index.js';
import type { TFunction } from './LanguageContext.js';

/** `null` for `open`, which carries no badge. */
export function statusBadgeLabel(t: TFunction, status: QueueStatus): string | null {
  return status === 'closed' ? t('status.badge.closed') : null;
}
