// Every photograph on the site that somebody else made, with where it came from. All are CC0, so the
// pages carry no credits. Keep it that way: a CC BY photo would need its credit shown next to it.
//   forest-highway  Driving on winding forest highway in California, Vladimir Kudinov
//                   https://commons.wikimedia.org/wiki/File:Driving_on_winding_forest_highway_in_California_(Unsplash).jpg
//   ladakh-rider    Easyrider, Simon Berger (Leh-Manali Highway, India)
//                   https://commons.wikimedia.org/wiki/File:Easyrider._-_Flickr_-_Simon_Berger_-_austria.jpg
//   loaded-car      Car Bighorn mountains, Steven Striegel; maker's name on the roof box blurred
//                   https://commons.wikimedia.org/wiki/File:Car_Bighorn_mountains_(Unsplash).jpg
//   pass-*          David Popa 2015, David Popa; mirrored, so the motorcycle keeps left
//                   https://commons.wikimedia.org/wiki/File:David_Popa_2015_(Unsplash).jpg
//   munnar-mist     Hdr, Vasanth Baskar
//                   https://commons.wikimedia.org/wiki/File:Hdr_(213530923).jpeg
//   scene/          Autumn trees near asphalt road, Aaron Burden; recoloured, repaved, made to repeat
//                   https://commons.wikimedia.org/wiki/File:Autumn_trees_near_asphalt_road_(Unsplash).jpg
// The maps are different: OpenStreetMap's licence requires the "© OpenStreetMap" mark on them.
import forest from '../images/photos/forest-highway.webp';
import forestSmall from '../images/photos/forest-highway-small.webp';
import ladakh from '../images/photos/ladakh-rider.webp';
import ladakhSmall from '../images/photos/ladakh-rider-small.webp';
import car from '../images/photos/loaded-car.webp';
import carSmall from '../images/photos/loaded-car-small.webp';
import passWide from '../images/photos/pass-wide.webp';
import passWideSmall from '../images/photos/pass-wide-small.webp';
import passTall from '../images/photos/pass-tall.webp';

// Covers for articles that have no picture of their own, by the article’s place in the list.
export const covers = [
  { image: forest, small: forestSmall, alt: 'Two cars far apart on a road that winds through wooded hills, seen from above.' },
  { image: ladakh, small: ladakhSmall, alt: 'A motorcyclist rides past a yellow road sign in Ladakh that reads “Darling I like you but not so fast”.' },
  { image: car, small: carSmall, alt: 'An estate car with a roof box drives through a shallow stream in open grassland.' },
];
// Opens "Also in the app" across the full width of the home page.
export const band = { wide: passWide, wideSmall: passWideSmall, tall: passTall, alt: 'Two people on one motorcycle on a bend below steep green mountains.' };
