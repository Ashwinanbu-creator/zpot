/**
 * Time zone → country, for the small label above the Home clock.
 * Covers the main zone of every populated country; anything else falls back
 * to the city in the zone name ("America/Boise" → "Boise").
 */
const C: Record<string, string> = {
  // Asia
  'Asia/Kolkata': 'IN', 'Asia/Calcutta': 'IN', 'Asia/Colombo': 'LK', 'Asia/Dhaka': 'BD', 'Asia/Kathmandu': 'NP', 'Asia/Katmandu': 'NP',
  'Asia/Karachi': 'PK', 'Asia/Thimphu': 'BT', 'Indian/Maldives': 'MV', 'Asia/Kabul': 'AF', 'Asia/Tehran': 'IR', 'Asia/Dubai': 'AE',
  'Asia/Muscat': 'OM', 'Asia/Qatar': 'QA', 'Asia/Bahrain': 'BH', 'Asia/Kuwait': 'KW', 'Asia/Riyadh': 'SA', 'Asia/Baghdad': 'IQ',
  'Asia/Amman': 'JO', 'Asia/Beirut': 'LB', 'Asia/Damascus': 'SY', 'Asia/Jerusalem': 'IL', 'Asia/Tel_Aviv': 'IL', 'Asia/Gaza': 'PS',
  'Asia/Hebron': 'PS', 'Asia/Aden': 'YE', 'Asia/Baku': 'AZ', 'Asia/Yerevan': 'AM', 'Asia/Tbilisi': 'GE', 'Asia/Tashkent': 'UZ',
  'Asia/Samarkand': 'UZ', 'Asia/Almaty': 'KZ', 'Asia/Qyzylorda': 'KZ', 'Asia/Aqtobe': 'KZ', 'Asia/Aqtau': 'KZ', 'Asia/Oral': 'KZ',
  'Asia/Bishkek': 'KG', 'Asia/Dushanbe': 'TJ', 'Asia/Ashgabat': 'TM', 'Asia/Yangon': 'MM', 'Asia/Rangoon': 'MM', 'Asia/Bangkok': 'TH',
  'Asia/Ho_Chi_Minh': 'VN', 'Asia/Saigon': 'VN', 'Asia/Phnom_Penh': 'KH', 'Asia/Vientiane': 'LA', 'Asia/Kuala_Lumpur': 'MY',
  'Asia/Kuching': 'MY', 'Asia/Singapore': 'SG', 'Asia/Jakarta': 'ID', 'Asia/Pontianak': 'ID', 'Asia/Makassar': 'ID', 'Asia/Jayapura': 'ID',
  'Asia/Brunei': 'BN', 'Asia/Manila': 'PH', 'Asia/Dili': 'TL', 'Asia/Shanghai': 'CN', 'Asia/Urumqi': 'CN', 'Asia/Chongqing': 'CN',
  'Asia/Hong_Kong': 'HK', 'Asia/Macau': 'MO', 'Asia/Taipei': 'TW', 'Asia/Seoul': 'KR', 'Asia/Pyongyang': 'KP', 'Asia/Tokyo': 'JP',
  'Asia/Ulaanbaatar': 'MN', 'Asia/Hovd': 'MN', 'Asia/Yekaterinburg': 'RU', 'Asia/Omsk': 'RU', 'Asia/Novosibirsk': 'RU',
  'Asia/Krasnoyarsk': 'RU', 'Asia/Irkutsk': 'RU', 'Asia/Yakutsk': 'RU', 'Asia/Vladivostok': 'RU', 'Asia/Magadan': 'RU',
  'Asia/Kamchatka': 'RU', 'Asia/Sakhalin': 'RU', 'Asia/Nicosia': 'CY', 'Asia/Famagusta': 'CY',
  // Europe
  'Europe/London': 'GB', 'Europe/Dublin': 'IE', 'Europe/Lisbon': 'PT', 'Atlantic/Madeira': 'PT', 'Atlantic/Azores': 'PT',
  'Europe/Madrid': 'ES', 'Atlantic/Canary': 'ES', 'Europe/Paris': 'FR', 'Europe/Brussels': 'BE', 'Europe/Amsterdam': 'NL',
  'Europe/Luxembourg': 'LU', 'Europe/Berlin': 'DE', 'Europe/Zurich': 'CH', 'Europe/Vienna': 'AT', 'Europe/Rome': 'IT',
  'Europe/Malta': 'MT', 'Europe/Monaco': 'MC', 'Europe/Andorra': 'AD', 'Europe/Copenhagen': 'DK', 'Europe/Oslo': 'NO',
  'Europe/Stockholm': 'SE', 'Europe/Helsinki': 'FI', 'Atlantic/Reykjavik': 'IS', 'Europe/Warsaw': 'PL', 'Europe/Prague': 'CZ',
  'Europe/Bratislava': 'SK', 'Europe/Budapest': 'HU', 'Europe/Ljubljana': 'SI', 'Europe/Zagreb': 'HR', 'Europe/Belgrade': 'RS',
  'Europe/Sarajevo': 'BA', 'Europe/Podgorica': 'ME', 'Europe/Skopje': 'MK', 'Europe/Tirane': 'AL', 'Europe/Athens': 'GR',
  'Europe/Sofia': 'BG', 'Europe/Bucharest': 'RO', 'Europe/Chisinau': 'MD', 'Europe/Kiev': 'UA', 'Europe/Kyiv': 'UA',
  'Europe/Minsk': 'BY', 'Europe/Vilnius': 'LT', 'Europe/Riga': 'LV', 'Europe/Tallinn': 'EE', 'Europe/Moscow': 'RU',
  'Europe/Kaliningrad': 'RU', 'Europe/Samara': 'RU', 'Europe/Volgograd': 'RU', 'Europe/Istanbul': 'TR', 'Europe/Vaduz': 'LI',
  'Europe/San_Marino': 'SM', 'Europe/Vatican': 'VA', 'Europe/Gibraltar': 'GI',
  // Africa
  'Africa/Cairo': 'EG', 'Africa/Lagos': 'NG', 'Africa/Nairobi': 'KE', 'Africa/Johannesburg': 'ZA', 'Africa/Casablanca': 'MA',
  'Africa/Algiers': 'DZ', 'Africa/Tunis': 'TN', 'Africa/Tripoli': 'LY', 'Africa/Khartoum': 'SD', 'Africa/Juba': 'SS',
  'Africa/Addis_Ababa': 'ET', 'Africa/Asmara': 'ER', 'Africa/Djibouti': 'DJ', 'Africa/Mogadishu': 'SO', 'Africa/Kampala': 'UG',
  'Africa/Dar_es_Salaam': 'TZ', 'Africa/Kigali': 'RW', 'Africa/Bujumbura': 'BI', 'Africa/Lusaka': 'ZM', 'Africa/Harare': 'ZW',
  'Africa/Maputo': 'MZ', 'Africa/Blantyre': 'MW', 'Africa/Gaborone': 'BW', 'Africa/Windhoek': 'NA', 'Africa/Maseru': 'LS',
  'Africa/Mbabane': 'SZ', 'Indian/Antananarivo': 'MG', 'Indian/Mauritius': 'MU', 'Indian/Reunion': 'RE', 'Indian/Mahe': 'SC',
  'Africa/Luanda': 'AO', 'Africa/Kinshasa': 'CD', 'Africa/Lubumbashi': 'CD', 'Africa/Brazzaville': 'CG', 'Africa/Libreville': 'GA',
  'Africa/Douala': 'CM', 'Africa/Bangui': 'CF', 'Africa/Ndjamena': 'TD', 'Africa/Niamey': 'NE', 'Africa/Bamako': 'ML',
  'Africa/Ouagadougou': 'BF', 'Africa/Abidjan': 'CI', 'Africa/Accra': 'GH', 'Africa/Lome': 'TG', 'Africa/Porto-Novo': 'BJ',
  'Africa/Dakar': 'SN', 'Africa/Banjul': 'GM', 'Africa/Bissau': 'GW', 'Africa/Conakry': 'GN', 'Africa/Freetown': 'SL',
  'Africa/Monrovia': 'LR', 'Africa/Nouakchott': 'MR', 'Atlantic/Cape_Verde': 'CV', 'Africa/Malabo': 'GQ', 'Africa/Sao_Tome': 'ST',
  // Americas
  'America/New_York': 'US', 'America/Chicago': 'US', 'America/Denver': 'US', 'America/Phoenix': 'US', 'America/Los_Angeles': 'US',
  'America/Anchorage': 'US', 'Pacific/Honolulu': 'US', 'America/Detroit': 'US', 'America/Boise': 'US', 'America/Indiana/Indianapolis': 'US',
  'America/Toronto': 'CA', 'America/Vancouver': 'CA', 'America/Edmonton': 'CA', 'America/Winnipeg': 'CA', 'America/Halifax': 'CA',
  'America/St_Johns': 'CA', 'America/Regina': 'CA', 'America/Mexico_City': 'MX', 'America/Cancun': 'MX', 'America/Tijuana': 'MX',
  'America/Monterrey': 'MX', 'America/Guatemala': 'GT', 'America/Belize': 'BZ', 'America/El_Salvador': 'SV', 'America/Tegucigalpa': 'HN',
  'America/Managua': 'NI', 'America/Costa_Rica': 'CR', 'America/Panama': 'PA', 'America/Havana': 'CU', 'America/Jamaica': 'JM',
  'America/Port-au-Prince': 'HT', 'America/Santo_Domingo': 'DO', 'America/Puerto_Rico': 'PR', 'America/Bogota': 'CO',
  'America/Caracas': 'VE', 'America/Guyana': 'GY', 'America/Paramaribo': 'SR', 'America/Cayenne': 'GF', 'America/Lima': 'PE',
  'America/Guayaquil': 'EC', 'America/La_Paz': 'BO', 'America/Santiago': 'CL', 'America/Argentina/Buenos_Aires': 'AR',
  'America/Buenos_Aires': 'AR', 'America/Montevideo': 'UY', 'America/Asuncion': 'PY', 'America/Sao_Paulo': 'BR', 'America/Manaus': 'BR',
  'America/Fortaleza': 'BR', 'America/Recife': 'BR', 'America/Bahia': 'BR', 'America/Belem': 'BR', 'America/Noronha': 'BR',
  'America/Port_of_Spain': 'TT', 'America/Barbados': 'BB', 'America/Nassau': 'BS', 'America/Godthab': 'GL', 'America/Nuuk': 'GL',
  // Oceania
  'Australia/Sydney': 'AU', 'Australia/Melbourne': 'AU', 'Australia/Brisbane': 'AU', 'Australia/Adelaide': 'AU', 'Australia/Perth': 'AU',
  'Australia/Darwin': 'AU', 'Australia/Hobart': 'AU', 'Pacific/Auckland': 'NZ', 'Pacific/Chatham': 'NZ', 'Pacific/Fiji': 'FJ',
  'Pacific/Port_Moresby': 'PG', 'Pacific/Guadalcanal': 'SB', 'Pacific/Efate': 'VU', 'Pacific/Noumea': 'NC', 'Pacific/Apia': 'WS',
  'Pacific/Tongatapu': 'TO', 'Pacific/Tahiti': 'PF', 'Pacific/Guam': 'GU', 'Pacific/Majuro': 'MH', 'Pacific/Palau': 'PW',
  'Pacific/Tarawa': 'KI', 'Pacific/Funafuti': 'TV', 'Pacific/Nauru': 'NR',
}

const regionNames = (() => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' })
  } catch {
    return null
  }
})()

export function systemZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

const cityOf = (zone: string) => (zone.split('/').pop() || zone).replace(/_/g, ' ')

/** "Asia/Kolkata" → "India". Unknown zones give their city. */
export function placeOfZone(zone: string): string {
  if (zone === 'UTC' || zone === 'Etc/UTC') return 'UTC'
  const cc = C[zone]
  if (cc && regionNames) return regionNames.of(cc) || cityOf(zone)
  return cityOf(zone)
}

/** Every zone this computer knows, with a readable label, sorted by offset. */
export function allZones(): { zone: string; label: string; offset: number }[] {
  const list: string[] = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [systemZone()]
  const now = new Date()
  return list
    .map((zone) => {
      const off = offsetMinutes(zone, now)
      const sign = off >= 0 ? '+' : '−'
      const a = Math.abs(off)
      const gmt = `GMT${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`
      const place = placeOfZone(zone)
      const city = cityOf(zone)
      return { zone, offset: off, label: `(${gmt}) ${city}${place !== city ? `, ${place}` : ''}` }
    })
    .sort((x, y) => x.offset - y.offset || x.label.localeCompare(y.label))
}

function offsetMinutes(zone: string, at: Date) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' }).formatToParts(at)
    const v = parts.find((p) => p.type === 'timeZoneName')?.value || 'GMT'
    const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(v)
    if (!m) return 0
    return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0))
  } catch {
    return 0
  }
}
