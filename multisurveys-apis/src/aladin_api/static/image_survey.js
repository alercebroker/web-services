// Which background image the Aladin card shows for an object.

// The id is for the coverage service and the url for Aladin. Given an id, Aladin first looks its url up in a CDS
// mirror, and when that mirror is down the image waits 5 s. The urls are the ids' hips_service_url in COVERAGE_URL.
// With a url Aladin doesn't choose among an image's mirrors, so go back to ids once CDS's mirror (alaskybis) works again.
const PANSTARRS = {
  id: 'CDS/P/PanSTARRS/DR1/color-z-zg-g',
  url: 'https://alasky.cds.unistra.fr/Pan-STARRS/DR1/color-z-zg-g',
}
const LEGACY_SURVEY = {
  id: 'CDS/P/DESI-Legacy-Surveys/DR11/color',
  url: 'https://alasky.cds.unistra.fr/DESI-legacy-surveys/DR11/CDS_P_DESI-Legacy-Surveys_DR11_color',
}
const VHS = {
  id: 'VOXASTRO/P/VHS/JKs/color',
  url: 'https://padc-web.obspm.fr/planeto/hips/VOXASTRO_P_VHS_COLOR',
}
const DSS = {
  id: 'CDS/P/DSS2/color',
  url: 'https://alasky.cds.unistra.fr/DSS/DSSColor',
}

// By survey id (sid), best first. The last one is used without asking, so it must cover every object.
const IMAGE_SURVEYS = {
  0: [PANSTARRS],                // ZTF (northern sky)
  1: [LEGACY_SURVEY, VHS, DSS],  // LSST (southern sky)
}

// CDS service that answers which image surveys have data at a position
const COVERAGE_URL = 'https://alasky.cds.unistra.fr/MocServer/query'
const COVERAGE_TIMEOUT_MS = 30000  // long, because the answer can be slow while images download from the same server
const COVERAGE_RADIUS_DEG = 0.0014  // about 5 arcsec


// The image most likely to have data, to show when the coverage is not known. Undefined if the object's survey has none.
export function default_image_survey(object) {
  return IMAGE_SURVEYS[object.sid]?.[0]
}


// The best image with data at the object's position. It never fails: without an answer, it is the default one.
export async function best_image_survey(object) {
  let candidates = IMAGE_SURVEYS[object.sid]
  if (!candidates || candidates.length === 1) {
    return default_image_survey(object)
  }

  try {
    let covered = await surveys_with_data(candidates, object.meanra, object.meandec)
    return candidates.find((survey) => covered.includes(survey.id)) ?? candidates.at(-1)
  } catch (error) {
    console.warn('Could not check the image coverage, showing', candidates[0].id, error)
    return default_image_survey(object)
  }
}


async function surveys_with_data(surveys, ra, dec) {
  let params = new URLSearchParams({
    RA: ra,
    DEC: dec,
    SR: COVERAGE_RADIUS_DEG,
    ID: surveys.map((survey) => survey.id).join(','),
    get: 'id',
    fmt: 'json',
  })
  let response = await fetch(`${COVERAGE_URL}?${params}`, { signal: AbortSignal.timeout(COVERAGE_TIMEOUT_MS) })
  if (!response.ok) {
    throw new Error(`coverage service answered ${response.status}`)
  }
  return response.json()
}
