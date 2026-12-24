const BOOKING_TYPES = ["Hotel", "Flight", "Train", "Car rental", "Other"];
const EXPENSE_TYPES = ["Accommodation", "Airfare", "Rail fare", "Ground transport", "Meals", "Other"];
const PRIMARY_CURRENCIES = ["USD", "EUR", "GBP"];
const CURRENCIES = [
  ...PRIMARY_CURRENCIES,
  ...Intl.supportedValuesOf("currency").filter((code) => !PRIMARY_CURRENCIES.includes(code)),
];
const CURRENCY_NAMES = new Intl.DisplayNames("en", { type: "currency" });
const REGION_NAMES = new Intl.DisplayNames("en", { type: "region" });

// ISO 3166-1 alpha-2 country and territory codes.
const REGION_CODES = [
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ",
  "BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ",
  "CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ",
  "DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR",
  "GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY",
  "HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP",
  "KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY",
  "MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ",
  "NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY",
  "QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ",
  "TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ",
  "VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW",
].join(" ").split(" ");

const COUNTRIES = REGION_CODES.map((code) => ({
  code,
  name: REGION_NAMES.of(code) ?? code,
})).sort((first, second) => first.name.localeCompare(second.name, "en"));

type TypeSelectProps = {
  value: string;
  readOnly: boolean;
  invalid?: boolean;
  onChange: (value: string) => void;
};

function TypeSelect({ label, options, value, readOnly, invalid = false, onChange }: TypeSelectProps & {
  label: string;
  options: readonly string[];
}) {
  return (
    <label className="payment-field">
      <span>{label} <span className="travel-required" aria-hidden="true">*</span></span>
      <select required value={value} disabled={readOnly} aria-invalid={invalid || undefined} onChange={(event) => onChange(event.target.value)}>
        <option value="">Select {label.toLowerCase()}</option>
        {value && !options.includes(value) && <option value={value}>{value}</option>}
        {options.map((option) => <option key={option} value={option}>{option}</option>)}
      </select>
    </label>
  );
}

export function BookingTypeSelect(props: TypeSelectProps) {
  return <TypeSelect {...props} label="Booking type" options={BOOKING_TYPES} />;
}

export function ExpenseTypeSelect(props: TypeSelectProps) {
  return <TypeSelect {...props} label="Expense type" options={EXPENSE_TYPES} />;
}

export function TravelFieldSuggestions() {
  return (
    <>
      <datalist id="travel-currency-options">
        {CURRENCIES.map((code) => <option key={code} value={code} label={CURRENCY_NAMES.of(code)} />)}
      </datalist>
      <datalist id="travel-country-options">
        {COUNTRIES.map(({ code, name }) => <option key={code} value={name} label={code} />)}
      </datalist>
    </>
  );
}
