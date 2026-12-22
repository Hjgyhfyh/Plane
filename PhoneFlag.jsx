import React, { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { AsYouType, getCountries, getCountryCallingCode } from "libphonenumber-js";
import * as flags from "country-flag-icons/react/3x2";

const countriesByCallingCode = Map.groupBy(getCountries(), (country) => getCountryCallingCode(country));

export function PhoneFlag({ phone }) {
  const { i18n } = useTranslation();
  const countryNames = useMemo(
    () => new Intl.DisplayNames(i18n.resolvedLanguage || i18n.language || "ru", { type: "region" }),
    [i18n.resolvedLanguage, i18n.language],
  );
  const parsed = new AsYouType();
  parsed.input(phone.trim());
  const candidates = countriesByCallingCode.get(parsed.getCallingCode());
  const country = parsed.getCountry() || (candidates?.length === 1 ? candidates[0] : undefined);
  const Flag = /** @type {any} */ (flags[country]);
  return Flag ? <Flag className="phone-flag" title={countryNames.of(country)} aria-hidden="true" /> : null;
}
