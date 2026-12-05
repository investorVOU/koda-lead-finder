import {
  parsePhoneNumberFromString,
  findPhoneNumbersInText,
  type CountryCode,
} from "libphonenumber-js";
export function normalizePhone(value: string, verifiedCountryCode?: CountryCode) {
  const p = parsePhoneNumberFromString(value.trim(), verifiedCountryCode);
  return p?.isValid() ? p.number : null;
}
export function publicPhones(text: string, verifiedCountryCode?: CountryCode) {
  return [
    ...new Set(
      findPhoneNumbersInText(text.slice(0, 50000), verifiedCountryCode)
        .filter((x) => x.number.isValid())
        .map((x) => x.number.number),
    ),
  ].slice(0, 10);
}
