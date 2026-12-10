// A short category for each of the city's parcel land uses (the assessment's Land_Use text), e.g.
// "THREE-FAM DWELLING" -> "Residential". Land uses that don't say what the building is used for
// (e.g. "OTHER EXEMPT BLDG", "MULTIPLE BLDGS/1 LOT") get no category, so none is shown.
// "CONDO MAIN" only says the building is split into condo units (homes, offices or shops): "Condo building",
// see condoText.

const CATEGORIES = {
  "Condo building": ["CONDO MAIN"],
  "Residential": [
    "SINGLE FAM DWELLING", "TWO-FAM DWELLING", "THREE-FAM DWELLING", "APT 4-6 UNITS",
    "APT 7-30 UNITS", "APT 31-99 UNITS", "APT 100+ UNITS", "APARTMENT BLDG", "LUXURY APARTMENT",
    "ROOMING HOUSE", "SUBSD HOUSING S- 8", "SUBSD HOUSING S-231D", "SUBSD HOUSING S-202", "BOS HOUSING AUTHOR",
    "ELDERLY HOME", "DORMITORY  bd", "DORMITORY  rm", "RES ANCILL IMPROVEMT",
  ],
  "Mixed use": ["RES /COMMERCIAL USE", "COMM MULTI-USE"],
  "Office": [
    "OFFICE CLS A", "OFFICE CLS A-", "OFFICE CLS B+", "OFFICE CLS B", "OFFICE 1-2 STORY", "OFFICE 3-9 STORY",
    "OFFICE /Administration", "OFFICE (ATTACHED)", "OFFICE CONDO", "OFFICE: INDUSTRIAL", "ADMINISTRATIVE BLDG",
    "MEDICAL OFFICE",
  ],
  "Commercial": [
    "RET/WHSL/SERVICE", "STRIP CTR STORES", "SUPERMARKET", "RETAIL STORE DETACH", "DISCOUNT STORE",
    "DEPARTMENT STORE", "RETAIL CONDO", "COMM  CONDO", "SHOWROOM", "SERVICE Center/Retail", "HOTEL",
    "LODGING SUITES", "RESTAURANT/Lounge", "RESTAURANT/Cafeteria", "FAST FOOD Restaurant", "BAR/TAVERN/PUB",
    "NIGHT CLUB", "BANK BUILDING", "REPAIR GARAGE", "AUTO SUPPLY/Service", "CAR WASH", "SELF-SERV STATION",
    "Laundromat /Cleaner", "FUNERAL HOME", "BOAT HOUSE /MARINA", "COM BILLBOARD", "COM GREENHOUSE",
  ],
  "Education": [
    "COLLEGE (academic)", "PRIV SCHOOL /COLLEGE", "SCHOOL", "CLASSROOM", "TRAINING /PRIV EDUC", "DAY CARE CENTER",
  ],
  "Health care": [
    "HOSPITAL (exempt)", "MEDICAL CLINIC Outpatient", "NURSING /CONV HOME", "REHAB /Convalescent facility",
  ],
  "Laboratory": ["LABORATORY", "LABORATORY/Medical/Biology"],
  "Religious": ["CHURCH, SYNAGOGUE", "RELIGIOUS Organization", "RECTORY, CONVENT"],
  "Nonprofit": ["CHARITABLE Organization"],
  "Community & recreation": [
    "LIBRARY", "STAGE THEATER", "AUDITORIUM /THEATER", "ACTIVITY/ Social Center", "SOCIAL CLUB",
    "ATHLETIC /SPORTS CTR", "GYM /Athletic Bldg", "TENNIS/ RACQUET CLUB", "BOWLING ALLEY", "RECREATION BLDG",
  ],
  "Government": [
    "CITY OF BOSTON", "Commonwealth of Mass", "Mass: other property", "U.S. GOVERNMENT", "BOST REDEVELOP AUTH",
    "MASS HIGHWAY DEPT", "GOV'T OFFICE BLDG", "FIRE STATION", "POLICE STATION", "POSTAL SERVICE",
    "OTHER PUBLIC LAND",
  ],
  "Industrial": [
    "WAREHOUSE /DISTRIB", "WAREHOUSE", "WHSE: INDUSTRIAL", "OLD WHSE, GARAGE", "COLD STORAGE WHSE",
    "MINI-STORAGE WHSE", "STORAGE ANCILLARY", "FOOD PROCESS PLANT", "INDUSTRIAL/ MFG BLDG", "NEW MANUFACTURING",
    "OLD MANUFACTURING", "LIGHT MFG/ R & D", "INDUSTRIAL LOFT", "MACHINE SHOP (small)", "TRUCK TERMINAL",
    "AIR FREIGHT TERMINAL", "YARD RENTAL", "BOAT REPAIR/ Storage", "LAUNDRY OPERATION", "MAINTENANCE/Service Bldg",
  ],
  "Utility": [
    "ELEC SUBSTATION", "ELEC POWER PLANT", "WATER TREATMT PLANT", "STEAM/WATER/SEWER", "HVAC Equip/Utility Bldg",
    "CELL CARRIER", "TELECOM EQUIP(MULTIPLE)", "RADIO/TV TRANS FACIL", "COMPUTER EQUIP BLDG", "STUDIO /Remote Control",
  ],
  "Parking": [
    "PARKING LOT", "PAY PARKING LOT", "RES PARKING LOT", "PARKING high vol", "PARKING GARAGE", "COMM PKG GARAGE",
    "Subterranean Garage",
  ],
  "Vacant land": [
    "RES LAND (Unusable)", "RES LAND (Secondary)", "RESIDENTIAL LAND", "COMMERCIAL LAND", "COM LAND (Secondary)",
    "COM LAND (Unusable)", "INDUSTRIAL LAND", "EXM NON-PUBLIC LAND", "COM Underwater Land", "AIR RIGHTS PROPERTY",
  ],
};

const CATEGORY_OF = new Map(Object.entries(CATEGORIES).flatMap(([category, uses]) => uses.map((use) => [use, category])));

// "Residential", "Office", ... or null when the land use is missing or doesn't name a use.
export const landUseCategory = (landUse) => CATEGORY_OF.get(landUse) ?? null;

// A condo building, with what its units are when the city counts them: "Condo building (42 homes, 3 commercial)",
// or just "Condo building".
export function condoText(row) {
  const parts = [];
  if (row.res_units > 0) parts.push(`${row.res_units} ${row.res_units === 1 ? "home" : "homes"}`);
  if (row.com_units > 0) parts.push(`${row.com_units} commercial`);
  return parts.length ? `Condo building (${parts.join(", ")})` : "Condo building";
}
