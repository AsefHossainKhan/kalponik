export type QuotaType = {
  name: string;
  tooltip: string;
  used: number;
  total: number;
  unit: string;
  resetAt?: number;
};
