import clsx from 'clsx';
import React from 'react';
import { RiArrowGoBackLine, RiArrowGoForwardLine } from 'react-icons/ri';

import type { Insets } from '@/types/misc';
import { useEnv } from '@/context/EnvContext';
import { useReaderStore } from '@/store/readerStore';
import { useTranslation } from '@/hooks/useTranslation';
import { useJumpBack } from '../hooks/useJumpBack';
import {
  getTTSMiniPlayerBottomOffset,
  TTS_MINI_PLAYER_HEIGHT,
} from '../utils/ttsMiniPlayerPosition';
import { getNavigationIcon } from './footerbar/utils';

// Clear of the search results bar (52px) that can sit on the bottom edge.
const BOTTOM_OFFSET = 60;
const GAP = 8;

interface JumpBackButtonProps {
  bookKey: string;
  gridInsets: Insets;
}

const JumpBackButton: React.FC<JumpBackButtonProps> = ({ bookKey, gridInsets }) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const { hoveredBookKey, getView, getViewSettings, getViewState } = useReaderStore();
  const { canJumpBack, jumpBack } = useJumpBack(getView(bookKey));
  const viewSettings = getViewSettings(bookKey);

  // The toolbars cover this spot and have a Go Back of their own.
  if (!canJumpBack || !viewSettings || hoveredBookKey === bookKey) return null;

  const safeAreaMargin = appService?.hasSafeAreaInset ? gridInsets.bottom * 0.33 : 0;
  const abovePlayer = getViewState(bookKey)?.ttsEnabled
    ? getTTSMiniPlayerBottomOffset(viewSettings) + TTS_MINI_PLAYER_HEIGHT + GAP
    : 0;

  return (
    <div
      className='pointer-events-none absolute z-30 flex justify-center'
      style={{
        left: gridInsets.left,
        right: gridInsets.right,
        bottom: Math.max(BOTTOM_OFFSET, abovePlayer) + safeAreaMargin,
      }}
    >
      <button
        type='button'
        onClick={jumpBack}
        className={clsx(
          'not-eink:bg-base-300 eink-bordered text-base-content pointer-events-auto',
          'flex h-11 items-center gap-2 whitespace-nowrap rounded-full px-4 font-sans text-sm shadow-lg',
          'focus-visible:ring-base-content/15 focus-visible:outline-hidden focus-visible:ring-2',
        )}
      >
        {getNavigationIcon(viewSettings.rtl, <RiArrowGoBackLine />, <RiArrowGoForwardLine />)}
        {_('Go Back')}
      </button>
    </div>
  );
};

export default JumpBackButton;
