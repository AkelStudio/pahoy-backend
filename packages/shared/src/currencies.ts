import { CURRENCIES, type Currency } from "./enums.js";

/** Display metadata for an available currency. */
export interface CurrencyInfo {
  code: Currency;
  label: string;
  symbol: string;
  /** Lowercase plural used in hints ("En dólares, por servicio"). */
  inlineName: string;
}

/**
 * Display metadata per currency, exhaustive over the enum: adding a value to
 * `Currency` fails to compile until it is described here.
 */
const CURRENCY_META: Record<Currency, Omit<CurrencyInfo, "code">> = {
  USD: { label: "Dólar", symbol: "$", inlineName: "dólares" },
  VES: { label: "Bolívar", symbol: "Bs", inlineName: "bolívares" },
  PEN: { label: "Sol", symbol: "S/", inlineName: "soles" },
};

/** The available currencies, in display order. */
export const CURRENCY_CATALOG: readonly CurrencyInfo[] = CURRENCIES.map((code) => ({
  code,
  ...CURRENCY_META[code],
}));
