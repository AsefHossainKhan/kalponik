import { useEffect, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { QuotaType } from '@/types/quota';
import { getStorageQuotaData, getTranslationQuotaData } from '@/utils/access';
import { useTranslation } from './useTranslation';

export const useQuotaStats = (briefName = false) => {
  const _ = useTranslation();
  const { token, user } = useAuth();
  const [quotas, setQuotas] = useState<QuotaType[]>([]);

  useEffect(() => {
    if (!user || !token) {
      setQuotas([]);
      return;
    }

    const storage = getStorageQuotaData(token);
    const inGB = storage.quota > 1e9;
    const storageQuota: QuotaType = {
      name: briefName ? _('Storage') : _('Cloud Sync Storage'),
      tooltip: _('{{percentage}}% of Cloud Sync Space Used.', {
        percentage: Math.round((storage.usage / storage.quota) * 100),
      }),
      used: parseFloat((storage.usage / 1024 / 1024 / (inGB ? 1024 : 1)).toFixed(2)),
      total: Math.round((storage.quota / 1024 / 1024 / (inGB ? 1024 : 1)) * 10) / 10,
      unit: inGB ? 'GB' : 'MB',
    };
    const translation = getTranslationQuotaData();
    const now = new Date();
    const translationResetAt = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + 1,
    );
    const translationQuota: QuotaType = {
      name: briefName ? _('Translation') : _('Translation Characters'),
      tooltip: _('{{percentage}}% of Daily Translation Characters Used.', {
        percentage: Math.round((translation.usage / translation.quota) * 100),
      }),
      used: Math.round(translation.usage / 1024),
      total: Math.round(translation.quota / 1024),
      unit: 'K',
      resetAt: translationResetAt,
    };
    setQuotas([storageQuota, translationQuota]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  return { quotas };
};
