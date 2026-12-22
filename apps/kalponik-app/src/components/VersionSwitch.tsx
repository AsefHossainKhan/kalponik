import clsx from 'clsx';
import React from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import SegmentedControl from './SegmentedControl';

type Version = 'original' | 'reflowed';

/** Picks between a PDF and the reflowable EPUB made from it. */
const VersionSwitch: React.FC<{
  version: Version;
  onChange: (version: Version) => void;
  className?: string;
}> = ({ version, onChange, className }) => {
  const _ = useTranslation();
  return (
    <SegmentedControl<Version>
      ariaLabel={_('Book version')}
      options={[
        { value: 'original', label: _('Original') },
        { value: 'reflowed', label: _('Reflowed') },
      ]}
      value={version}
      onChange={onChange}
      size='md'
      fullWidth
      className={clsx('[&>button]:min-h-10', className)}
    />
  );
};

export default VersionSwitch;
