// Markers of known objects from other catalogs, drawn over the image.

const RADIUS_DEG = 0.014  // about 50 arcsec
const MIRROR_TIMEOUT_MS = 10000

// Tried in order until one answers: the main site first, so it is used again as soon as it is back.
// Only mirrors that let a browser call them (CORS). SIMBAD's at Harvard doesn't.
const SIMBAD_MIRRORS = ['https://simbad.cds.unistra.fr', 'https://simbad.idia.ac.za']
const VIZIER_MIRRORS = ['https://vizier.unistra.fr', 'https://vizier.cfa.harvard.edu', 'https://vizier.idia.ac.za']

// NED can't be called from a browser, only through this CDS proxy, and it has no mirrors
const NED_URL = 'https://ned.ipac.caltech.edu/cgi-bin/nph-objsearch'
const NED_PROXY = 'https://alaskybis.cds.unistra.fr/cgi/JSONProxy'

const HIPPARCOS = 'I/311/hip2'


export function add_catalogs(aladin, coordinates) {
  // Not with A.catalogFromSimbad and the like: they have no mirrors, and while a site doesn't answer they show its url
  // over the image
  add_from_mirrors(aladin, simbad_urls(coordinates), { name: 'Simbad' })
  add_from_mirrors(aladin, ned_urls(coordinates), { name: 'NED', shape: 'plus' })
  add_from_mirrors(aladin, vizier_urls(HIPPARCOS, coordinates), { name: `VizieR:${HIPPARCOS}` })
}


function simbad_urls({ ra, dec }) {
  let params = new URLSearchParams({
    RA: ra,
    DEC: dec,
    SR: RADIUS_DEG,
    RESPONSEFORMAT: 'votable',
    ORDER_BY: 'nb_ref',
    ORDER_DIR: 'DESC',
  })
  return SIMBAD_MIRRORS.map((mirror) => `${mirror}/cone?${params}`)
}

function ned_urls({ ra, dec }) {
  let search = new URLSearchParams({
    search_type: 'Near Position Search',
    of: 'xml_main',
    RA: ra,
    DEC: dec,
    SR: RADIUS_DEG,
  })
  return [`${NED_PROXY}?${new URLSearchParams({ url: `${NED_URL}?${search}` })}`]
}

function vizier_urls(table, { ra, dec }) {
  let params = new URLSearchParams({
    '-source': table,
    '-c': `${ra} ${dec < 0 ? '' : '+'}${dec}`,
    '-c.rd': RADIUS_DEG,
    '-out.max': 100000,
    '-out.add': '_RAJ,_DEJ',
  })
  return VIZIER_MIRRORS.map((mirror) => `${mirror}/viz-bin/votable?${params}`)
}


async function add_from_mirrors(aladin, urls, options) {
  try {
    let votable = await fetch_first(urls)
    // Aladin only reads catalogs from a url, so it gets a local one with the answer
    let url = URL.createObjectURL(new Blob([votable], { type: 'text/xml' }))
    let release = () => URL.revokeObjectURL(url)
    aladin.addCatalog(A.catalogFromURL(url, { ...options, onClick: 'showTable' }, release, release, false))
  } catch (error) {
    console.warn(`Could not load the ${options.name} markers`, error)
  }
}

async function fetch_first(urls) {
  let errors = []
  for (let url of urls) {
    try {
      let response = await fetch(url, { signal: AbortSignal.timeout(MIRROR_TIMEOUT_MS) })
      let text = await response.text()
      // A site under maintenance can answer 200 with a web page
      if (response.ok && text.includes('<VOTABLE')) {
        return text
      }
      errors.push(`${new URL(url).host}: ${response.ok ? 'not a VOTable' : response.status}`)
    } catch (error) {
      errors.push(`${new URL(url).host}: ${error.message}`)
    }
  }
  throw new Error(errors.join(', '))
}
