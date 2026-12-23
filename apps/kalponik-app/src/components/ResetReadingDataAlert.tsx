import React, { useState } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import Alert from './Alert';
import { ToggleRow } from './DeleteConfirmAlert';

/** Confirms starting a book over; highlights and notes go only when asked for. */
const ResetReadingDataAlert: React.FC<{
  onCancel: () => void;
  onConfirm: (notes: boolean) => void;
}> = ({ onCancel, onConfirm }) => {
  const _ = useTranslation();
  const [notes, setNotes] = useState(false);
  return (
    <Alert
      title={_('Reset reading data?')}
      message={_(
        'Your place and reading status in this book are cleared on all your devices. The book stays in your library.',
      )}
      confirmLabel={_('Reset')}
      confirmButtonClassName={notes ? 'btn-error' : 'btn-warning'}
      onCancel={onCancel}
      onConfirm={() => onConfirm(notes)}
    >
      <ToggleRow
        label={_('Also delete highlights and notes')}
        description={_('Highlights, notes and bookmarks are kept unless you turn this on.')}
        checked={notes}
        destructive
        onChange={setNotes}
      />
    </Alert>
  );
};

export default ResetReadingDataAlert;
