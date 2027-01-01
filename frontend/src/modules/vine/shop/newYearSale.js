export const NEW_YEAR_SALE_START_MS = Date.UTC(2027, 0, 1);
export const NEW_YEAR_SALE_END_MS = Date.UTC(2027, 0, 31);
export const NEW_YEAR_SALE_END_LABEL = 'January 30, 2027';

export const isNewYearSaleActive = (now = Date.now()) => (
  now >= NEW_YEAR_SALE_START_MS && now < NEW_YEAR_SALE_END_MS
);

export const newYearSalePrice = (price, now = Date.now()) => (
  isNewYearSaleActive(now) ? Math.floor(Number(price) / 2) : Number(price)
);
