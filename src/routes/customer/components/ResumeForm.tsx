import { useState, type FormEvent } from 'react';
import { signInAsGuest } from '../../../lib/auth.js';
import { useAuth } from '../../../lib/hooks/useAuth.js';
import { claimTicket, reasonOf } from '../../../lib/functions.js';
import { rememberTicket } from '../../../lib/myTickets.js';
import { useT } from '../../../lib/i18n/LanguageContext.js';
import { Spinner } from '../../../components/Spinner.js';

interface Props {
  shopId: string;
  queueId: string;
  onClaimed: (ticketId: string) => void;
}

/** Getting a place back on a new device, using the code from joining. */
export function ResumeForm({ shopId, queueId, onClaimed }: Props) {
  const { t } = useT();
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) {
    return (
      <button type="button" className="link" onClick={() => setOpen(true)}>
        {t('resumeForm.prompt')}
      </button>
    );
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    const entered = code.trim();
    if (!entered) return;

    setBusy(true);
    setError(null);
    void (async () => {
      try {
        if (!user) await signInAsGuest();
        const result = await claimTicket({ shopId, queueId, resumeCode: entered });
        rememberTicket(shopId, queueId, result.ticketId);
        onClaimed(result.ticketId);
      } catch (e) {
        // Worded here, in the reader's language, rather than passing on the
        // server's English — and a fault that is not about the code reads as
        // "try again", not as a stack of internals.
        const reason = reasonOf(e);
        setError(
          t(
            reason === 'ticket-not-found'
              ? 'resumeForm.noMatch'
              : reason === 'ticket-not-waiting'
                ? 'resumeForm.notActive'
                : 'resumeForm.failed',
          ),
        );
      } finally {
        setBusy(false);
      }
    })();
  }

  return (
    <form onSubmit={onSubmit} className="stack">
      <label htmlFor="resume-code">{t('resumeForm.codeLabel')}</label>
      <input
        id="resume-code"
        value={code}
        onChange={(e) => setCode(e.target.value.toUpperCase())}
        // One letter, one digit, no ambiguous letters.
        maxLength={2}
        autoCapitalize="characters"
        autoComplete="off"
        spellCheck={false}
        className="code-input"
        autoFocus
        required
      />
      <p className="hint">{t('resumeForm.hint')}</p>
      <div className="row">
        <button type="submit" disabled={busy}>
          {busy && <Spinner />} {t('resumeForm.submit')}
        </button>
        <button type="button" className="secondary" onClick={() => setOpen(false)}>
          {t('common.cancel')}
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
