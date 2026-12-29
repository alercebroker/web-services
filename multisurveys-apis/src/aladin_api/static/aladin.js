import { draw } from "./ui_tools.js";
import { best_image_survey, default_image_survey } from "./image_survey.js";
import { add_catalogs } from "./catalogs.js";

// How long the first image waits to know the best survey, before showing the default one
const FIRST_IMAGE_WAIT_MS = 3000


class creatorAladin {

  constructor(aladin, objects = [], image_survey = null){
    this._aladin = aladin
    this._catalog = null
    this._objects = objects
    this.sources = []
    this._image_survey = image_survey
    this._shown_object = null
  }

  get aladin(){
    return this._aladin
  }

  get objects(){
    return this._objects
  }

  get catalog(){
    return this._catalog
  }

  set_sources(new_sources){
    this._aladin.removeLayers()
    this.sources = new_sources
  }

  create_catalog(config){
    this._catalog = config
    this._catalog.addSources(this.sources)
    this._aladin.addCatalog(this._catalog)
  }

  // Changes the background only when the object needs another one, to keep an image the user chose by hand
  async update_image_survey(object, best_survey = best_image_survey(object)){
    this._shown_object = object
    let image_survey = await best_survey
    let is_outdated = this._shown_object !== object  // another object was clicked while waiting

    if(is_outdated || !image_survey || image_survey === this._image_survey){
      return
    }

    this._image_survey = image_survey
    this._aladin.setImageSurvey(aladin_image(image_survey))
  }

}


// aladin_library: promise of Aladin Lite's A, so the image survey is chosen while the library downloads
export async function init(aladin_library) {
  let raw_data = JSON.parse(document.getElementById("aladin-data").text)
  let objects = check_objects_array(raw_data.objects, raw_data.selected_object)
  let selected_object = raw_data.selected_object
  let new_object = null
  let container = document.getElementById("aladin-lite-div")
  let best_survey = best_image_survey(selected_object)
  let [image_survey] = await Promise.all([
    Promise.race([best_survey, wait(FIRST_IMAGE_WAIT_MS).then(() => default_image_survey(selected_object))]),
    aladin_library.then((A) => A.init),
  ])

  // The page may have replaced this card with another object's while it waited
  if(!container.isConnected){
    return
  }

  let aladin = A.aladin(container, 
      {
          survey: image_survey && aladin_image(image_survey),
          fov: 0.01, 
          cooFrame: 'J2000d', 
          showReticle: true,
      }
  );
  let catalog_config = A.catalog({ sourceSize: 10, shape: draw})
  let aladin_instance = new creatorAladin(aladin, objects, image_survey)
  let new_source = create_source(aladin_instance)

  
  aladin_instance.set_sources(new_source)
  aladin_instance.create_catalog(catalog_config)

  aladin_instance.aladin.on('objectClicked', (event) => {
    if(event?.catalog?.name == "catalog"){
      new_object = find_object_in_catalog(event, aladin_instance)
      on_selected_object_change(new_object, aladin_instance)
      aladin_instance.update_image_survey(new_object)
    }
  })


  on_selected_object_change(selected_object, aladin_instance)
  aladin_instance.update_image_survey(selected_object, best_survey)
  document.getElementById("aladin-loader").classList.add("tw-hidden")

}


function wait(ms){
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// Aladin's layer menu shows the name, which would be the url without it
function aladin_image(image_survey){
  return A.imageHiPS(image_survey.url, { name: image_survey.id })
}

function check_objects_array(objects, selected_object){
  return objects.some(o => o.oid === selected_object.oid) ? objects : [selected_object, ...objects]
}

function create_source(aladin){
  let new_source = []

  aladin.objects.forEach((object) => {
    new_source.push(
      A.source(object.meanra, object.meandec, {
        name: object.oid,
        size: 2,
        class: object["class"]? object["class"] : ''
      })
    )  
  })

  return new_source
}

function find_object_in_catalog(object_selected, aladin){
  let found_object = aladin.objects.find((object) => {
    return object.oid === object_selected.data.name
  })

  if(!found_object){
    return null
  }

  return {'oid': found_object.oid, 'sid': found_object.sid, 'meanra': found_object.meanra, 'meandec': found_object.meandec }
}

function on_selected_object_change(view_object, aladin){
  let coordinates = { ra: view_object.meanra, dec: view_object.meandec }

  
  add_catalogs_information(aladin, coordinates)

  if(aladin.objects){
    unselect_old_object(aladin)
    select_new_object_by_oid(aladin, view_object.oid)
  }


  aladin._aladin.gotoRaDec(coordinates.ra, coordinates.dec)
}


function unselect_old_object(aladin){
  aladin.catalog.deselectAll()
}

function select_new_object_by_oid(aladin_instace, selected_oid){
  let find_new_object = aladin_instace.catalog.sources.find((source) => {
    if(source.data.name === selected_oid){
      return source
    }
  })

  if(find_new_object){
    find_new_object.select()
  }
}

function add_catalogs_information(aladin, coordinates){
  if (!aladin) {
    return
  }

  add_catalogs(aladin.aladin, coordinates)
}

export function elementReady(selector) {
    return new Promise((resolve, reject) => {
      const el = document.querySelector(selector);
      if (el) {
        resolve(el);
      }
  
      new MutationObserver((mutationRecords, observer) => {
        Array.from(document.querySelectorAll(selector)).forEach(element => {
          resolve(element);
          observer.disconnect();
        });
      })
      .observe(document.documentElement, {
        childList: true,
        subtree: true
      });
    });
}